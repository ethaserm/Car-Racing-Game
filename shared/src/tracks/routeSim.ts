import { MAX_SPEED_KMH } from '../constants';
import { GRAVITY, applyWallHit, stepCar } from '../sim';
import type { StepOpts } from '../sim';
import type { CarState, Input } from '../types';
import { SURFACES } from './routeTypes';
import type { RouteGate, Surface } from './routeTypes';
import type { RouteTerrain } from './terrain';

/** stepCar integrates airborne motion in a frame lifted this far up so it never "lands" on its own y = 0 plane. */
const LIFT = 10_000;
/** Steeper than this (rise / run) while grounded = a cliff face: the car is stopped like by a wall. */
export const MAX_DRIVE_GRADE = 1.0;
/** Fraction of gravity felt along slopes (uphill slows, downhill speeds up). */
const SLOPE_K = 0.6;
/** How fast speed above a surface's cap bleeds off (1/s), same as the circuit grass cap. */
const CAP_BLEED = 2.5;

export interface RouteStepResult {
  car: CarState;
  /** Surface under the car after the step (meaningless while airborne). */
  surface: Surface;
  /** 0..1 strength of a cliff-face / border impact this step (0 = none). */
  wall: number;
  /** Fell into a chasm or water: the caller respawns at the last gate. */
  fell: boolean;
  /** Downward speed (m/s) at touchdown this step, 0 if the car did not land. */
  landed: number;
}

/**
 * One fixed step of the shared car sim on route terrain: terrain following, ramp launches, cliff drops, cliff
 * faces acting as walls, slope gravity and per-surface grip / acceleration / top-speed caps. Deterministic.
 * While grounded, `car.vy` carries the vertical speed of the ground under the car (used for ramp launches).
 * `extra` is passed through to stepCar (e.g. the twist ability world); grip/accel multiply the surface's.
 */
export function stepRouteCar(t: RouteTerrain, car: CarState, input: Input, dt: number, extra?: StepOpts): RouteStepResult {
  const surf0 = car.grounded ? t.surfaceAt(car.x, car.z) : 'grass';
  const sp = SURFACES[surf0];
  const terrVy = car.grounded ? car.vy : 0;
  const wasGrounded = car.grounded;
  let c = stepCar({ ...car, y: car.y + LIFT, vy: car.grounded ? 0 : car.vy }, input, dt, { ...extra, grip: sp.grip * (extra?.grip ?? 1), accel: sp.accel * (extra?.accel ?? 1) });
  c.y -= LIFT;
  let wall = 0, landed = 0;
  const moved = Math.hypot(c.x - car.x, c.z - car.z);

  /** Undo the horizontal move and remove the velocity component pointing into the obstacle. */
  const block = () => {
    if (moved < 1e-9) return;
    const dx = (c.x - car.x) / moved, dz = (c.z - car.z) / moved;
    const into = c.vx * dx + c.vz * dz;
    if (into > 0) {
      const strength = Math.min(1, (into * 3.6) / 100);
      wall = Math.max(wall, strength);
      c = applyWallHit(c, strength);
      const into2 = c.vx * dx + c.vz * dz;
      if (into2 > 0) { c.vx -= dx * into2; c.vz -= dz * into2; }
    }
    c.x = car.x; c.z = car.z;
  };

  // hard world border (the mountains outside the bounds are also too steep to climb)
  const b = t.def.bounds;
  if (c.x < b.minX || c.x > b.maxX || c.z < b.minZ || c.z > b.maxZ) block();

  let g1 = t.groundAt(c.x, c.z);
  if (wasGrounded && c.grounded) {
    const rise = g1 - car.y;
    const run = Math.hypot(c.x - car.x, c.z - car.z);
    if (run > 1e-9 && rise > 0.03 && rise / run > MAX_DRIVE_GRADE) {
      block();
      c.y = car.y; c.vy = 0;
    } else {
      const ballistic = car.y + terrVy * dt - 0.5 * GRAVITY * dt * dt;
      if (g1 < ballistic - 0.04) {
        // ground falls away faster than gravity: ramp lip, crest or cliff edge => airborne
        c.grounded = false;
        c.y = ballistic;
        c.vy = terrVy - GRAVITY * dt;
      } else {
        c.y = g1;
        c.vy = Math.max(-60, Math.min(60, (g1 - car.y) / dt));
        if (run > 1e-9) {
          const grade = rise / run;
          const sp2 = Math.hypot(c.vx, c.vz);
          if (sp2 > 0.5) {
            const dv = (-GRAVITY * SLOPE_K * grade) / Math.sqrt(1 + grade * grade) * dt;
            const k = Math.max(0, sp2 + dv) / sp2;
            c.vx *= k; c.vz *= k;
          }
        }
      }
    }
  } else if (wasGrounded && !c.grounded) {
    // jumped: a ramp's upward speed adds to the jump
    const add = Math.max(0, terrVy);
    c.vy += add;
    c.y += add * dt;
  } else if (c.y <= g1) {
    if (g1 - car.y > 1.2) {
      // flew into a cliff face: bounce off it and keep falling
      block();
      g1 = t.groundAt(c.x, c.z);
    }
    if (c.y <= g1) {
      landed = Math.max(0, -c.vy);
      c.y = g1; c.vy = 0; c.grounded = true;
    }
  }

  const fell = c.y < t.killY || (c.y < t.def.waterY + 0.3 && t.isWater(c.x, c.z));
  const surface = t.surfaceAt(c.x, c.z);
  if (c.grounded) {
    const cap = (SURFACES[surface].speedCap * MAX_SPEED_KMH * (1 + (c.boostLeft > 0 ? c.boostStrength : 0))) / 3.6;
    const v = Math.hypot(c.vx, c.vz);
    if (v > cap) {
      const k = Math.max(cap / v, 1 - CAP_BLEED * dt);
      c.vx *= k; c.vz *= k;
    }
  }
  c.speedKmh = Math.hypot(c.vx, c.vz) * 3.6;
  return { car: c, surface, wall, fell, landed };
}

