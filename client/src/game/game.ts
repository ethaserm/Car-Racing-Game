import * as THREE from 'three';
import { createCar, stepCar, applyWallHit, DT, MAX_SPEED_KMH, createRecorder, sampleGhost, serializeGhost, parseGhost, pickBest, DEFAULT_TRACK_ID, RESPAWN_COOLDOWN_MS } from '@racer/shared';
import type { CarState, GhostRun, Input } from '@racer/shared';
import { connect } from '../net/net';
import type { RaceConnection, RaceView, ResultsMsg } from '../net/net';
import { RemoteCarsView } from './remoteCars';
import { GhostCar } from './ghostCar';
import { createHud } from '../ui/hud';
import { buildWorld } from './world';
import { loadAssets } from './assets';
import { createPost, getQuality } from './post';
import type { Quality } from './post';
import { buildCarMesh } from './carMesh';
import { Sparks, SpeedLines, SkidMarks } from './particles';
import { PerfOverlay } from './perf';
import { audio } from '../audio';
import { KeyInput } from './input';
import { loadRoute, loadTrack } from './track';
import { buildRouteWorld } from './terrain';
import { createRouteHud } from '../ui/hud';
import { crossedGate, distToGate, stepRouteCar } from '@racer/shared';
import type { RouteStepResult, Surface } from '@racer/shared';
import type { Track } from './track';
import { AbilityFx, savedTwist } from './abilityFx';
import { isTwist, type TwistId } from '@racer/shared';
import type { ModeController, ModeFrame } from './modes/types';

const GHOST_ON_KEY = 'racer.ghost.on';
const QUALITY_KEY = 'racer.quality';
const GRASS_CAP_KMH = MAX_SPEED_KMH * 0.6;
/** Online starting grid: two cars abreast (+-GRID_HALF_GAP_M from the centreline), rows GRID_ROW_M apart. */
const GRID_FIRST_ROW_M = 6;
const GRID_ROW_M = 8;
const GRID_HALF_GAP_M = 2.5;
/** Online: throttle held but slower than this for STUCK_S seconds => automatic respawn. */
const STUCK_KMH = 5;
const STUCK_S = 3;
/** Client-side respawn cooldown (a bit longer than the server's so clock jitter never trips 'too-frequent'). */
const RESPAWN_CLIENT_COOLDOWN_MS = RESPAWN_COOLDOWN_MS + 250;
/** After finishing online, follow the next racer still on track after this delay. */
const SPECTATE_AFTER_MS = 2000;

