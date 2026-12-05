/**
 * Client runtime for twist abilities: owns the shared HazardField, builds the local car's AbilityEnv (anchors +
 * rivals as grapple targets, trail traps, paint), replays rivals' activations from the network through the same
 * shared ability code, and draws everything (paint decals, ghost wisps, grapple rope / reticle / anchor posts,
 * particles) plus audio cues. game.ts only calls preStep / postStep / update / hud.
 */
import * as THREE from 'three';
import {
  DEFAULT_TWIST, GRAPPLE, HazardField, PAINT, TRAIL, anchorsAlong, createAbilityState, createCar, getAbility,
  isTwist, pickGrappleTarget,
} from '@racer/shared';
import type { AbilityEnv, AbilityEventMsg, AbilityState, CarState, GrappleTarget, TwistId } from '@racer/shared';
import { audio } from '../audio';

export const TWIST_KEY = 'racer.twist';

export function savedTwist(): TwistId {
  try { const v = localStorage.getItem(TWIST_KEY); return isTwist(v) ? v : DEFAULT_TWIST; } catch { return DEFAULT_TWIST; }
}
export function saveTwist(t: TwistId): void {
  try { localStorage.setItem(TWIST_KEY, t); } catch { /* private mode */ }
}

/** HUD ability slot state (see hud.setAbility). */
export interface AbilitySlot {
  twist: TwistId; name: string; color: string;
  /** 0..1 ring fill. */
  fill: number;
  state: 'ready' | 'active' | 'cooldown' | 'charging';
  label: string;
  /** Key hint shown on the slot. */
  key: string;
  /** Grapple: a target is locked (reticle visible). */
  locked?: boolean;
  /** Spun out by a rival's trail right now. */
  spun?: boolean;
}

/** Remote racer pose source (RemoteCarsView). */
export interface RemoteSource {
  readonly ids: string[];
  pose(id: string): { x: number; y: number; z: number; heading: number } | null;
}

export interface AbilityFxOpts {
  scene: THREE.Scene;
  twist: TwistId;
  selfId: string;
  /** Track sampler for static grapple anchors (null = none). */
  track: { at(s: number): { x: number; z: number; h: number }; lengthM: number; wallHalf: number; roadHalf?: number } | null;
  /** Ground height for drawing decals / posts (route maps have terrain; circuits are flat at 0). */
  groundY?: (x: number, z: number) => number;
  remotes?: RemoteSource | null;
  colorOf?: (id: string) => string | null;
  /** Online: announce local activations. */
  send?: (m: { twist: string; x: number; z: number; heading: number; tid?: string; tx?: number; tz?: number }) => void;
  /** Camera shake hook. */
  shake?: (a: number) => void;
}

const MAX_P = 500;
const UP = new THREE.Vector3(0, 1, 0);
const WHITE = new THREE.Color('#ffffff');

/** Small additive particle pool (bursts, paint spray, ghost wisps, spin-out stars). */
class Puffs {
  readonly points: THREE.Points;
  private pos = new Float32Array(MAX_P * 3);
  private col = new Float32Array(MAX_P * 3);
  private vel = new Float32Array(MAX_P * 3);
  private life = new Float32Array(MAX_P);
  private max = new Float32Array(MAX_P);
  private base = new Float32Array(MAX_P * 3);
  private grav = new Float32Array(MAX_P);
  private head = 0;
  private c = new THREE.Color();
  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.points = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.45, map: dotTexture(), alphaTest: 0.02, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.points.frustumCulled = false;
    this.pos.fill(-9999);
  }
  emit(x: number, y: number, z: number, color: string | number, vx: number, vy: number, vz: number, life = 0.6, gravity = 6) {
    const i = this.head; this.head = (this.head + 1) % MAX_P;
    this.c.set(color);
    this.pos.set([x, y, z], i * 3);
    this.vel.set([vx, vy, vz], i * 3);
    this.base.set([this.c.r, this.c.g, this.c.b], i * 3);
    this.life[i] = life; this.max[i] = life; this.grav[i] = gravity;
  }
  burst(x: number, y: number, z: number, color: string, n: number, speed: number) {
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2, u = Math.random();
      this.emit(x, y + 0.6, z, color, Math.cos(a) * speed * (0.4 + u), 2 + Math.random() * speed * 0.5, Math.sin(a) * speed * (0.4 + u), 0.5 + Math.random() * 0.4);
    }
  }
  update(dt: number) {
    for (let i = 0; i < MAX_P; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      if (this.life[i] <= 0) { this.pos[i * 3 + 1] = -9999; continue; }
      this.vel[i * 3 + 1] -= this.grav[i] * dt;
      for (let k = 0; k < 3; k++) this.pos[i * 3 + k] += this.vel[i * 3 + k] * dt;
      const f = Math.min(1, (this.life[i] / this.max[i]) * 1.6); // additive: darker = fainter
      for (let k = 0; k < 3; k++) this.col[i * 3 + k] = this.base[i * 3 + k] * f;
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.color.needsUpdate = true;
  }
}

