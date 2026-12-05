// Medal calibration: drives the shared sim around every track with two scripted bots and prints their race times.
// Not imported by the game. Run from the repo root:  npx tsx client/src/game/modes/calibrate-medals.ts
//
// - "clean" bot: pure-pursuit on the centreline, full throttle, brakes for tight corners, never drifts or jumps.
// - "drift" bot: same line, but holds drift through sustained corners and releases for the boost.
// The same wall / grass / checkpoint rules as client/src/game/game.ts constrain() are applied.
import { applyWallHit, createCar, stepCar, DT, MAX_SPEED_KMH, TRACKS, getTrackGeometry } from '@racer/shared';
import type { CarState, Input, TrackGeometry } from '@racer/shared';

const GRASS_CAP_KMH = MAX_SPEED_KMH * 0.6;
const wrapA = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Heading change of the centreline over the next `d` metres from s. */
function turnAhead(g: TrackGeometry, s: number, d: number): number {
  return wrapA(g.at(s + d).h - g.at(s).h);
}

export function botRace(trackId: string, drift: boolean, laps?: number, enter = 0.45, hold = 0.25, win = 35): { totalMs: number; lapMs: number[] } {
  const g = getTrackGeometry(trackId);
  const def = g.def;
  const L = g.lengthM, N = g.checkpointS.length, LAPS = laps ?? def.laps;
  const st = g.at(0);
  let car: CarState = createCar(st.x, st.z, st.h);
  let lastS = 0, nextCp = 1, lapsDone = 0, t = 0, lapStart = 0;
  const lapMs: number[] = [];
  const wrapHalf = (d: number) => ((d + L * 1.5) % L) - L / 2;
  while (lapsDone < LAPS && t < 600_000) {
    const pr = g.project(car.x, car.z);
    const v = car.speedKmh / 3.6;
    const look = 6 + v * 0.35;
    const tp = g.at(pr.s + look);
    const desired = Math.atan2(tp.x - car.x, tp.z - car.z);
    const err = wrapA(desired - car.heading);
    // corner speed: radius from the heading change over the braking window ahead
    let limit = Infinity;
    for (let d = 10; d <= 70; d += 10) {
      const dh = Math.abs(turnAhead(g, pr.s + d - 10, 20));
      if (dh > 1e-3) limit = Math.min(limit, 2.2 * 0.95 * (20 / dh) + d * 0.35);
    }
    const inp: Input = { throttle: v > limit ? -1 : 1, steer: Math.max(-1, Math.min(1, err * 2.5)), drift: false, jump: false };
    if (drift) {
      const bend = Math.abs(turnAhead(g, pr.s, win));
      inp.drift = car.drifting ? bend > hold && Math.abs(pr.lateral) < def.roadHalf : bend > enter && car.speedKmh > 90;
      if (inp.drift) inp.throttle = 1;
    }
    car = stepCar(car, inp, DT);
    // walls + grass (as game.ts constrain())
    const p2 = g.project(car.x, car.z);
    const side = Math.sign(p2.lateral) || 1;
    const excess = Math.abs(p2.lateral) - def.wallHalf;
    if (excess > 0) {
      let c = { ...car, x: car.x - p2.nx * side * excess, z: car.z - p2.nz * side * excess };
      const into = (c.vx * p2.nx + c.vz * p2.nz) * side;
      if (into > 0) {
        c = applyWallHit(c, Math.min(1, (into * 3.6) / 100));
        const into2 = (c.vx * p2.nx + c.vz * p2.nz) * side;
        if (into2 > 0) { c.vx -= p2.nx * side * into2; c.vz -= p2.nz * side * into2; }
        c.speedKmh = Math.hypot(c.vx, c.vz) * 3.6;
      }
      car = c;
    }
    if (Math.abs(p2.lateral) > def.roadHalf && car.speedKmh > GRASS_CAP_KMH) {
      const k = Math.max(GRASS_CAP_KMH / car.speedKmh, 1 - 2.5 * DT);
      car = { ...car, vx: car.vx * k, vz: car.vz * k, speedKmh: car.speedKmh * k };
    }
    t += DT * 1000;
    const prevS = lastS;
    lastS = p2.s;
    const target = g.checkpointS[nextCp % N];
    const dp = wrapHalf(prevS - target), dc = wrapHalf(lastS - target);
    if (dp < 0 && dc >= 0 && dc - dp < L / 4) {
      if (nextCp === 0) { lapMs.push(t - lapStart); lapStart = t; lapsDone++; nextCp = 1; }
      else nextCp = (nextCp + 1) % N;
    }
  }
  return { totalMs: t, lapMs };
}

/** Medal rule (see medals.ts): gold = 99% of the best bot, silver = clean bot +8%, bronze = clean bot +25%, all rounded to 0.5 s. */
export function suggestMedals(trackId: string): { clean: number; best: number; gold: number; silver: number; bronze: number; params: string } {
  const clean = botRace(trackId, false).totalMs;
  let best = clean, params = 'clean';
  for (const enter of [0.3, 0.45, 0.6, 0.8, 1.0, 1.3]) for (const hold of [0.1, 0.2, 0.3, 0.5]) for (const win of [20, 35, 50, 70]) {
    const r = botRace(trackId, true, undefined, enter, hold, win).totalMs;
    if (r < best) { best = r; params = `drift enter=${enter} hold=${hold} win=${win}`; }
  }
  const half = (ms: number, f: (x: number) => number) => f(ms / 500) * 500;
  return { clean, best, params, gold: half(best * 0.99, Math.floor), silver: half(clean * 1.08, Math.round), bronze: half(clean * 1.25, Math.round) };
}

const isMain = typeof process !== 'undefined' && /calibrate-medals/.test(String(process.argv?.[1] ?? ''));
if (isMain) {
  const f = (ms: number) => (ms / 1000).toFixed(2);
  for (const tr of TRACKS) {
    const m = suggestMedals(tr.id);
    console.log(`${tr.id.padEnd(14)} laps=${tr.laps} clean=${f(m.clean)}s best=${f(m.best)}s (${m.params}) => gold ${m.gold} silver ${m.silver} bronze ${m.bronze}`);
  }
}
declare const process: { argv?: string[] } | undefined;
