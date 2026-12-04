import * as THREE from 'three';
import { createCar, stepCar, applyWallHit, DT, MAX_SPEED_KMH } from '@racer/shared';
import type { CarState } from '@racer/shared';
import { createHud } from '../ui/hud';
import { buildWorld } from './world';
import { buildCarMesh } from './carMesh';
import { Sparks, SpeedLines } from './particles';
import { KeyInput } from './input';
import { ROAD_LENGTH, ROAD_WIDTH, WALL_HALF, LAPS, N_CHECKPOINTS, checkpointS, forwardDist, project } from './track';

const SEED = 'local';
const BEST_KEY = `racer.best.${SEED}`;
const GRASS_CAP_KMH = MAX_SPEED_KMH * 0.6;
const loadBest = (): number | null => {
  try { const v = parseFloat(localStorage.getItem(BEST_KEY) ?? ''); return Number.isFinite(v) ? v : null; } catch { return null; }
};

declare global { interface Window { __game?: { readonly car: CarState; restart(): void; readonly scene: THREE.Scene; readonly race: { lap: number; laps: number; nextCp: number; finished: boolean; lapTimes: number[]; bestMs: number | null; timeMs: number; s: number; lateral: number } } } }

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
  let lateral = 0;
  let acc = 0;
  let bestMs: number | null = loadBest();
  let finished = false;
  let lapsDone = 0;
  let nextCp = 1;
  let lapStartMs = 0;
  let lapTimes: number[] = [];

  const restart = () => {
    car = createCar(); prev = { ...car }; timeMs = 0; finished = false; lastS = 0; lateral = 0;
    lapsDone = 0; nextCp = 1; lapStartMs = 0; lapTimes = []; acc = 0;
    hud.hideResults();
  };
  window.__game = {
    get car() { return car; }, restart, scene,
    get race() { return { lap: Math.min(lapsDone + 1, LAPS), laps: LAPS, nextCp, finished, lapTimes, bestMs, timeMs, s: lastS, lateral }; },
  };

  const wrapHalf = (d: number) => ((d + ROAD_LENGTH * 1.5) % ROAD_LENGTH) - ROAD_LENGTH / 2;

  function completeLap() {
    const t = timeMs - lapStartMs;
    lapStartMs = timeMs;
    lapTimes.push(t);
    lapsDone++;
    if (bestMs === null || t < bestMs) {
      bestMs = t;
      try { localStorage.setItem(BEST_KEY, String(t)); } catch { /* ignore */ }
    }
    nextCp = 1;
    if (lapsDone >= LAPS) {
      finished = true;
      hud.showResults({ totalMs: timeMs, lapTimes: [...lapTimes], bestMs: Math.min(...lapTimes) }, restart);
    }
  }

  // Walls, grass slowdown and checkpoint progress, applied after each sim step.
  function constrain() {
    const pr = project(car.x, car.z);
    const prevS = lastS;
    lateral = pr.lateral;
    const side = Math.sign(pr.lateral) || 1;
    const excess = Math.abs(pr.lateral) - WALL_HALF;
    if (excess > 0) {
      let c = { ...car };
      c.x -= pr.nx * side * excess; c.z -= pr.nz * side * excess;
      const into = (c.vx * pr.nx + c.vz * pr.nz) * side; // m/s toward the wall
      if (into > 0) {
        c = applyWallHit(c, Math.min(1, (into * 3.6) / 100));
        const into2 = (c.vx * pr.nx + c.vz * pr.nz) * side;
        if (into2 > 0) { c.vx -= pr.nx * side * into2; c.vz -= pr.nz * side * into2; }
        c.speedKmh = Math.hypot(c.vx, c.vz) * 3.6;
      }
      car = c;
      lateral = side * WALL_HALF;
    }
    if (Math.abs(lateral) > ROAD_WIDTH / 2 && car.speedKmh > GRASS_CAP_KMH) {
      const k = Math.max(GRASS_CAP_KMH / car.speedKmh, 1 - 2.5 * DT);
      car = { ...car, vx: car.vx * k, vz: car.vz * k, speedKmh: car.speedKmh * k };
    }
    lastS = pr.s;
    if (finished) return;
    // checkpoint gates must be crossed in order; index 0 is the finish line
    const target = checkpointS[nextCp % N_CHECKPOINTS];
    const dp = wrapHalf(prevS - target), dc = wrapHalf(lastS - target);
    if (dp < 0 && dc >= 0 && dc - dp < ROAD_LENGTH / 4) {
      if (nextCp === 0) completeLap();
      else nextCp = (nextCp + 1) % N_CHECKPOINTS;
    }
  }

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
    if (finished) { inp.throttle = 0; inp.steer = 0; inp.drift = false; inp.jump = false; }
    while (acc >= DT) {
      prev = { ...car };
      car = stepCar(car, inp, DT);
      inp.jump = false;
      constrain();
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
    hud.update({
      speedKmh: car.speedKmh, driftTier: car.driftTier, driftTime: car.driftTime, boostLeft: car.boostLeft,
      timeMs, lap: Math.min(lapsDone + 1, LAPS), laps: LAPS, position: 1, players: 1, bestMs,
      distanceToNextM: finished ? null : forwardDist(lastS, checkpointS[nextCp % N_CHECKPOINTS]), seed: SEED,
    });

    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);
}