/** Round soft dot for particles (points are squares without it). */
function dotTexture(): THREE.Texture {
  const s = 32;
  const cv = document.createElement('canvas');
  cv.width = cv.height = s;
  const g = cv.getContext('2d')!;
  const grd = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.45, 'rgba(255,255,255,0.85)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, s, s);
  return new THREE.CanvasTexture(cv);
}

/** Soft paint-splat texture (white; tinted per instance). */
function splatTexture(): THREE.Texture {
  const s = 64;
  const cv = document.createElement('canvas');
  cv.width = cv.height = s;
  const g = cv.getContext('2d')!;
  g.clearRect(0, 0, s, s);
  const grd = g.createRadialGradient(s / 2, s / 2, s * 0.18, s / 2, s / 2, s * 0.5);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.75, 'rgba(255,255,255,0.95)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, s, s);
  // a few darker speckles so it reads as sprayed paint
  g.fillStyle = 'rgba(200,200,200,0.5)';
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 26; i++) { g.beginPath(); g.arc(8 + rnd() * 48, 8 + rnd() * 48, 1 + rnd() * 2.5, 0, Math.PI * 2); g.fill(); }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

interface RemoteEmitter { id: string; twist: TwistId; ab: AbilityState; tx?: number; tz?: number; rope: number }

export class AbilityFx {
  readonly field = new HazardField();
  readonly env: AbilityEnv;
  readonly twist: TwistId;
  private anchors: GrappleTarget[];
  private remoteEmit = new Map<string, RemoteEmitter>();
  private group = new THREE.Group();
  private puffs = new Puffs();
  private paintMesh: THREE.InstancedMesh;
  private paintTex: THREE.Texture;
  private trailMesh: THREE.InstancedMesh;
  private anchorMesh: THREE.InstancedMesh | null = null;
  private anchorHeads: THREE.InstancedMesh | null = null;
  private rope: THREE.Line;
  private remoteRopes = new Map<string, THREE.Line>();
  private reticle: THREE.Mesh;
  private paintVer = -1;
  private lastUses = 0;
  private wasReady = true;
  private wasSpin = false;
  private locked: GrappleTarget | null = null;
  private emitAcc = 0;
  private time = 0;
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v3 = new THREE.Vector3();
  private s3 = new THREE.Vector3();
  private col = new THREE.Color();
  private ownColor: string;
  private gy: (x: number, z: number) => number;