export interface GameOptions {
  trackId: string;
  /** Called when the player presses Esc or the HUD pause button. The host decides whether to pause(). */
  onPauseRequest?: () => void;
  /** Reserved for the game asking the host to leave the race (not triggered by the game itself yet). */
  onExit?: () => void;
  /**
   * Online race. The session starts paused with the car on its grid slot; the host calls resume() when
   * conn.raceTimeMs() reaches 0. The race clock is the server clock, the ghost is disabled, no single-player
   * results overlay is shown, and dispose() does NOT leave the room.
   */
  online?: { conn: RaceConnection; selfId: string };
  /** Twist loadout override (single-player; online always uses the room's synced twist). Default: racer.twist. */
  twist?: TwistId;
  /** Single-player mode (time trial, tutorial, daily); see modes/types.ts. Ignored online. */
  mode?: ModeController;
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
  online: { code: string; position: number; players: number; remotes: string[]; spectating: string | null; respawns: number } | null;
}
interface DebugOnline {
  conn: RaceConnection; code: string; selfId: string; session: GameSession | null;
  results: ResultsMsg | null; laps: { id: string; lap: number; lapMs: number }[]; error: string | null;
}
interface DebugView { pos: [number, number, number]; look: [number, number, number]; fov?: number }
declare global {
  interface Window {
    __game?: {
      readonly car: CarState; restart(): void; readonly scene: THREE.Scene; readonly track: Track; readonly session: GameSession; readonly race: RaceInfo;
      /** Debug: override the chase camera (null restores it). */
      setDebugView(v: DebugView | null): void;
      /** Debug / bots: replace keyboard input (null restores it). */
      setInputOverride(fn: (() => Input) | null): void;
      /** Debug: online respawn as if T was pressed (false on cooldown / offline). */
      respawn(): boolean;
    };
    /**
     * Debug helper bypassing the UI: connect, create or join a room, ready up, and when the countdown starts
     * dispose any current session, start this game online and resume it at race start. Resolves after readying.
     */
    __debugOnline?: (mode: 'create' | 'join', code?: string, o?: { name?: string; trackId?: string; laps?: number; url?: string }) => Promise<{ code: string; selfId: string }>;
    __online?: DebugOnline;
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
  // A-to-B route map (open terrain, gates) or a circuit. Routes expose a circuit-shaped adapter over the road
  // ribbon as `track`, so lap/ghost/ranking bookkeeping is shared; physics, gates and respawns branch on `route`.
  const route = loadRoute(opts.trackId);
  const track = route ? route.track : loadTrack(opts.trackId ?? DEFAULT_TRACK_ID);
  const trackId = track.id;
  const BEST_KEY = `racer.best.${trackId}`;
  const GHOST_KEY = `racer.ghost.${trackId}`;
  const GHOST_SPLITS_KEY = `racer.ghostSplits.${trackId}`;
  const online = opts.online ?? null;
  const { laps: TRACK_LAPS, nCheckpoints: N_CP, lengthM: LAP_LEN, wallHalf: WALL_HALF, roadHalf: ROAD_HALF, checkpointS } = track;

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

  const me = () => (online ? online.conn.state?.players[online.selfId] : undefined);
  const roomLaps = () => {
    const l = online?.conn.state?.laps;
    return l && l > 0 ? l : TRACK_LAPS;
  };
  let LAPS = online ? roomLaps() : TRACK_LAPS;

  // assets first (cached across sessions), so a failed load leaves nothing behind
  const assets = await loadAssets();

  let quality: Quality = getQuality();
  const renderer = new THREE.WebGLRenderer({ antialias: quality === 'low', powerPreference: 'high-performance' });
  const pixelRatioFor = (q: Quality) => Math.min(devicePixelRatio, q === 'low' ? 1 : 2);
  renderer.setPixelRatio(pixelRatioFor(quality));
  renderer.info.autoReset = false; // the composer renders several passes per frame; reset once per frame instead
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.shadowMap.enabled = quality === 'high';
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  root.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(65, 1, 0.1, 1500);
  scene.add(camera);
  const routeWorld = route ? buildRouteWorld(scene, assets, route, { shadowMapSize: quality === 'low' ? 1024 : 2048 }) : null;
  const world = routeWorld ?? buildWorld(scene, assets, track, { shadowMapSize: quality === 'low' ? 1024 : 2048 });
  world.sun.castShadow = quality === 'high';
  let post = createPost(renderer, scene, camera, quality);

  const carMesh = buildCarMesh();
  scene.add(carMesh.group);
  let ownColor = '';
  const syncOwnColor = () => {
    const c = online?.conn.state?.players[online.selfId]?.color;
    if (c && c !== ownColor) { ownColor = c; carMesh.setBodyColor(c); }
  };
  syncOwnColor();
  const sparks = new Sparks();
  scene.add(sparks.points);
  const lines = new SpeedLines();
  camera.add(lines.mesh);
  const skids = new SkidMarks();
  scene.add(skids.mesh);
  const perf = new PerfOverlay(root, renderer, () => `quality ${quality}  px ${renderer.getPixelRatio()}  ${renderer.domElement.width}x${renderer.domElement.height}`);
  const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let shake = 0;
  const addShake = (a: number) => { if (!reduceMotion) shake = Math.min(1, Math.max(shake, a)); };
  let wasGrounded = true, prevTier = 0, prevBoostLeft = 0, lastWallAt = 0;
  let audioQuiet = true;
  audio.startMusic('race');

  const hud = createHud(root);
  const routeHud = route ? createRouteHud(root, {
    bounds: route.def.bounds, road: route.terrain.road, gates: route.def.gates, lakes: route.def.lakes, chasms: route.def.chasms, ramps: route.def.ramps,
  }) : null;
  if (online) {
    // ghost is disabled online: hide its pill
    const pill = root.querySelector<HTMLElement>('.hud-ghost');
    if (pill) pill.style.display = 'none';
  }
  const input = new KeyInput();
  const mode = online ? null : opts.mode ?? null;
  const ghostCar = new GhostCar(scene);
  const rec = createRecorder(trackId);
  const loaded = online ? { run: null, splits: null } : loadGhost();
  let ghost: GhostRun | null = loaded.run;
  let ghostSplits: number[] | null = loaded.splits;
  let ghostOn = online ? false : storage.get(GHOST_ON_KEY) !== '0';
  let ghostVisible = false;
  let splits: number[] = []; // race-elapsed ms at each checkpoint crossing this race
  let deltaMs: number | null = null;
  const syncGhostPill = () => hud.setGhost({ available: ghost !== null, on: ghostOn });
  const setGhostEnabled = (on: boolean) => {
    if (online) return;
    ghostOn = on;
    storage.set(GHOST_ON_KEY, on ? '1' : '0');
    syncGhostPill();
  };
  hud.onGhostToggle(() => setGhostEnabled(!ghostOn));
  syncGhostPill();

  /** Route maps start a few metres behind the start gate, facing through it. */
  const routeStart = (back: number) => {
    const g = route!.def.gates[0];
    return { x: g.x - Math.sin(g.heading) * back, z: g.z - Math.cos(g.heading) * back, h: g.heading, s: 0 };
  };
  const start = route ? routeStart(GRID_FIRST_ROW_M) : track.at(0);
  /** Online grid slot -> pose: 2 abreast, rows GRID_ROW_M apart behind the start line, facing along the road. */
  const gridPose = (slot: number) => {
    const row = Math.floor(slot / 2), side = slot % 2 === 0 ? -1 : 1;
    const p = route ? routeStart(GRID_FIRST_ROW_M + row * GRID_ROW_M) : track.at(LAP_LEN - (GRID_FIRST_ROW_M + row * GRID_ROW_M));
    const off = side * GRID_HALF_GAP_M; // right-hand normal = (cos h, -sin h)
    return { x: p.x + Math.cos(p.h) * off, z: p.z - Math.sin(p.h) * off, h: p.h };
  };
  let gridSlot = me()?.grid ?? 0;
  const roomTwist = me()?.twist;
  const twist: TwistId = online ? (isTwist(roomTwist) ? roomTwist : savedTwist()) : opts.twist && isTwist(opts.twist) ? opts.twist : savedTwist();
  const spawnFlat = () => {
    if (!online) return createCar(start.x, start.z, start.h, twist);
    const g = gridPose(gridSlot);
    return createCar(g.x, g.z, g.h, twist);
  };
  const spawn = () => {
    const c = spawnFlat();
    if (route) c.y = route.terrain.groundAt(c.x, c.z); // on the terrain, not at y = 0
    return c;
  };
  let car = spawn();
  let prev = { ...car };
  let timeMs = 0;
  let lastS = online ? track.project(car.x, car.z).s : 0;
  let lateral = 0;
  let acc = 0;
  let bestMs: number | null = loadBest();
  let finished = false;
  let lapsDone = 0;
  let nextCp = 1;
  let lapStartMs = 0;
  let lapTimes: number[] = [];
  let paused = !!online; // online: frozen on the grid until the host resumes at race start
  let disposed = false;
  let snapCamera = true;
  // online-only state
  let raceGo = false;          // resumed at least once (race started)
  let stuckT = 0;
  let lastRespawnAt = -Infinity;
  let lastCpSentAt = -Infinity;
  let respawns = 0;
  let finishedAt = 0;
  let spectating: string | null = null;
  let rank = { position: 1, players: 1 };
  let inputOverride: (() => Input) | null = null;
  const remoteView = online ? new RemoteCarsView(scene, online.conn, online.selfId) : null;
  const unsubs: (() => void)[] = [];
  const abil = new AbilityFx({
    scene, twist, selfId: online?.selfId ?? 'me', track, remotes: remoteView,
    groundY: route ? (x, z) => route.terrain.groundAt(x, z) : undefined,
    colorOf: (id) => online?.conn.state?.players[id]?.color ?? null,
    send: online ? (m) => online.conn.sendAbility(m) : undefined,
    shake: addShake,
  });
  if (online) unsubs.push(online.conn.onAbility((m) => abil.onRemote(m)));

  const restart = () => {
    if (disposed || online) return; // no restarts in an online race
    car = spawn(); prev = { ...car }; timeMs = 0; finished = false; lastS = 0; lateral = 0;
    lapsDone = 0; nextCp = 1; lapStartMs = 0; lapTimes = []; acc = 0;
    splits = []; deltaMs = null;
    rec.reset(); rec.sample(0, car);
    input.clear();
    hud.hideResults();
    skids.reset(true); shake = 0; wasGrounded = true; prevTier = 0; prevBoostLeft = 0;
    abil.reset();
    fallPending = false; routeStep = null;
    snapCamera = true;
    mode?.onRestart?.();
  };

  rec.sample(0, car);

  // Record a checkpoint crossing and compare it with the ghost's crossing of the same gate.
  function split() {
    audio.event('checkpoint');
    splits.push(timeMs);
    const g = ghostSplits?.[splits.length - 1];
    deltaMs = g === undefined ? null : timeMs - g;
  }

  function finishRace() {
    finished = true;
    audio.event('finish');
    if (online) { finishedAt = performance.now(); return; } // server results are shown by the UI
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
    if (lapsDone < LAPS) audio.event('lap');
    if (bestMs === null || t < bestMs) {
      bestMs = t;
      if (!online) storage.set(BEST_KEY, String(t));
    }
    nextCp = 1;
    if (lapsDone >= LAPS) {
      finishRace();
      if (!online) {
        const r = { totalMs: timeMs, lapTimes: [...lapTimes], bestMs: Math.min(...lapTimes) };
        hud.showResults(r, restart, opts?.onExit, mode?.onFinish?.(r) ?? null);
      }
    }
  }

  // ---- route maps: surfaces, gate crossings and falls (the terrain itself is handled by stepRouteCar)
  let routeStep: RouteStepResult | null = null;
  let surface: Surface = 'road';
  let fallPending = false;
  const routeGateIndex = () => (route ? route.gateOfCheckpoint(nextCp % N_CP) : 0);
  function routeConstrain() {
    const r = route!;
    const rs = routeStep;
    routeStep = null;
    if (rs) {
      surface = rs.surface;
      if (rs.wall > 0.05 && performance.now() - lastWallAt > 250) { lastWallAt = performance.now(); audio.event('wallHit', rs.wall); addShake(0.12 + rs.wall * 0.3); }
    }
    lateral = 0; // no walls / centreline on route maps
    lastS = track.project(car.x, car.z).s;
    if (!finished && crossedGate(r.def.gates[routeGateIndex()], prev.x, prev.z, car.x, car.z)) {
      if (online) { online.conn.sendCheckpoint(nextCp % N_CP, timeMs); lastCpSentAt = performance.now(); }
      split();
      if (nextCp === 0) completeLap();
      else nextCp = (nextCp + 1) % N_CP;
    }
    if ((rs?.fell || fallPending) && !finished) {
      // fell into a chasm / water: back to the last gate (online: as soon as the respawn cooldown allows)
      fallPending = !respawn();
      if (!fallPending) addShake(0.3);
    }
  }

  // Walls, grass slowdown and checkpoint progress, applied after each sim step.
  function constrain() {
    if (route) { routeConstrain(); return; }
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
        const hit = Math.min(1, (into * 3.6) / 100);
        if (hit > 0.05 && performance.now() - lastWallAt > 250) { lastWallAt = performance.now(); audio.event('wallHit', hit); addShake(0.12 + hit * 0.3); }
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
      if (online) { online.conn.sendCheckpoint(nextCp % N_CP, timeMs); lastCpSentAt = performance.now(); }
      split();
      if (nextCp === 0) completeLap();
      else nextCp = (nextCp + 1) % N_CP;
    }
  }

  /** Put the car at a pose with zero speed (server snap-back or respawn). */
  function placeCar(x: number, y: number, z: number, h: number) {
    car = { ...createCar(x, z, h, twist), y, ab: { ...car.ab, t: 0, tid: '', spin: 0 } }; // cooldowns survive respawns
    prev = { ...car };
    const pr = track.project(x, z);
    lastS = pr.s; lateral = pr.lateral;
    stuckT = 0; acc = 0; snapCamera = true;
  }

  /**
   * Online respawn: back onto the centreline at the last checkpoint, facing forward, zero speed, announced to the
   * server as a legitimate teleport. Returns false while on cooldown.
   */
  function respawn(): boolean {
    if ((!online && !route) || finished) return false;
    const t = performance.now();
    if (online && t - lastRespawnAt < RESPAWN_CLIENT_COOLDOWN_MS) return false;
    if (route) {
      // route maps: back at the centre of the last gate passed (the start gate before gate 1), on the ground
      const sp = me();
      if (online && sp && sp.finishedMs < 0 && t - lastCpSentAt > 1500 && sp.nextCp !== nextCp) nextCp = sp.nextCp;
      const lastCp = (nextCp - 1 + N_CP) % N_CP;
      const pose = route.terrain.spawnAt(lastCp === 0 ? 0 : route.gateOfCheckpoint(lastCp));
      lastRespawnAt = t;
      respawns++;
      placeCar(pose.x, pose.y, pose.z, pose.heading);
      skids.reset(); audio.event('respawn');
      online?.conn.sendRespawn({ x: car.x, y: car.y, z: car.z, heading: car.heading });
      return true;
    }
    if (!online) return false;
    // If our gate progress drifted from the server's (e.g. a rejected checkpoint), adopt the server's, as long as
    // no checkpoint of ours is still in flight.
    const sp = me();
    if (sp && sp.finishedMs < 0 && t - lastCpSentAt > 1500 && (sp.nextCp !== nextCp || sp.lap !== lapsDone)) {
      nextCp = sp.nextCp; lapsDone = sp.lap;
    }
    const s0 = checkpointS[(nextCp - 1 + N_CP) % N_CP];
    const p = track.at(s0);
    lastRespawnAt = t;
    respawns++;
    placeCar(p.x, 0, p.z, p.h);
    lastS = s0;
    skids.reset(); audio.event('respawn');
    online.conn.sendRespawn({ x: car.x, y: car.y, z: car.z, heading: car.heading });
    return true;
  }

  /** Arc progress (m) over the whole race from gate bookkeeping + position along the track. */
  function progressOf(lap: number, next: number, s: number): number {
    if (route) return lap * 1e7 + (next === 0 ? N_CP : next) * 1e5 + s; // gates passed, then road position
    const last = (next - 1 + N_CP) % N_CP;
    const s0 = checkpointS[last];
    const seg = track.forwardDist(s0, checkpointS[next % N_CP]) || LAP_LEN;
    const d = Math.min(seg, Math.max(-LAP_LEN / 4, wrapHalf(s - s0)));
    return lap * LAP_LEN + s0 + d;
  }

  /** HUD position: server place once finished, else a live ranking of all racers. */
  function onlineRanking(st: RaceView | null): { position: number; players: number } {
    if (!online || !st) return { position: 1, players: 1 };
    const rows: { id: string; place: number; prog: number }[] = [];
    for (const p of Object.values(st.players)) {
      if (p.spectator) continue;
      if (p.id === online.selfId) {
        rows.push({ id: p.id, place: p.place, prog: finished ? LAPS * LAP_LEN + 1 : progressOf(lapsDone, nextCp, lastS) });
      } else {
        rows.push({ id: p.id, place: p.place, prog: p.finishedMs >= 0 ? LAPS * LAP_LEN + 1 : progressOf(p.lap, p.nextCp, track.project(p.x, p.z).s) });
      }
    }
    if (!rows.some((r) => r.id === online.selfId)) return { position: 1, players: Math.max(1, rows.length) };
    rows.sort((a, b) => (a.place || 99) - (b.place || 99) || b.prog - a.prog);
    const self = st.players[online.selfId];
    const position = self && self.place > 0 ? self.place : rows.findIndex((r) => r.id === online.selfId) + 1;
    return { position, players: rows.length };
  }

  /** After finishing: the best-placed racer still on track (null = keep watching our own car). */
  function spectateTarget(st: RaceView | null): string | null {
    if (!online || !remoteView || !st) return null;
    let best: string | null = null, bestProg = -Infinity;
    for (const id of remoteView.ids) {
      const p = st.players[id];
      if (!p || p.spectator || p.finishedMs >= 0 || !p.connected) continue;
      const prog = progressOf(p.lap, p.nextCp, track.project(p.x, p.z).s);
      if (prog > bestProg) { bestProg = prog; best = id; }
    }
    return best;
  }

  if (online) {
    unsubs.push(online.conn.onRejected((m) => {
      if (disposed || finished) return;
      if (m.kind !== 'state' && m.kind !== 'respawn') return;
      // state rejections still in flight from before our respawn refer to the old position
      if (m.kind === 'state' && performance.now() - lastRespawnAt < 600) return;
      if (typeof m.x !== 'number' || typeof m.z !== 'number') return;
      placeCar(m.x, m.y ?? 0, m.z, m.heading ?? car.heading);
    }));
    unsubs.push(online.conn.onState((st) => {
      if (disposed) return;
      syncOwnColor();
      if (raceGo) return;
      // before the start: follow lap count / grid slot changes (e.g. game started right as the countdown began)
      LAPS = roomLaps();
      const slot = st.players[online.selfId]?.grid ?? 0;
      if (slot !== gridSlot) {
        gridSlot = slot;
        const c = spawn();
        placeCar(c.x, 0, c.z, c.heading);
      }
    }));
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
  const requestPause = () => {
    if (opts.onPauseRequest) opts.onPauseRequest();
    else if (paused) session.resume(); else session.pause(); // no host menu: toggle locally
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.code === 'F3') { e.preventDefault(); if (!e.repeat) perf.toggle(); return; }
    if (e.code === 'F4') { e.preventDefault(); if (!e.repeat) session.setQuality(quality === 'high' ? 'low' : 'high'); return; }
    if (e.code !== 'Escape' && e.key !== 'Escape') return;
    if (e.repeat) return;
    requestPause();
  };
  addEventListener('keydown', onKey);

  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const carVel = new THREE.Vector3();
  let camHeading = start.h;
  let fov = 65;
  let camY = 0;
  let last = performance.now();
  let spark = 0;
  let raf = 0;
  let steerShown = 0;
  let debugView: DebugView | null = null;
  const focus = new THREE.Vector3();

  function frame(now: number) {
    if (disposed) return;
    raf = requestAnimationFrame(frame);
    const frameDt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    // While paused, the sim, timer, particles and input are frozen; the scene is still rendered.
    const simDt = paused ? 0 : frameDt;

    if (input.pauseQueued) { input.pauseQueued = false; requestPause(); }
    if (input.restartQueued) { input.restartQueued = false; if (!paused) restart(); }
    if (input.respawnQueued) { input.respawnQueued = false; if ((online || route) && !paused) respawn(); }
    const keys = input.read();
    const inp = inputOverride ? { ...inputOverride() } : keys;
    if (finished || paused) { inp.throttle = 0; inp.steer = 0; inp.drift = false; inp.jump = false; inp.ability = false; }
    if (!paused) {
      acc += frameDt;
      while (acc >= DT) {
        if (online && !finished) timeMs = Math.max(0, online.conn.raceTimeMs());
        prev = { ...car };
        const vyBefore = car.vy;
        abil.preStep(DT);
        if (route) { routeStep = stepRouteCar(route.terrain, car, inp, DT, { ability: abil.env }); car = routeStep.car; }
        else car = stepCar(car, inp, DT, { ability: abil.env });
        abil.postStep(prev, car);
        inp.jump = false; inp.ability = false;
        if (wasGrounded && !car.grounded) audio.jump();
        else if (!wasGrounded && car.grounded) { const hard = Math.min(1, Math.max(0.2, -vyBefore / 12)); audio.land(hard); addShake(0.2 + hard * 0.5); }
        wasGrounded = car.grounded;
        if (car.driftTier > prevTier) audio.tierUp(car.driftTier as 1 | 2 | 3);
        prevTier = car.driftTier;
        if (car.boostLeft > 0 && prevBoostLeft <= 0) { audio.boost(); addShake(0.6); }
        prevBoostLeft = car.boostLeft;
        constrain();
        acc -= DT;
        if (!finished && !online) { timeMs += DT * 1000; rec.sample(timeMs, car); }
        if (online && !finished) {
          // stuck (throttle held, not moving) or somehow off the track => respawn
          stuckT = inp.throttle !== 0 && car.speedKmh < STUCK_KMH ? stuckT + DT : 0;
          const off = !Number.isFinite(car.x + car.y + car.z) || Math.abs(lateral) > WALL_HALF + 1 || car.y < (route ? route.terrain.killY - 2 : -5);
          if (off || stuckT > STUCK_S) respawn();
        }
      }
      steerShown = inp.steer;
    }
    if (online) online.conn.sendState(car); // throttled to 20 Hz inside; also while frozen on the grid
    const a = acc / DT;
    // Race-elapsed time matching the interpolated render state; drives both HUD timer and ghost.
    // Online the clock is the server's race clock.
    const elapsedMs = online
      ? (finished ? timeMs : Math.max(0, online.conn.raceTimeMs()))
      : finished ? timeMs : Math.max(0, timeMs - (1 - a) * DT * 1000);
    const roomState = online ? online.conn.state : null;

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

    remoteView?.update(frameDt);
    abil.update(frameDt, car, x, y, z, paused);
    // chase camera (online, after finishing: follows the leading racer still on track)
    let fx = x, fy = y, fz = z, fh = heading, fSpeed = car.speedKmh;
    let boost = Math.min(1, car.boostLeft > 0 ? car.boostStrength / 0.5 : 0);
    if (online && finished && performance.now() - finishedAt > SPECTATE_AFTER_MS) {
      if (!spectating || !remoteView?.pose(spectating) || (roomState?.players[spectating]?.finishedMs ?? 0) >= 0) {
        const next = spectateTarget(roomState);
        if (next !== spectating) { spectating = next; snapCamera = true; }
      }
      const p = spectating ? remoteView?.pose(spectating) : null;
      if (p) { fx = p.x; fy = p.y; fz = p.z; fh = p.heading; fSpeed = p.speedKmh; boost = 0; }
    }
    const speedT = Math.min(1, fSpeed / MAX_SPEED_KMH);
    const camDt = spectating ? frameDt : simDt;
    if (snapCamera) camHeading = fh;
    let camDh = fh - camHeading;
    camDh = Math.atan2(Math.sin(camDh), Math.cos(camDh));
    camHeading += camDh * Math.min(1, camDt * 5);
    const back = 7.5 + speedT * 1.5, up = 3.2 + speedT * 0.4;
    // circuits damp jump height for the camera; on route terrain the camera follows the ground smoothly
    if (route) camY = snapCamera ? fy : camY + (fy - camY) * Math.min(1, camDt * 5);
    else camY = fy * 0.5;
    tmp.set(fx - Math.sin(camHeading) * back, camY + up, fz - Math.cos(camHeading) * back);
    if (snapCamera || frameDt > 0.09 || camPos.lengthSq() === 0) camPos.copy(tmp); else camPos.lerp(tmp, Math.min(1, camDt * 8));
    snapCamera = false;
    if (route) camPos.y = Math.max(camPos.y, route.terrain.groundAt(camPos.x, camPos.z) + 1.2); // never inside a hill
    camera.position.copy(camPos);
    camLook.set(fx + Math.sin(camHeading) * 8, camY + 1.2, fz + Math.cos(camHeading) * 8);
    camera.lookAt(camLook);
    const targetFov = 62 + speedT * 16 + boost * 10;
    fov += (targetFov - fov) * Math.min(1, simDt * 6);
    camera.fov = fov;
    if (debugView) {
      camera.position.set(...debugView.pos);
      camera.lookAt(...debugView.look);
      camera.fov = debugView.fov ?? 60;
    }
    if (!debugView && shake > 0.002) {
      const m = shake * shake * 0.45;
      camera.position.x += (Math.random() - 0.5) * m * 2;
      camera.position.y += (Math.random() - 0.5) * m * 2;
      camera.position.z += (Math.random() - 0.5) * m;
      camera.rotateZ((Math.random() - 0.5) * m * 0.06);
    }
    if (!paused) shake *= Math.exp(-frameDt * 7);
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
      // skid marks behind the rear wheels while drifting on the road surface
      const marking = car.drifting && car.grounded && (route ? surface === 'road' || surface === 'fast' : car.y < 0.15 && Math.abs(lateral) < ROAD_HALF + 1.5);
      carMesh.rearWheelLocal.forEach((l, i) => { tmp.copy(l).applyMatrix4(carMesh.group.matrixWorld); skids.add(i, tmp, marking); });
      sparks.update(frameDt);
      lines.update(frameDt, Math.max(boost, THREE.MathUtils.smoothstep(speedT, 0.65, 1) * 0.45));
    }
    focus.set(fx, fy, fz);
    world.update(now / 1000, focus, camera);
    remoteView?.updateTags(camera);

    // ghost replay (hidden before the clock starts, after finishing, or when toggled off)
    const gf = ghost && ghostOn && !finished && timeMs > 0 ? sampleGhost(ghost, elapsedMs) : null;
    ghostVisible = gf !== null;
    ghostCar.update(gf);

    if (online) rank = onlineRanking(roomState);
    hud.update({
      speedKmh: car.speedKmh, driftTier: car.driftTier, driftTime: car.driftTime, boostLeft: car.boostLeft,
      timeMs: elapsedMs, ghostDeltaMs: ghost && ghostOn ? deltaMs : null, lap: Math.min(lapsDone + 1, LAPS), laps: LAPS,
      position: rank.position, players: rank.players, bestMs,
      distanceToNextM: finished || route ? null : track.forwardDist(lastS, checkpointS[nextCp % N_CP]), seed: online ? online.conn.code : route ? String(route.def.seed) : track.name,
    });

    hud.setAbility(abil.hud(car));
    if (route && routeHud) {
      const G = route.def.gates.length;
      const gi = routeGateIndex();
      const g = route.def.gates[gi];
      const rel = Math.atan2(g.x - fx, g.z - fz) - camHeading;
      const others: { x: number; z: number; color: string }[] = [];
      if (online && roomState) for (const p of Object.values(roomState.players)) if (p.id !== online.selfId && !p.spectator) others.push({ x: p.x, z: p.z, color: p.color });
      routeHud.update({
        arrowAngle: finished ? null : Math.atan2(Math.sin(rel), Math.cos(rel)),
        metres: finished ? null : distToGate(g, car.x, car.z),
        label: finished ? '' : gi === G - 1 ? 'Finish' : `Gate ${gi}/${G - 2}`,
        car: { x, z, heading }, next: finished ? G : gi, others,
      });
      routeWorld?.setActiveGate(finished ? -1 : gi);
    }

    // audio: engine loops while racing, quiet when paused / finished
    if (!paused && !finished) {
      audioQuiet = false;
      audio.setEngine(car.speedKmh, car.boostLeft > 0, { throttle: Math.abs(inp.throttle), grounded: car.grounded, surface: (route ? surface !== 'road' : Math.abs(lateral) > ROAD_HALF) ? 'grass' : 'road' });
      audio.drift(car.driftTier, car.drifting && car.grounded);
    } else if (!audioQuiet) { audioQuiet = true; audio.silence(); }

    if (mode) {
      const mf: ModeFrame = {
        car, input: inp, timeMs: elapsedMs, paused, finished, lap: Math.min(lapsDone + 1, LAPS), laps: LAPS, nextCheckpoint: nextCp % N_CP,
        checkpoints: N_CP, offPath: route ? surface !== 'road' : Math.abs(lateral) > ROAD_HALF, distanceToNextM: finished ? null : route ? distToGate(route.def.gates[routeGateIndex()], car.x, car.z) : track.forwardDist(lastS, checkpointS[nextCp % N_CP]),
      };
      mode.update(mf);
    }

    renderer.info.reset();
    post.render();
    perf.tick(frameDt);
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
      audio.silence();
    },
    resume() {
      if (disposed || !paused) return;
      paused = false;
      raceGo = true;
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
      renderer.setPixelRatio(pixelRatioFor(q));
      renderer.shadowMap.enabled = q === 'high';
      world.sun.castShadow = q === 'high';
      world.setShadowMapSize(q === 'low' ? 1024 : 2048);
      scene.traverse((o) => { const m = (o as THREE.Mesh).material; if (m) (Array.isArray(m) ? m : [m]).forEach((x) => { x.needsUpdate = true; }); });
      resize();
    },
    setGhostEnabled(on) { if (!disposed) setGhostEnabled(on); },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(raf);
      unsubs.splice(0).forEach((f) => f()); // online: the room is left by the UI, not here
      remoteView?.dispose();
      removeEventListener('keydown', onKey);
      removeEventListener('resize', resize);
      ro?.disconnect();
      input.dispose();
      perf.dispose();
      audio.silence();
      audio.stopMusic();
      mode?.dispose();
      hud.destroy();
      routeHud?.destroy();
      ghostCar.dispose();
      abil.dispose();
      world.dispose();
      scene.remove(carMesh.group, sparks.points, skids.mesh);
      camera.remove(lines.mesh);
      disposeObject(carMesh.group);
      disposeObject(sparks.points);
      disposeObject(lines.mesh);
      disposeObject(skids.mesh);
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
    setInputOverride(fn) { inputOverride = fn; },
    respawn: () => (!paused ? respawn() : false),
    get race() {
      return {
        trackId, lengthM: LAP_LEN, lap: Math.min(lapsDone + 1, LAPS), laps: LAPS, nextCp, nCheckpoints: N_CP, finished, paused, lapTimes, bestMs, timeMs, s: lastS, lateral,
        ghost: { available: ghost !== null, on: ghostOn, totalMs: ghost?.totalMs ?? null, deltaMs, visible: ghostVisible },
        online: online ? {
          code: online.conn.code, position: rank.position, players: rank.players, remotes: remoteView?.ids ?? [], spectating, respawns,
        } : null,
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

  mode?.attach({ trackId, kind: route ? 'route' : 'circuit', overlayRoot: root, restart, exit: () => opts.onExit?.() });
  raf = requestAnimationFrame(frame);
  return session;
}

/** Resolve when the room state satisfies `pred` (checked immediately and on every patch). */
function waitForState(conn: RaceConnection, pred: (s: RaceView) => boolean): Promise<RaceView> {
  return new Promise((resolve) => {
    let done = false;
    let off: () => void = () => {};
    off = conn.onState((s) => {
      if (done || !pred(s)) return;
      done = true;
      queueMicrotask(() => off());
      resolve(s);
    });
  });
}

if (typeof window !== 'undefined') {
  window.__debugOnline = async (mode, code, o = {}) => {
    const root = document.getElementById('app') ?? document.body;
    const net = connect(o.url);
    const name = o.name ?? (mode === 'create' ? 'Host' : 'Guest');
    if (mode === 'join' && !code) throw new Error('join needs a room code');
    const conn = mode === 'create' ? await net.createRoom(name) : await net.joinByCode(code!, name);
    await waitForState(conn, () => true);
    const dbg: DebugOnline = { conn, code: conn.code, selfId: conn.sessionId, session: null, results: null, laps: [], error: null };
    window.__online = dbg;
    conn.onResults((r) => { dbg.results = r; });
    conn.onLap((m) => { dbg.laps.push({ id: m.id, lap: m.lap, lapMs: m.lapMs }); });
    if (mode === 'create' && o.trackId) {
      conn.hostSetTrack(o.trackId, o.laps ?? 1);
      await waitForState(conn, (s) => s.trackId === o.trackId && (o.laps === undefined || s.laps === o.laps));
    }
    void (async () => {
      try {
        const st = await waitForState(conn, (s) => (s.phase === 'countdown' || s.phase === 'racing') && s.raceStartedAt > 0);
        const menu = document.querySelector<HTMLElement>('.menu');
        if (menu) menu.style.display = 'none';
        current?.session.dispose();
        root.replaceChildren();
        const session = await startGame(root, { trackId: st.trackId, online: { conn, selfId: conn.sessionId } });
        dbg.session = session;
        const go = () => {
          if (session !== dbg.session) return;
          if (conn.raceTimeMs() >= 0) session.resume(); else setTimeout(go, Math.min(50, Math.max(1, -conn.raceTimeMs())));
        };
        go();
      } catch (e) { dbg.error = String(e); }
    })();
    conn.setReady(true);
    return { code: conn.code, selfId: conn.sessionId };
  };
}
