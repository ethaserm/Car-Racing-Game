import { DT } from '../constants';
import { createCar } from '../sim';
import type { CarState, Input } from '../types';
import { advanceRoute, createRouteProgress, stepRouteCar } from './routeSim';
import type { RouteTerrain } from './terrain';

const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

/** Steering helper shared by the bots: full throttle toward (tx, tz), braking for sharp turns. */
function seek(car: CarState, tx: number, tz: number): Input {
  const want = Math.atan2(tx - car.x, tz - car.z);
  const err = angDiff(want, car.heading);
  const steer = Math.max(-1, Math.min(1, err * 2.5));
  const throttle = Math.abs(err) > 0.7 && car.speedKmh > 70 ? -0.3 : 1;
  return { throttle, steer, drift: false, jump: false };
}

/** Bot that follows the road ribbon (the easy, slow line). Keeps a cursor so it never skips ahead. */
export function roadFollower(t: RouteTerrain, lookaheadM = 16): (car: CarState) => Input {
  let cursor = 0;
  const R = t.road;
  return (car) => {
    let best = cursor, bd = Infinity;
    for (let k = cursor; k < Math.min(R.length, cursor + 40); k++) {
      const d = (R[k].x - car.x) ** 2 + (R[k].z - car.z) ** 2;
      if (d < bd) { bd = d; best = k; }
    }
    cursor = best;
    const p = R[Math.min(R.length - 1, best + Math.round(lookaheadM / 2))];
    return seek(car, p.x, p.z);
  };
}

/** Bot that drives the straight line from gate to gate (over hills, off mesas, over ramps). */
export function gateChaser(t: RouteTerrain, nextGate: () => number): (car: CarState) => Input {
  return (car) => {
    const g = t.def.gates[Math.min(t.def.gates.length - 1, nextGate())];
    return seek(car, g.x, g.z);
  };
}

export interface BotRunResult { finished: boolean; timeMs: number; falls: number; gatesPassed: number; maxSpeedKmh: number; airborneS: number }

/**
 * Simulate a full route run headlessly with the shared physics (falls respawn at the last gate after `respawnS`).
 * `mk` builds the bot from a getter of the next gate index.
 */
export function runRouteBot(t: RouteTerrain, mk: (nextGate: () => number) => (car: CarState) => Input, maxS = 240, respawnS = 1): BotRunResult {
  const s0 = t.spawnAt(0);
  const back = 6;
  let car: CarState = { ...createCar(s0.x - Math.sin(s0.heading) * back, s0.z - Math.cos(s0.heading) * back, s0.heading), y: 0 };
  car.y = t.groundAt(car.x, car.z);
  const prog = createRouteProgress();
  const bot = mk(() => prog.next);
  let time = 0, falls = 0, maxV = 0, air = 0;
  const steps = Math.round(maxS / DT);
  for (let i = 0; i < steps && !prog.finished; i++) {
    const before = car;
    const r = stepRouteCar(t, car, bot(car), DT);
    car = r.car;
    time += DT * 1000;
    maxV = Math.max(maxV, car.speedKmh);
    if (!car.grounded) air += DT;
    advanceRoute(t.def.gates, prog, before.x, before.z, car.x, car.z, time);
    if (r.fell) {
      falls++;
      time += respawnS * 1000;
      const sp = t.spawnAt(prog.next - 1);
      car = { ...createCar(sp.x, sp.z, sp.heading), y: sp.y };
    }
  }
  return { finished: prog.finished, timeMs: time, falls, gatesPassed: prog.next - 1, maxSpeedKmh: maxV, airborneS: air };
}
