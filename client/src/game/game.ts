import * as THREE from 'three';
import { createCar, stepCar, DT, MAX_SPEED_KMH } from '@racer/shared';
import type { CarState } from '@racer/shared';
import { createHud } from '../ui/hud';
import { buildWorld } from './world';
import { buildCarMesh } from './carMesh';
import { Sparks, SpeedLines } from './particles';
import { KeyInput } from './input';
import { ROAD_LENGTH, nearestS } from './track';

declare global { interface Window { __game?: { readonly car: CarState; restart(): void; readonly scene: THREE.Scene } } }

export function startGame(root: HTMLElement): void {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  root.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(65, 1, 0.1, 1500);
  scene.add(camera);
  buildWorld(scene);

  const carMesh = buildCarMesh();
  scene.add(carMesh.group);
  const sparks = new Sparks();
  scene.add(sparks.points);
  const lines = new SpeedLines();
  camera.add(lines.mesh);

  const hud = createHud(root);
  const input = new KeyInput();

  let car = createCar();
  let prev = { ...car };
  let timeMs = 0;
  let lastS = 0;
  let acc = 0;
  let bestMs: number | null = null;
  let finished = false;

  const restart = () => { car = createCar(); prev = { ...car }; timeMs = 0; finished = false; lastS = 0; };
  window.__game = { get car() { return car; }, restart, scene };

  const resize = () => {
    renderer.setSize(root.clientWidth, root.clientHeight, false);
    camera.aspect = root.clientWidth / root.clientHeight;
    camera.updateProjectionMatrix();
  };
  addEventListener('resize', resize);
  resize();

  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  let camHeading = 0;
  let fov = 65;
  let last = performance.now();
  let spark = 0;

  function frame(now: number) {
    requestAnimationFrame(frame);
    const frameDt = Math.min(0.1, (now - last) / 1000);
    last = now;

    if (input.restartQueued) { input.restartQueued = false; restart(); }
    acc += frameDt;
    const inp = input.read();
    while (acc >= DT) {
      prev = { ...car };
      car = stepCar(car, inp, DT);
      inp.jump = false;
      acc -= DT;
      if (!finished) timeMs += DT * 1000;
    }
    const a = acc / DT;

    // interpolated render state
    const x = prev.x + (car.x - prev.x) * a;
    const y = prev.y + (car.y - prev.y) * a;
    const z = prev.z + (car.z - prev.z) * a;
    let dh = car.heading - prev.heading;
    dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    const heading = prev.heading + dh * a;

    carMesh.group.position.set(x, y, z);
    const slip = car.drifting ? Math.atan2(car.vx * Math.cos(car.heading) - car.vz * Math.sin(car.heading), Math.max(1, car.vx * Math.sin(car.heading) + car.vz * Math.cos(car.heading))) : 0;
    carMesh.group.rotation.set(0, heading, 0);
    carMesh.group.rotation.z = THREE.MathUtils.clamp(-slip * 0.1, -0.15, 0.15);
    for (const w of carMesh.wheels) w.rotation.x += (car.speedKmh / 3.6) * frameDt / 0.42;

    // chase camera
    const speedT = Math.min(1, car.speedKmh / MAX_SPEED_KMH);
    const boost = Math.min(1, car.boostLeft > 0 ? car.boostStrength / 0.5 : 0);
    let camDh = heading - camHeading;
    camDh = Math.atan2(Math.sin(camDh), Math.cos(camDh));
    camHeading += camDh * Math.min(1, frameDt * 5);
    const back = 7.5 + speedT * 1.5, up = 3.2 + speedT * 0.4;
    tmp.set(x - Math.sin(camHeading) * back, y * 0.5 + up, z - Math.cos(camHeading) * back);
    if (frameDt > 0.09 || camPos.lengthSq() === 0) camPos.copy(tmp); else camPos.lerp(tmp, Math.min(1, frameDt * 8));
    camera.position.copy(camPos);
    camLook.set(x + Math.sin(camHeading) * 8, y * 0.5 + 1.2, z + Math.cos(camHeading) * 8);
    camera.lookAt(camLook);
    const targetFov = 62 + speedT * 16 + boost * 10;
    fov += (targetFov - fov) * Math.min(1, frameDt * 6);
    camera.fov = fov; camera.updateProjectionMatrix();

    // sparks on rear wheels while drifting
    if (car.drifting && car.grounded && car.driftTier > 0 || (car.drifting && car.grounded)) {
      spark += frameDt * 120;
      while (spark >= 1) {
        spark -= 1;
        for (const l of carMesh.rearWheelLocal) {
          tmp.copy(l).applyMatrix4(carMesh.group.matrixWorld);
          sparks.emit(tmp, car.driftTier, new THREE.Vector3(car.vx, 0, car.vz));
        }
      }
    }
    carMesh.group.updateMatrixWorld();
    sparks.update(frameDt);
    lines.update(frameDt, boost);
    (scene.userData.update as (t: number) => void)(now / 1000);

    // progress / HUD
    lastS = nearestS(car.x, car.z, lastS);
    if (!finished && lastS >= ROAD_LENGTH - 2) { finished = true; bestMs = bestMs === null ? timeMs : Math.min(bestMs, timeMs); }
    hud.update({
      speedKmh: car.speedKmh, driftTier: car.driftTier, driftTime: car.driftTime, boostLeft: car.boostLeft,
      timeMs, lap: 1, laps: 1, position: 1, players: 1, bestMs,
      distanceToNextM: Math.max(0, ROAD_LENGTH - lastS), seed: 'local',
    });

    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);
}
