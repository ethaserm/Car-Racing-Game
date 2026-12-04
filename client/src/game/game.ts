import * as THREE from 'three';
import { createCar, stepCar, applyWallHit, DT, MAX_SPEED_KMH, createRecorder, sampleGhost, serializeGhost, parseGhost, pickBest, DEFAULT_TRACK_ID } from '@racer/shared';
import type { CarState, GhostRun } from '@racer/shared';
import { GhostCar } from './ghostCar';
import { createHud } from '../ui/hud';
import { buildWorld } from './world';
import { loadAssets } from './assets';
import { createPost, getQuality } from './post';
import type { Quality } from './post';
import { buildCarMesh } from './carMesh';
import { Sparks, SpeedLines } from './particles';
import { KeyInput } from './input';
import { loadTrack } from './track';
import type { Track } from './track';

const GHOST_ON_KEY = 'racer.ghost.on';
const QUALITY_KEY = 'racer.quality';
const GRASS_CAP_KMH = MAX_SPEED_KMH * 0.6;

export interface GameOptions {
  trackId: string;
  /** Called when the player presses Esc or the HUD pause button. The host decides whether to pause(). */
  onPauseRequest?: () => void;
  /** Reserved for the game asking the host to leave the race (not triggered by the game itself yet). */
  onExit?: () => void;
}

export interface GameSession {
  /** Freeze the sim and race timer (rendering continues so the scene stays visible behind menus). */
  pause(): void;
  resume(): void;
  /** Instant restart on the same track (no reload, no asset download). Keeps the paused state. */
  restart(): void;
  isPaused(): boolean;
  /** Stop the loop, remove listeners, free GPU resources and empty the root element. Idempotent. */
  dispose(): void;
  setQuality(q: 'low' | 'high'): void;
  setGhostEnabled(on: boolean): void;
}

interface RaceInfo {
  trackId: string; lengthM: number; lap: number; laps: number; nextCp: number; nCheckpoints: number; finished: boolean; paused: boolean;
  lapTimes: number[]; bestMs: number | null; timeMs: number; s: number; lateral: number;
  ghost: { available: boolean; on: boolean; totalMs: number | null; deltaMs: number | null; visible: boolean };
}
interface DebugView { pos: [number, number, number]; look: [number, number, number]; fov?: number }
declare global {
  interface Window {
    __game?: {
      readonly car: CarState; restart(): void; readonly scene: THREE.Scene; readonly track: Track; readonly session: GameSession; readonly race: RaceInfo;
      /** Debug: override the chase camera (null restores it). */
      setDebugView(v: DebugView | null): void;
    };
    /** Debug helper: dispose the current session and start `trackId` in the same root. */
    __debugStart?: (trackId: string) => Promise<GameSession>;
  }
}

const storage = {
  get(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* quota / private mode */ } },
};

// Most recent session + its root/options, for window.__debugStart.
let current: { session: GameSession; root: HTMLElement; opts: GameOptions } | null = null;

