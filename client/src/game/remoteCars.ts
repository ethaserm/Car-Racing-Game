import * as THREE from 'three';
import type { Pose, RaceConnection } from '../net/net';
import { buildCarMesh, DEFAULT_CAR_ID, isCarId, type CarMesh } from './carMesh';
import { Sparks } from './particles';

/** Name tags are fully opaque up to TAG_NEAR_M, fade out until TAG_FAR_M. */
const TAG_NEAR_M = 45;
const TAG_FAR_M = 170;
const TAG_HEIGHT_M = 2.5;
const WHEEL_R = 0.42;
const SPARKS_PER_SEC = 90;

interface Remote {
  car: CarMesh;
  tag: THREE.Sprite;
  tagKey: string;
  color: string;
  pose: Pose;
  /** Smoothed yaw rate (rad/s), used to turn the front wheels. */
  yawRate: number;
  spark: number;
  disposed: boolean;
}

function drawTag(name: string, color: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.font = '600 30px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const w = Math.min(244, ctx.measureText(name).width + 44);
    const x0 = (256 - w) / 2;
    ctx.fillStyle = 'rgba(12, 16, 24, 0.72)';
    ctx.beginPath();
    ctx.roundRect(x0, 8, w, 48, 24);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x0 + 22, 32, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(name, 128 + 10, 33, 244 - 44);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function disposeTree(o: THREE.Object3D) {
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    if (!m.isMesh) return;
    m.geometry?.dispose();
    (Array.isArray(m.material) ? m.material : [m.material]).forEach((x) => x?.dispose());
  });
}

/**
 * Renders every other non-spectator racer of a room from the connection's 100 ms-interpolated poses:
 * per-player body colour, spinning wheels, drift sparks by tier and a floating name tag that fades with distance.
 * Cars are purely visual (no collisions). Cars are added / removed as players join / leave the race.
 */
export class RemoteCarsView {
  private cars = new Map<string, Remote>();
  private sparks = new Sparks();
  private tmp = new THREE.Vector3();
  private vel = new THREE.Vector3();
  private disposed = false;

  constructor(private scene: THREE.Scene, private conn: RaceConnection, private selfId: string) {
    scene.add(this.sparks.points);
  }

  /** Latest rendered pose of a remote racer (for the spectator camera). */
  pose(id: string): Pose | null { return this.cars.get(id)?.pose ?? null; }
  get ids(): string[] { return [...this.cars.keys()]; }

  /**
   * Call once per render frame, before placing the camera (so a spectator camera can follow a fresh pose).
   * `simDt` = 0 freezes wheels / sparks. Name tags are updated separately with updateTags(camera).
   */
  update(frameDt: number, simDt = frameDt): void {
    if (this.disposed) return;
    const poses = this.conn.remotePoses();
    const players = this.conn.state?.players ?? {};
    for (const [id, r] of this.cars) {
      if (!poses.has(id) || id === this.selfId) this.remove(id, r);
    }
    for (const [id, pose] of poses) {
      if (id === this.selfId) continue;
      const pv = players[id];
      if (!pv || pv.spectator) continue;
      // rivals render the car they picked in their garage (older clients / unknown ids: the default jeep)
      const carId = isCarId(pv.car) ? pv.car : DEFAULT_CAR_ID;
      let r = this.cars.get(id);
      if (r && r.car.carId !== carId) { this.remove(id, r); r = undefined; }
      if (!r) r = this.add(id, pose, carId);
      if (pv.color !== r.color) { r.color = pv.color; r.car.setBodyColor(pv.color); }
      const tagKey = `${pv.name}\u0000${pv.color}`;
      if (tagKey !== r.tagKey) {
        r.tagKey = tagKey;
        r.tag.material.map?.dispose();
        r.tag.material.map = drawTag(pv.name, pv.color);
        r.tag.material.needsUpdate = true;
      }

      // yaw rate for front-wheel steer (heading 0 = +z; +yaw = left = +steer)
      if (frameDt > 0) {
        const dh = Math.atan2(Math.sin(pose.heading - r.pose.heading), Math.cos(pose.heading - r.pose.heading));
        const rate = dh / frameDt;
        r.yawRate += (rate - r.yawRate) * Math.min(1, frameDt * 8);
      }
      r.pose = pose;
      const g = r.car.group;
      g.position.set(pose.x, pose.y, pose.z);
      g.rotation.set(0, pose.heading, 0);
      const spin = (pose.speedKmh / 3.6) * simDt / WHEEL_R;
      for (const w of r.car.wheels) w.rotation.x += spin;
      r.car.setSteer(THREE.MathUtils.clamp(r.yawRate / 1.2, -1, 1));
      g.updateMatrixWorld();

      // drift sparks by tier from the rear wheels
      if (pose.driftTier > 0 && simDt > 0) {
        r.spark += simDt * SPARKS_PER_SEC;
        const v = pose.speedKmh / 3.6;
        this.vel.set(Math.sin(pose.heading) * v, 0, Math.cos(pose.heading) * v);
        while (r.spark >= 1) {
          r.spark -= 1;
          for (const l of r.car.rearWheelLocal) {
            this.tmp.copy(l).applyMatrix4(g.matrixWorld);
            this.sparks.emit(this.tmp, pose.driftTier, this.vel);
          }
        }
      } else r.spark = 0;
    }
    if (simDt > 0) this.sparks.update(simDt);
  }

  /** Name tags: constant-ish screen size (grow with distance past ~22 m), fade out between TAG_NEAR_M and TAG_FAR_M. */
  updateTags(camera: THREE.Camera): void {
    for (const r of this.cars.values()) {
      const d = camera.position.distanceTo(r.car.group.position);
      const k = Math.max(1, d / 22);
      r.tag.scale.set(3.2 * k, 0.8 * k, 1);
      r.tag.position.y = TAG_HEIGHT_M + 0.1 * k;
      const fade = 1 - THREE.MathUtils.clamp((d - TAG_NEAR_M) / (TAG_FAR_M - TAG_NEAR_M), 0, 1);
      r.tag.material.opacity = fade;
      r.tag.visible = fade > 0.01;
    }
  }

  private add(id: string, pose: Pose, carId: string): Remote {
    const car = buildCarMesh(carId);
    const tag = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false, fog: false }));
    tag.renderOrder = 5;
    tag.position.y = TAG_HEIGHT_M;
    car.group.add(tag);
    car.group.name = `remote:${id}`;
    const r: Remote = { car, tag, tagKey: '', color: '', pose, yawRate: 0, spark: 0, disposed: false };
    // the GLB may finish loading after this car was removed: free what it brought in
    car.onReady((g) => { if (r.disposed) disposeTree(g); });
    this.scene.add(car.group);
    this.cars.set(id, r);
    return r;
  }

  private remove(id: string, r: Remote) {
    r.disposed = true;
    this.scene.remove(r.car.group);
    r.car.group.remove(r.tag);
    r.tag.material.map?.dispose();
    r.tag.material.dispose();
    disposeTree(r.car.group);
    this.cars.delete(id);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [id, r] of this.cars) this.remove(id, r);
    this.scene.remove(this.sparks.points);
    this.sparks.points.geometry.dispose();
    (this.sparks.points.material as THREE.Material).dispose();
  }
}
