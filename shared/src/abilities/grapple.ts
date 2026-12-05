import type { CarState } from '../types';
import type { Ability, GrappleTarget } from './types';
import { cooldownHud, grantBoost } from './util';

/** Grapple / Magnet balance. */
export const GRAPPLE = {
  /** Targets between these distances (m) ... */
  minRange: 10, range: 55,
  /** ... and within this half-angle (rad) of the car's heading can be hooked (aim assist picks the best). */
  cone: (50 * Math.PI) / 180,
  /** Rivals are slightly preferred over static anchors (score multiplier < 1 = better). */
  rivalBias: 0.85,
  /** Pull acceleration toward the target (m/s^2). */
  pull: 24,
  /** Top-speed bonus while hooked (+18% => ~224 km/h). */
  hookBonus: 0.18,
  /** Max time hooked (s). */
  maxTime: 1.4,
  /** The rope reels in at this rate (m/s); the swing keeps the car on the rope circle. */
  reel: 6,
  /** Released automatically closer than this (m) or once the target is behind the car. */
  releaseDist: 7,
  /** Slingshot boost on a clean release (passed / reached the target, or rope timed out). */
  slingBoost: 0.25, slingTime: 0.7,
  /** Cooldown after a release (s); pressing with nothing in range costs a short retry delay instead. */
  cooldown: 5.5, whiffDelay: 0.4,
} as const;

/** Aim assist: best target in range and in front of the car, or null. Pure + deterministic (stable on ties). */
export function pickGrappleTarget(car: Pick<CarState, 'x' | 'z' | 'heading'>, targets: readonly GrappleTarget[]): GrappleTarget | null {
  const sinH = Math.sin(car.heading), cosH = Math.cos(car.heading);
  let best: GrappleTarget | null = null, bestScore = Infinity;
  for (const t of targets) {
    const dx = t.x - car.x, dz = t.z - car.z;
    const d = Math.hypot(dx, dz);
    if (d < GRAPPLE.minRange || d > GRAPPLE.range) continue;
    const ang = Math.acos(Math.max(-1, Math.min(1, (dx * sinH + dz * cosH) / d)));
    if (ang > GRAPPLE.cone) continue;
    const score = (d / GRAPPLE.range + (ang / GRAPPLE.cone) * 0.6) * (t.rival ? GRAPPLE.rivalBias : 1);
    if (score < bestScore) { bestScore = score; best = t; }
  }
  return best;
}

function release(c: CarState, sling: boolean): void {
  const ab = c.ab;
  ab.t = 0; ab.tid = ''; ab.rope = 0;
  ab.cd = GRAPPLE.cooldown;
  if (sling) grantBoost(c, GRAPPLE.slingBoost, GRAPPLE.slingTime);
}

/**
 * Grapple / Magnet: press E to fire a magnetic line at the best anchor post or rival ahead. While hooked the car is
 * pulled toward the target and may go a bit over top speed; the rope swings it around corner posts. Passing the
 * target (or the rope timing out) releases it with a slingshot boost.
 */
export const grapple: Ability = {
  info: {
    id: 'grapple', name: 'Grapple', color: '#3DA5FF',
    blurb: 'Hook a corner post or a rival ahead and get yanked forward.',
    how: 'Press E when the reticle locks on. Swing round posts, sling off the end.',
    cooldown: GRAPPLE.cooldown, activeTime: GRAPPLE.maxTime, minInterval: GRAPPLE.cooldown,
  },
  step(c, input, dt, _ev, env) {
    const ab = c.ab;
    if (input.ability && ab.t <= 0 && ab.cd <= 0) {
      const tgt = env ? pickGrappleTarget(c, env.targets()) : null;
      if (tgt) {
        ab.t = GRAPPLE.maxTime; ab.tid = tgt.id; ab.tx = tgt.x; ab.tz = tgt.z;
        ab.rope = Math.hypot(tgt.x - c.x, tgt.z - c.z);
        ab.uses++;
      } else {
        ab.cd = GRAPPLE.whiffDelay;
      }
    }
    if (ab.t <= 0) return;
    const p = env?.targetPos(ab.tid) ?? null;
    if (!p) { release(c, false); return; }
    ab.tx = p.x; ab.tz = p.z;
    ab.t = Math.max(0, ab.t - dt);
    const dx = p.x - c.x, dz = p.z - c.z;
    const d = Math.hypot(dx, dz);
    const ahead = d > 1e-6 ? (dx * Math.sin(c.heading) + dz * Math.cos(c.heading)) / d : -1;
    if (d < GRAPPLE.releaseDist || ahead < -0.3 || ab.t <= 0) { release(c, true); return; }
    c.vx += (dx / d) * GRAPPLE.pull * dt;
    c.vz += (dz / d) * GRAPPLE.pull * dt;
    ab.bonus = Math.max(ab.bonus, GRAPPLE.hookBonus);
    ab.rope = Math.max(GRAPPLE.releaseDist, Math.min(ab.rope, d) - GRAPPLE.reel * dt);
  },
  post(c) {
    const ab = c.ab;
    if (ab.t <= 0 || !ab.tid || !c.grounded) return;
    const dx = c.x - ab.tx, dz = c.z - ab.tz;
    const d = Math.hypot(dx, dz);
    if (d <= ab.rope || d < 1e-6) return;
    // swing: back onto the rope circle, outward velocity turned tangential (speed preserved)
    const nx = dx / d, nz = dz / d;
    c.x = ab.tx + nx * ab.rope; c.z = ab.tz + nz * ab.rope;
    const out = c.vx * nx + c.vz * nz;
    if (out > 0) {
      const sp = Math.hypot(c.vx, c.vz);
      let tx = c.vx - out * nx, tz = c.vz - out * nz;
      const tl = Math.hypot(tx, tz);
      if (tl > 1e-6) { tx *= sp / tl; tz *= sp / tl; c.vx = tx; c.vz = tz; }
    }
  },
  hud(c) {
    const h = cooldownHud(c.ab.t, c.ab.cd, GRAPPLE.maxTime, GRAPPLE.cooldown);
    return c.ab.t > 0 ? { ...h, label: 'Hooked!' } : h;
  },
};

/**
 * Static grapple anchors along a track: a post on the inside of every bend (where a swing helps) and a "sky hook"
 * over the road on straights, roughly every `spacing` metres. Deterministic for a given track sampler.
 */
export function anchorsAlong(at: (s: number) => { x: number; z: number; h: number }, lengthM: number, wallHalf: number, spacing = 38): GrappleTarget[] {
  const out: GrappleTarget[] = [];
  if (!(lengthM > 0)) return out;
  const n = Math.max(1, Math.floor(lengthM / spacing));
  for (let i = 0; i < n; i++) {
    const s = ((i + 0.5) * lengthM) / n;
    const p = at(s);
    const a = at(Math.min(lengthM, s + 18)), b = at(Math.max(0, s - 18));
    const turn = Math.atan2(Math.sin(a.h - b.h), Math.cos(a.h - b.h));
    // Direction of travel is (sin h, cos h); as h grows it rotates toward d/dh = (cos h, -sin h), which is
    // therefore the inside of a bend with turn > 0. Straights get a post over the road (offset 0).
    let off = 0;
    if (Math.abs(turn) > 0.12) off = Math.sign(turn) * (wallHalf + 1.5);
    out.push({ id: `a:${i}`, x: p.x + Math.cos(p.h) * off, z: p.z - Math.sin(p.h) * off });
  }
  return out;
}