export async function startGame(root: HTMLElement, opts: GameOptions = { trackId: DEFAULT_TRACK_ID }): Promise<GameSession> {
  const track = loadTrack(opts.trackId ?? DEFAULT_TRACK_ID);
  const trackId = track.id;
  const BEST_KEY = `racer.best.${trackId}`;
  const GHOST_KEY = `racer.ghost.${trackId}`;
  const GHOST_SPLITS_KEY = `racer.ghostSplits.${trackId}`;
  const { laps: LAPS, nCheckpoints: N_CP, lengthM: LAP_LEN, wallHalf: WALL_HALF, roadHalf: ROAD_HALF, checkpointS } = track;

  const loadBest = (): number | null => { const v = parseFloat(storage.get(BEST_KEY) ?? ''); return Number.isFinite(v) ? v : null; };
  const loadGhost = (): { run: GhostRun | null; splits: number[] | null } => {
    try {
      const raw = storage.get(GHOST_KEY);
      const run = raw ? parseGhost(raw) : null;
      if (!run || run.trackId !== trackId) return { run: null, splits: null };
      let splits: number[] | null = null;
      const sp: unknown = JSON.parse(storage.get(GHOST_SPLITS_KEY) ?? 'null');
      // splits must be one finite time per checkpoint crossing and end at the run's finish time
      if (Array.isArray(sp) && sp.length === LAPS * N_CP && sp.every((v) => typeof v === 'number' && Number.isFinite(v))
        && Math.abs((sp[sp.length - 1] as number) - run.totalMs) < 1) splits = sp as number[];
      return { run, splits };
    } catch { return { run: null, splits: null }; }
  };

  // assets first (cached across sessions), so a failed load leaves nothing behind
  const assets = await loadAssets();

  let quality: Quality = getQuality();
  const renderer = new THREE.WebGLRenderer({ antialias: quality === 'low', powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  root.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(65, 1, 0.1, 1500);
  scene.add(camera);
  const world = buildWorld(scene, assets, track, { shadowMapSize: quality === 'low' ? 1024 : 2048 });
  let post = createPost(renderer, scene, camera, quality);

  const carMesh = buildCarMesh();
  scene.add(carMesh.group);
  const sparks = new Sparks();
  scene.add(sparks.points);
  const lines = new SpeedLines();
  camera.add(lines.mesh);

  const hud = createHud(root);
  const input = new KeyInput();
  const ghostCar = new GhostCar(scene);
  const rec = createRecorder(trackId);
  const loaded = loadGhost();
  let ghost: GhostRun | null = loaded.run;
  let ghostSplits: number[] | null = loaded.splits;
  let ghostOn = storage.get(GHOST_ON_KEY) !== '0';
  let ghostVisible = false;
  let splits: number[] = []; // race-elapsed ms at each checkpoint crossing this race
  let deltaMs: number | null = null;
  const syncGhostPill = () => hud.setGhost({ available: ghost !== null, on: ghostOn });
  const setGhostEnabled = (on: boolean) => {
    ghostOn = on;
    storage.set(GHOST_ON_KEY, on ? '1' : '0');
    syncGhostPill();
  };
  hud.onGhostToggle(() => setGhostEnabled(!ghostOn));
  syncGhostPill();

  const start = track.at(0);
  const spawn = () => createCar(start.x, start.z, start.h);
  let car = spawn();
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
  let paused = false;
  let disposed = false;
  let snapCamera = true;

  const restart = () => {
    if (disposed) return;
    car = spawn(); prev = { ...car }; timeMs = 0; finished = false; lastS = 0; lateral = 0;
    lapsDone = 0; nextCp = 1; lapStartMs = 0; lapTimes = []; acc = 0;
    splits = []; deltaMs = null;
    rec.reset(); rec.sample(0, car);
    input.clear();
    hud.hideResults();
    snapCamera = true;
  };

  rec.sample(0, car);

  // Record a checkpoint crossing and compare it with the ghost's crossing of the same gate.
  function split() {
    splits.push(timeMs);
    const g = ghostSplits?.[splits.length - 1];
    deltaMs = g === undefined ? null : timeMs - g;
  }

  function finishRace() {
    finished = true;
    const run = rec.finish(timeMs);
    const nb = pickBest(ghost, run);
    if (nb === run) {
      ghost = run; ghostSplits = [...splits];
      storage.set(GHOST_KEY, serializeGhost(run));
      storage.set(GHOST_SPLITS_KEY, JSON.stringify(ghostSplits));
      syncGhostPill();
    }
  }

  const wrapHalf = (d: number) => ((d + LAP_LEN * 1.5) % LAP_LEN) - LAP_LEN / 2;

  function completeLap() {
    const t = timeMs - lapStartMs;
    lapStartMs = timeMs;
    lapTimes.push(t);
    lapsDone++;
    if (bestMs === null || t < bestMs) {
      bestMs = t;
      storage.set(BEST_KEY, String(t));
    }
    nextCp = 1;
    if (lapsDone >= LAPS) {
      finishRace();
      hud.showResults({ totalMs: timeMs, lapTimes: [...lapTimes], bestMs: Math.min(...lapTimes) }, restart, opts?.onExit);
    }
  }

  // Walls, grass slowdown and checkpoint progress, applied after each sim step.
  function constrain() {
    const pr = track.project(car.x, car.z);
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
    if (Math.abs(lateral) > ROAD_HALF && car.speedKmh > GRASS_CAP_KMH) {
      const k = Math.max(GRASS_CAP_KMH / car.speedKmh, 1 - 2.5 * DT);
      car = { ...car, vx: car.vx * k, vz: car.vz * k, speedKmh: car.speedKmh * k };
    }
    lastS = pr.s;
    if (finished) return;
    // checkpoint gates must be crossed in order; index 0 is the finish line
    const target = checkpointS[nextCp % N_CP];
    const dp = wrapHalf(prevS - target), dc = wrapHalf(lastS - target);
    if (dp < 0 && dc >= 0 && dc - dp < LAP_LEN / 4) {
      split();
      if (nextCp === 0) completeLap();
      else nextCp = (nextCp + 1) % N_CP;
    }
  }

  const resize = () => {
    const w = Math.max(1, root.clientWidth), h = Math.max(1, root.clientHeight);
    renderer.setSize(w, h, false);
    post.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
  ro?.observe(root);
  addEventListener('resize', resize);
  resize();

  // Esc (and the HUD pause button, which dispatches an Escape keydown) asks the host to pause.
  const onKey = (e: KeyboardEvent) => {
    if (e.code !== 'Escape' && e.key !== 'Escape') return;
    if (e.repeat) return;
    if (opts.onPauseRequest) opts.onPauseRequest();
    else if (paused) session.resume(); else session.pause(); // no host menu: toggle locally
  };
  addEventListener('keydown', onKey);

  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const carVel = new THREE.Vector3();
  let camHeading = start.h;
  let fov = 65;
  let last = performance.now();
  let spark = 0;
  let raf = 0;
  let steerShown = 0;
  let debugView: DebugView | null = null;

  function frame(now: number) {
    if (disposed) return;
    raf = requestAnimationFrame(frame);
    const frameDt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    // While paused, the sim, timer, particles and input are frozen; the scene is still rendered.
    const simDt = paused ? 0 : frameDt;

    if (input.restartQueued) { input.restartQueued = false; if (!paused) restart(); }
    const inp = input.read();
    if (finished || paused) { inp.throttle = 0; inp.steer = 0; inp.drift = false; inp.jump = false; }
    if (!paused) {
      acc += frameDt;
      while (acc >= DT) {
        prev = { ...car };
        car = stepCar(car, inp, DT);
        inp.jump = false;
        constrain();
        acc -= DT;
        if (!finished) { timeMs += DT * 1000; rec.sample(timeMs, car); }
      }
      steerShown = inp.steer;
    }
    const a = acc / DT;
    // Race-elapsed time matching the interpolated render state; drives both HUD timer and ghost.
    const elapsedMs = finished ? timeMs : Math.max(0, timeMs - (1 - a) * DT * 1000);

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
    for (const w of carMesh.wheels) w.rotation.x += (car.speedKmh / 3.6) * simDt / 0.42;
    carMesh.setSteer(steerShown);

    // chase camera
    const speedT = Math.min(1, car.speedKmh / MAX_SPEED_KMH);
    const boost = Math.min(1, car.boostLeft > 0 ? car.boostStrength / 0.5 : 0);
    if (snapCamera) camHeading = heading;
    let camDh = heading - camHeading;
    camDh = Math.atan2(Math.sin(camDh), Math.cos(camDh));
    camHeading += camDh * Math.min(1, simDt * 5);
    const back = 7.5 + speedT * 1.5, up = 3.2 + speedT * 0.4;
    tmp.set(x - Math.sin(camHeading) * back, y * 0.5 + up, z - Math.cos(camHeading) * back);
    if (snapCamera || frameDt > 0.09 || camPos.lengthSq() === 0) camPos.copy(tmp); else camPos.lerp(tmp, Math.min(1, simDt * 8));
    snapCamera = false;
    camera.position.copy(camPos);
    camLook.set(x + Math.sin(camHeading) * 8, y * 0.5 + 1.2, z + Math.cos(camHeading) * 8);
    camera.lookAt(camLook);
    const targetFov = 62 + speedT * 16 + boost * 10;
    fov += (targetFov - fov) * Math.min(1, simDt * 6);
    camera.fov = fov;
    if (debugView) {
      camera.position.set(...debugView.pos);
      camera.lookAt(...debugView.look);
      camera.fov = debugView.fov ?? 60;
    }
    camera.updateProjectionMatrix();

    carMesh.group.updateMatrixWorld();
    if (!paused) {
      // sparks on rear wheels while drifting
      if (car.drifting && car.grounded) {
        spark += frameDt * 120;
        carVel.set(car.vx, 0, car.vz);
        while (spark >= 1) {
          spark -= 1;
          for (const l of carMesh.rearWheelLocal) {
            tmp.copy(l).applyMatrix4(carMesh.group.matrixWorld);
            sparks.emit(tmp, car.driftTier, carVel);
          }
        }
      }
      sparks.update(frameDt);
      lines.update(frameDt, boost);
    }
    world.update(now / 1000, carMesh.group.position, camera);

    // ghost replay (hidden before the clock starts, after finishing, or when toggled off)
    const gf = ghost && ghostOn && !finished && timeMs > 0 ? sampleGhost(ghost, elapsedMs) : null;
    ghostVisible = gf !== null;
    ghostCar.update(gf);

    hud.update({
      speedKmh: car.speedKmh, driftTier: car.driftTier, driftTime: car.driftTime, boostLeft: car.boostLeft,
      timeMs: elapsedMs, ghostDeltaMs: ghost && ghostOn ? deltaMs : null, lap: Math.min(lapsDone + 1, LAPS), laps: LAPS, position: 1, players: 1, bestMs,
      distanceToNextM: finished ? null : track.forwardDist(lastS, checkpointS[nextCp % N_CP]), seed: track.name,
    });

    post.render();
  }

  const disposeObject = (o: THREE.Object3D) => {
    const geos = new Set<THREE.BufferGeometry>(), mats = new Set<THREE.Material>();
    o.traverse((c) => {
      const m = c as THREE.Mesh;
      if (m.geometry) geos.add(m.geometry);
      if (m.material) (Array.isArray(m.material) ? m.material : [m.material]).forEach((x) => mats.add(x));
    });
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => m.dispose());
  };

  const session: GameSession = {
    pause() {
      if (disposed || paused) return;
      paused = true;
      input.clear();
    },
    resume() {
      if (disposed || !paused) return;
      paused = false;
      input.clear();
      last = performance.now(); // no catch-up burst after the pause
    },
    restart,
    isPaused: () => paused,
    setQuality(q) {
      if (disposed || q === quality) return;
      quality = q;
      storage.set(QUALITY_KEY, q);
      post.dispose();
      post = createPost(renderer, scene, camera, q);
      world.setShadowMapSize(q === 'low' ? 1024 : 2048);
      resize();
    },
    setGhostEnabled(on) { if (!disposed) setGhostEnabled(on); },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(raf);
      removeEventListener('keydown', onKey);
      removeEventListener('resize', resize);
      ro?.disconnect();
      input.dispose();
      hud.destroy();
      ghostCar.dispose();
      world.dispose();
      scene.remove(carMesh.group, sparks.points);
      camera.remove(lines.mesh);
      disposeObject(carMesh.group);
      disposeObject(sparks.points);
      disposeObject(lines.mesh);
      post.dispose();
      renderer.renderLists.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      root.replaceChildren();
      if (current?.session === session) current = null;
      if (window.__game?.session === session) delete window.__game;
    },
  };

  window.__game = {
    get car() { return car; }, restart, scene, track, session,
    setDebugView(v) { debugView = v; },
    get race() {
      return {
        trackId, lengthM: LAP_LEN, lap: Math.min(lapsDone + 1, LAPS), laps: LAPS, nextCp, nCheckpoints: N_CP, finished, paused, lapTimes, bestMs, timeMs, s: lastS, lateral,
        ghost: { available: ghost !== null, on: ghostOn, totalMs: ghost?.totalMs ?? null, deltaMs, visible: ghostVisible },
      };
    },
  };
  current = { session, root, opts };
  window.__debugStart = async (id: string) => {
    const c = current;
    if (!c) throw new Error('no game session to replace');
    c.session.dispose();
    return startGame(c.root, { ...c.opts, trackId: id });
  };

  raf = requestAnimationFrame(frame);
  return session;
}