  constructor(private o: AbilityFxOpts) {
    this.twist = o.twist;
    this.ownColor = getAbility(o.twist).info.color;
    const side = o.track ? Math.min(o.track.wallHalf, (o.track.roadHalf ?? o.track.wallHalf) + 2) : 0;
    this.anchors = o.twist === 'grapple' && o.track ? anchorsAlong((s) => o.track!.at(s), o.track.lengthM, side) : [];
    this.gy = o.groundY ?? (() => 0);
    this.env = this.field.envFor(o.selfId, () => this.targets());
    o.scene.add(this.group);
    this.group.add(this.puffs.points);

    // paint decals
    this.paintTex = splatTexture();
    const pg = new THREE.PlaneGeometry(PAINT.cell * 1.25, PAINT.cell * 1.25).rotateX(-Math.PI / 2);
    this.paintMesh = new THREE.InstancedMesh(pg, new THREE.MeshBasicMaterial({
      map: this.paintTex, transparent: true, opacity: 0.62, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    }), 4000);
    this.paintMesh.count = 0;
    this.paintMesh.frustumCulled = false;
    this.paintMesh.renderOrder = 1;
    this.group.add(this.paintMesh);

    // ghost trail wisps
    this.trailMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.75, 1), new THREE.MeshBasicMaterial({
      transparent: true, opacity: 0.78, depthWrite: false,
    }), 800);
    this.trailMesh.count = 0;
    this.trailMesh.frustumCulled = false;
    this.group.add(this.trailMesh);

    // grapple: anchor posts with glowing heads, rope, lock-on reticle
    if (this.anchors.length) {
      const n = this.anchors.length;
      this.anchorMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.16, 0.24, 6, 6).translate(0, 3, 0),
        new THREE.MeshStandardMaterial({ color: 0x2b3a55, roughness: 0.6, metalness: 0.4 }), n);
      this.anchorHeads = new THREE.InstancedMesh(new THREE.TorusGeometry(0.7, 0.16, 8, 20),
        new THREE.MeshBasicMaterial({ color: 0x7fd3ff }), n);
      this.anchors.forEach((a, i) => {
        const g = this.gy(a.x, a.z);
        this.m4.makeTranslation(a.x, g, a.z);
        this.anchorMesh!.setMatrixAt(i, this.m4);
        this.m4.makeTranslation(a.x, g + 6.4, a.z);
        this.anchorHeads!.setMatrixAt(i, this.m4);
      });
      this.group.add(this.anchorMesh, this.anchorHeads);
    }
    this.rope = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
      new THREE.LineBasicMaterial({ color: 0x9be7ff, transparent: true, opacity: 0.95 }));
    this.rope.frustumCulled = false;
    this.rope.visible = false;
    this.group.add(this.rope);
    this.reticle = new THREE.Mesh(new THREE.TorusGeometry(1.3, 0.12, 8, 28), new THREE.MeshBasicMaterial({
      color: 0x9be7ff, transparent: true, opacity: 0.9, depthTest: false,
    }));
    this.reticle.renderOrder = 20;
    this.reticle.visible = false;
    this.group.add(this.reticle);
  }

  /** Grapple candidates: static anchors + rivals (by their interpolated pose). */
  private targets(): GrappleTarget[] {
    if (this.twist !== 'grapple') return [];
    const r = this.o.remotes;
    if (!r) return this.anchors;
    const out = this.anchors.slice();
    for (const id of r.ids) {
      const p = r.pose(id);
      if (p) out.push({ id: `r:${id}`, x: p.x, z: p.z, rival: true });
    }
    return out;
  }

  /** A rival fired their twist (network). Replayed through the same shared ability code. */
  onRemote(m: AbilityEventMsg): void {
    if (!isTwist(m.twist) || m.id === this.o.selfId) return;
    const ab = { ...createAbilityState(), t: getAbility(m.twist).info.activeTime, lx: m.x, lz: m.z, uses: 1 };
    this.remoteEmit.set(m.id, { id: m.id, twist: m.twist, ab, tx: m.tx, tz: m.tz, rope: Infinity });
    const c = this.o.colorOf?.(m.id) ?? getAbility(m.twist).info.color;
    this.puffs.burst(m.x, this.gy(m.x, m.z) + 0.3, m.z, c, 18, 6);
    if (m.twist === 'ghost-trail') {
      // first drop where it was fired (the shared step drops the following ones as the car moves)
      const sh = Math.sin(m.heading), ch = Math.cos(m.heading);
      this.field.add(m.id, { kind: 'trail', x: m.x - sh * TRAIL.back, y: 0, z: m.z - ch * TRAIL.back });
    } else if (m.twist === 'paint') {
      this.field.add(m.id, { kind: 'paint', x: m.x, y: 0, z: m.z, heading: m.heading });
    }
  }

  /** Fixed step, before stepCar. */
  preStep(dt: number): void {
    this.field.step(dt);
    const r = this.o.remotes;
    for (const [id, e] of this.remoteEmit) {
      const p = r?.pose(id) ?? null;
      if (!p || e.ab.t <= 0) { this.remoteEmit.delete(id); continue; }
      if (e.twist === 'grapple') {
        e.ab.t = Math.max(0, e.ab.t - dt);
        if (e.tx !== undefined && e.tz !== undefined && Math.hypot(p.x - e.tx, p.z - e.tz) < GRAPPLE.releaseDist) e.ab.t = 0;
        continue;
      }
      // same shared step as the rival's own client: drops trail / paint by distance travelled
      const ghost: CarState = { ...createCar(p.x, p.z, p.heading, e.twist), y: p.y, ab: e.ab };
      getAbility(e.twist).step(ghost, { throttle: 0, steer: 0, drift: false, jump: false }, dt, { started: false, ended: null }, this.field.envFor(id));
      e.ab = ghost.ab;
    }
  }

  /** Fixed step, after stepCar: activation / hit / ready edges => audio, fx, network. */
  postStep(prev: CarState, car: CarState): void {
    const ab = car.ab;
    if (ab.uses !== this.lastUses) {
      this.lastUses = ab.uses;
      this.onActivate(car);
    }
    if (ab.spin > 0 && !this.wasSpin) {
      audio.event('wallHit', 0.9);
      audio.event('land', 0.8);
      this.o.shake?.(0.7);
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        this.puffs.emit(car.x, car.y + 1.4, car.z, k % 2 ? '#FFE27A' : '#B65CFF', Math.cos(a) * 3, 2.5, Math.sin(a) * 3, 0.8, 3);
      }
    }
    this.wasSpin = ab.spin > 0;
    // grapple release with slingshot
    if (prev.ab.tid && !ab.tid && this.twist === 'grapple') {
      this.puffs.burst(car.x, car.y, car.z, '#9be7ff', 14, 5);
    }
    const ready = this.twist !== 'drift-charge' && ab.t <= 0 && ab.cd <= 0;
    if (ready && !this.wasReady && prev.ab.cd > 1) audio.event('countdownTick'); // a proper cooldown ended (not a whiff)
    this.wasReady = ready;
  }

  private onActivate(car: CarState): void {
    const info = getAbility(this.twist).info;
    this.puffs.burst(car.x, car.y, car.z, info.color, 26, 7);
    this.o.shake?.(0.25);
    if (this.twist === 'grapple') { audio.event('tierUp2'); audio.event('jump'); }
    else if (this.twist === 'ghost-trail') { audio.event('respawn'); audio.event('tierUp3'); }
    else if (this.twist === 'paint') { audio.event('tierUp1'); audio.event('respawn'); }
    const ab = car.ab;
    this.o.send?.({
      twist: this.twist, x: car.x, z: car.z, heading: car.heading,
      ...(this.twist === 'grapple' && ab.tid ? { tid: ab.tid, tx: ab.tx, tz: ab.tz } : {}),
    });
  }

  /** Render frame. `paused` freezes particles/animation. */
  update(frameDt: number, car: CarState, rx: number, ry: number, rz: number, paused: boolean): void {
    const dt = paused ? 0 : frameDt;
    this.time += dt;
    const own = this.o.colorOf?.(this.o.selfId) ?? this.ownColor;
    // paint decals (rebuilt when the field changes)
    if (this.field.paintVersion !== this.paintVer) {
      this.paintVer = this.field.paintVersion;
      let i = 0;
      for (const c of this.field.paint.values()) {
        if (c.until <= this.field.time) continue;
        const p = HazardField.cellCenter(c);
        // stable pseudo-random spin per cell so the splats don't line up
        const rot = ((c.ix * 73856093) ^ (c.iz * 19349663)) % 628 / 100;
        this.q.setFromAxisAngle(UP, rot);
        this.m4.compose(this.v3.set(p.x, this.gy(p.x, p.z) + 0.05, p.z), this.q, this.s3.set(1, 1, 1));
        this.paintMesh.setMatrixAt(i, this.m4);
        this.paintMesh.setColorAt(i, this.col.set(c.owner === this.o.selfId ? own : this.o.colorOf?.(c.owner) ?? '#FF9F1C'));
        if (++i >= 4000) break;
      }
      this.paintMesh.count = i;
      this.paintMesh.instanceMatrix.needsUpdate = true;
      if (this.paintMesh.instanceColor) this.paintMesh.instanceColor.needsUpdate = true;
    }
    // ghost wisps: bob, pulse and fade with age
    const tr = this.field.trail;
    let n = 0;
    for (let i = 0; i < tr.length && n < 800; i++) {
      const d = tr[i];
      const age = this.field.time - d.born, left = d.until - this.field.time;
      if (left <= 0) continue;
      const k = Math.min(1, age * 6) * Math.min(1, left / 1.2);
      const s = (0.7 + 0.3 * Math.sin(this.time * 6 + i * 0.7)) * k;
      this.q.identity();
      this.m4.compose(this.v3.set(d.x, this.gy(d.x, d.z) + 0.7 + Math.sin(this.time * 3 + i) * 0.25, d.z), this.q, this.s3.set(s, s * 1.3, s));
      this.trailMesh.setMatrixAt(n, this.m4);
      const base = d.owner === this.o.selfId ? own : this.o.colorOf?.(d.owner) ?? '#7B4DFF';
      this.col.set(base).lerp(WHITE, 0.1 + 0.3 * (1 - k));
      this.trailMesh.setColorAt(n, this.col);
      n++;
    }
    this.trailMesh.count = n;
    this.trailMesh.instanceMatrix.needsUpdate = true;
    if (this.trailMesh.instanceColor) this.trailMesh.instanceColor.needsUpdate = true;

    // particles while an ability is running
    if (dt > 0) {
      this.emitAcc += dt * 60;
      const ab = car.ab;
      while (this.emitAcc >= 1) {
        this.emitAcc -= 1;
        if (ab.t > 0 && this.twist === 'paint') {
          const sh = Math.sin(car.heading), ch = Math.cos(car.heading);
          for (let k = 0; k < 2; k++) {
            const side = (Math.random() - 0.5) * 3;
            this.puffs.emit(rx - sh * 1.8 + ch * side, ry + 0.4, rz - ch * 1.8 - sh * side, own, car.vx * 0.4 + (Math.random() - 0.5) * 3, 1 + Math.random() * 2, car.vz * 0.4 + (Math.random() - 0.5) * 3, 0.45, 9);
          }
        } else if (ab.t > 0 && this.twist === 'ghost-trail') {
          const sh = Math.sin(car.heading), ch = Math.cos(car.heading);
          this.puffs.emit(rx - sh * 2.4 + (Math.random() - 0.5), ry + 0.8, rz - ch * 2.4 + (Math.random() - 0.5), '#C9B6FF', (Math.random() - 0.5) * 1.5, 1.5, (Math.random() - 0.5) * 1.5, 0.9, -1);
        } else if (ab.surf > 0 && car.speedKmh > 60 && Math.random() < 0.35) {
          this.puffs.emit(rx + (Math.random() - 0.5) * 2, ry + 0.2, rz + (Math.random() - 0.5) * 2, own, 0, 2.5, 0, 0.35, 4);
        }
      }
      for (const [id, e] of this.remoteEmit) {
        if (e.twist === 'grapple') continue;
        const p = this.o.remotes?.pose(id);
        if (p && Math.random() < 0.6) this.puffs.emit(p.x, p.y + 0.6, p.z, this.o.colorOf?.(id) ?? '#ffffff', (Math.random() - 0.5) * 3, 2, (Math.random() - 0.5) * 3, 0.5, 5);
      }
    }
    this.puffs.update(dt);

    // grapple rope + lock-on reticle
    const ab = car.ab;
    this.rope.visible = this.twist === 'grapple' && ab.t > 0 && !!ab.tid;
    if (this.rope.visible) {
      const pa = this.rope.geometry.attributes.position as THREE.BufferAttribute;
      const ty = this.gy(ab.tx, ab.tz) + (ab.tid.startsWith('a:') ? 6.4 : 0.9);
      pa.setXYZ(0, rx, ry + 1.1, rz); pa.setXYZ(1, ab.tx, ty, ab.tz); pa.needsUpdate = true;
    }
    this.locked = this.twist === 'grapple' && ab.t <= 0 && ab.cd <= 0 ? pickGrappleTarget(car, this.targets()) : null;
    this.reticle.visible = !!this.locked || this.rope.visible;
    if (this.reticle.visible) {
      const tx = this.locked ? this.locked.x : ab.tx, tz = this.locked ? this.locked.z : ab.tz;
      const tid = this.locked ? this.locked.id : ab.tid;
      this.reticle.position.set(tx, this.gy(tx, tz) + (tid.startsWith('a:') ? 6.4 : 1.2), tz);
      this.reticle.rotation.set(0, car.heading + this.time * 2, 0);
      const pulse = 1 + 0.15 * Math.sin(this.time * 10);
      this.reticle.scale.setScalar(this.rope.visible ? 0.8 : pulse);
      (this.reticle.material as THREE.MeshBasicMaterial).color.set(this.rope.visible ? '#FFE27A' : '#9be7ff');
    }
    if (this.anchorHeads) this.anchorHeads.rotation.y = 0;

    // remote grapple ropes
    for (const [id, line] of this.remoteRopes) {
      const e = this.remoteEmit.get(id);
      if (!e || e.twist !== 'grapple') { this.group.remove(line); line.geometry.dispose(); (line.material as THREE.Material).dispose(); this.remoteRopes.delete(id); }
    }
    for (const [id, e] of this.remoteEmit) {
      if (e.twist !== 'grapple' || e.tx === undefined || e.tz === undefined) continue;
      const p = this.o.remotes?.pose(id); if (!p) continue;
      let line = this.remoteRopes.get(id);
      if (!line) {
        line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: this.o.colorOf?.(id) ?? '#9be7ff' }));
        line.frustumCulled = false;
        this.group.add(line);
        this.remoteRopes.set(id, line);
      }
      const pa = line.geometry.attributes.position as THREE.BufferAttribute;
      pa.setXYZ(0, p.x, p.y + 1.1, p.z); pa.setXYZ(1, e.tx, this.gy(e.tx, e.tz) + 3, e.tz); pa.needsUpdate = true;
    }
  }

  /** HUD slot for the local car. */
  hud(car: CarState): AbilitySlot {
    const a = getAbility(this.twist);
    const h = a.hud(car);
    return {
      twist: this.twist, name: a.info.name, color: a.info.color, ...h,
      key: this.twist === 'drift-charge' ? 'Shift' : 'E',
      locked: this.twist === 'grapple' ? !!this.locked : undefined,
      spun: car.ab.spin > 0,
      label: car.ab.spin > 0 ? 'Spun out!' : this.twist === 'grapple' && h.state === 'ready' && !this.locked ? 'No target' : h.label,
    };
  }

  /** Restart: wipe hazards and edge trackers. */
  reset(): void {
    this.field.clear();
    this.remoteEmit.clear();
    this.lastUses = 0; this.wasReady = true; this.wasSpin = false; this.paintVer = -1;
  }

  dispose(): void {
    this.o.scene.remove(this.group);
    this.group.traverse((c) => {
      const m = c as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (mat) (Array.isArray(mat) ? mat : [mat]).forEach((x) => { (x as THREE.MeshBasicMaterial).map?.dispose(); x.dispose(); });
    });
    this.remoteRopes.clear();
  }
}
