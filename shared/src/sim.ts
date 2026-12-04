import { DRIFT_MIN_SPEED_KMH, DRIFT_TIERS, JUMP_COOLDOWN, MAX_SPEED_KMH } from './constants';
import type { CarState, Input, StepFn } from './types';

// Tunables (arcade handling, SI units internally).
const KMH = 1 / 3.6;
const MAX_SPEED = MAX_SPEED_KMH * KMH;          // m/s
const ACCEL = MAX_SPEED / 5.9;                  // reaches top speed in ~6 s
const BRAKE = 30;                               // m/s^2 when throttle opposes motion
const COAST = 4;                                // m/s^2 drag with no throttle
const REVERSE_MAX = 15;                         // m/s
const GRIP = 14;                                // 1/s lateral velocity decay (high grip)
const DRIFT_GRIP = 3;                         // low grip while drifting => larger slip angle
const STEER_RATE = 2.2;                         // rad/s at full steer and full steer speed
const STEER_FULL_SPEED = 25;                    // m/s where steering reaches full authority
const DRIFT_STEER_MULT = 1.3;
const AIR_STEER_MULT = 0.3;
const JUMP_HEIGHT = 3;
const AIR_TIME = 1;
const GRAVITY = (8 * JUMP_HEIGHT) / (AIR_TIME * AIR_TIME);   
const JUMP_VY = (GRAVITY * AIR_TIME) / 2;
const EPS = 1e-9;

export function createCar(x = 0, z = 0, heading = 0): CarState {
  return {
    x, y: 0, z, heading,
    vx: 0, vz: 0, vy: 0,
    speedKmh: 0,
    grounded: true,
    drifting: false, driftTime: 0, driftTier: 0,
    boostLeft: 0, boostStrength: 0,
    jumpCooldown: 0,
  };
}

function tierFor(time: number): 0 | 1 | 2 | 3 {
  let t: 0 | 1 | 2 | 3 = 0;
  for (let i = 0; i < DRIFT_TIERS.length; i++) {
    if (time + EPS >= DRIFT_TIERS[i].time) t = (i + 1) as 1 | 2 | 3;
  }
  return t;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export const stepCar: StepFn = (car, input: Input, dt) => {
  const c: CarState = { ...car };
  const steer = clamp(input.steer, -1, 1);
  const throttle = clamp(input.throttle, -1, 1);

  // --- timers ---
  c.jumpCooldown = Math.max(0, c.jumpCooldown - dt);
  if (c.boostLeft > 0) {
    c.boostLeft = Math.max(0, c.boostLeft - dt);
    if (c.boostLeft === 0) c.boostStrength = 0;
  }

  // --- jump ---
  if (input.jump && c.grounded && c.jumpCooldown <= 0) {
    c.vy = JUMP_VY;
    c.grounded = false;
    c.jumpCooldown = JUMP_COOLDOWN;
  }

  // --- drift state machine ---
  const speedBefore = Math.hypot(c.vx, c.vz) / KMH;
  if (c.drifting) {
    if (!input.drift) {
      // release: award boost only if a tier was reached
      if (c.driftTier >= 1) {
        const tier = DRIFT_TIERS[c.driftTier - 1];
        c.boostLeft = tier.duration;
        c.boostStrength = tier.boost;
      }
      c.drifting = false; c.driftTime = 0; c.driftTier = 0;
    } else if (speedBefore < DRIFT_MIN_SPEED_KMH) {
      c.drifting = false; c.driftTime = 0; c.driftTier = 0; // too slow: charge lost
    }
  } else if (input.drift && Math.abs(steer) > 0.2 && speedBefore >= DRIFT_MIN_SPEED_KMH && c.grounded) {
    c.drifting = true; c.driftTime = 0; c.driftTier = 0;
  }
  if (c.drifting && c.grounded) {
    c.driftTime += dt;
    c.driftTier = tierFor(c.driftTime);
  }

  // --- planar dynamics ---
  const sinH = Math.sin(c.heading), cosH = Math.cos(c.heading);
  let fwd = c.vx * sinH + c.vz * cosH;
  let lat = c.vx * cosH - c.vz * sinH;

  const boosted = c.boostLeft > 0;
  const mult = 1 + (boosted ? c.boostStrength : 0);
  const maxSpeed = MAX_SPEED * mult;

  if (c.grounded) {
    const effThrottle = boosted ? Math.max(throttle, 1) : throttle;
    if (effThrottle > 0) {
      if (fwd < 0) fwd += BRAKE * dt;
      else fwd += ACCEL * mult * effThrottle * dt;
    } else if (effThrottle < 0) {
      if (fwd > 0) fwd -= BRAKE * dt;
      else fwd -= ACCEL * 0.5 * -effThrottle * dt;
    } else {
      const d = COAST * dt;
      fwd = Math.abs(fwd) <= d ? 0 : fwd - Math.sign(fwd) * d;
    }
    if (fwd > maxSpeed) {
      // above cap (boost ended): bleed off smoothly, otherwise clamp
      fwd = Math.max(maxSpeed, fwd - ACCEL * 2 * dt);
    }
    fwd = Math.max(fwd, -REVERSE_MAX);
    // grip rotates velocity toward the heading (speed-preserving) instead of scrubbing it
    const m2 = fwd * fwd + lat * lat;
    lat *= Math.exp(-(c.drifting ? DRIFT_GRIP : GRIP) * dt);
    if (fwd > 0) fwd = Math.sqrt(Math.max(0, m2 - lat * lat));
  }

  // steering scales with speed; reversing flips direction
  const speedFactor = clamp(Math.abs(fwd) / STEER_FULL_SPEED, 0, 1);
  const dir = fwd >= 0 ? 1 : -1;
  let yaw = steer * STEER_RATE * speedFactor * dir;
  if (c.drifting) yaw *= DRIFT_STEER_MULT;
  if (!c.grounded) yaw *= AIR_STEER_MULT;
  c.heading += yaw * dt;

  // recompose velocity with the updated heading (velocity direction lags => slide)
  c.vx = fwd * sinH + lat * cosH;
  c.vz = fwd * cosH - lat * sinH;

  // --- vertical ---
  if (!c.grounded) {
    c.vy -= GRAVITY * dt;
    c.y += c.vy * dt;
    if (c.y <= 0) { c.y = 0; c.vy = 0; c.grounded = true; }
  }

  c.x += c.vx * dt;
  c.z += c.vz * dt;
  c.speedKmh = Math.hypot(c.vx, c.vz) / KMH;
  return c;
};

/** Wall impact: strength in 0..1 (1 = full 30% speed loss). Resets drift charge above 120 km/h. */
export function applyWallHit(car: CarState, strength = 1): CarState {
  const c: CarState = { ...car };
  const keep = 1 - 0.3 * clamp(strength, 0, 1);
  if (car.speedKmh > 120) {
    c.drifting = false; c.driftTime = 0; c.driftTier = 0;
  }
  c.vx *= keep; c.vz *= keep;
  c.speedKmh = Math.hypot(c.vx, c.vz) / KMH;
  return c;
}