/** Did the move a -> b cross gate g in its driving direction (within its width)? Height is ignored. */
export function crossedGate(g: RouteGate, ax: number, az: number, bx: number, bz: number): boolean {
  const s = Math.sin(g.heading), c = Math.cos(g.heading);
  const fa = (ax - g.x) * s + (az - g.z) * c, fb = (bx - g.x) * s + (bz - g.z) * c;
  if (!(fa < 0 && fb >= 0)) return false;
  const k = fa / (fa - fb);
  const px = ax + (bx - ax) * k, pz = az + (bz - az) * k;
  return Math.abs((px - g.x) * c - (pz - g.z) * s) <= g.halfWidth;
}

/** Distance (m) from a point to the gate line segment. */
export function distToGate(g: RouteGate, x: number, z: number): number {
  const c = Math.cos(g.heading), s = Math.sin(g.heading);
  const v = Math.max(-g.halfWidth, Math.min(g.halfWidth, (x - g.x) * c - (z - g.z) * s));
  return Math.hypot(x - (g.x + c * v), z - (g.z - s * v));
}

/**
 * Online checkpoint index of route gate `i` (1..gates-1). Routes reuse the circuit room protocol with one lap:
 * intermediate gates keep their index, the finish gate is index 0 ("crossed the line"), start gate is implicit.
 */
export function routeGateToCheckpoint(i: number, gateCount: number): number {
  return i >= gateCount - 1 ? 0 : i;
}

/** Inverse of routeGateToCheckpoint. */
export function checkpointToRouteGate(cp: number, gateCount: number): number {
  return cp === 0 ? gateCount - 1 : cp;
}

/** Single-player / bot progress through a route. */
export interface RouteProgress {
  /** Next gate to cross (1..gates-1); gates.length once finished. */
  next: number;
  finished: boolean;
  /** Race time (ms) at each crossed gate. */
  splits: number[];
}

export function createRouteProgress(): RouteProgress { return { next: 1, finished: false, splits: [] }; }

/** Update progress for a move a -> b; returns the gate index crossed this step, or -1. */
export function advanceRoute(gates: readonly RouteGate[], p: RouteProgress, ax: number, az: number, bx: number, bz: number, timeMs: number): number {
  if (p.finished) return -1;
  const g = gates[p.next];
  if (!g || !crossedGate(g, ax, az, bx, bz)) return -1;
  const i = p.next;
  p.splits.push(timeMs);
  p.next++;
  if (p.next >= gates.length) p.finished = true;
  return i;
}
