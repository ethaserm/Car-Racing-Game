import { DRIFT_MIN_SPEED_KMH, JUMP_COOLDOWN, MAX_SPEED_KMH } from './constants';
import type { CarState, Input } from './types';
import { DEFAULT_TWIST, NO_SURFACE, TRAIL, createAbilityState, getAbility, type AbilityEnv, type DriftEvents, type TwistId } from './abilities';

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
/** Vertical acceleration while airborne (m/s^2); exported for terrain-following wrappers. */
export const GRAVITY = (8 * JUMP_HEIGHT) / (AIR_TIME * AIR_TIME);
const JUMP_VY = (GRAVITY * AIR_TIME) / 2;

export function createCar(x = 0, z = 0, heading = 0, twist: TwistId = DEFAULT_TWIST): CarState {
  return {
    x, y: 0, z, heading,
    vx: 0, vz: 0, vy: 0,
    speedKmh: 0,
    grounded: true,
    drifting: false, driftTime: 0, driftTier: 0,
    boostLeft: 0, boostStrength: 0,
    jumpCooldown: 0,
    twist, ab: createAbilityState(),
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Optional per-step surface modifiers (route maps). Omitted = the original flat-tarmac behaviour, so existing
 * callers and recorded ghosts are unaffected.
 */
export interface StepOpts {
  /** Multiplies lateral grip (1 = tarmac). */
  grip?: number;
  /** Multiplies throttle acceleration (1 = tarmac). */
  accel?: number;
  /** Twist ability world (grapple targets, trail traps, paint). Omitted = no world: abilities run, hazards don't. */
  ability?: AbilityEnv | null;
}

export const stepCar = (car: CarState, input: Input, dt: number, opts?: StepOpts): CarState => {
  const gripMult = opts?.grip ?? 1, accelMult = opts?.accel ?? 1;
  const c: CarState = { ...car, ab: { ...car.ab, bonus: 0 } };
  const ability = getAbility(c.twist);
  const env = opts?.ability ?? null;
  const steer = clamp(input.steer, -1, 1);
  const throttle = clamp(input.throttle, -1, 1);

  // --- timers ---
  c.jumpCooldown = Math.max(0, c.jumpCooldown - dt);
  if (c.boostLeft > 0) {
    c.boostLeft = Math.max(0, c.boostLeft - dt);
    if (c.boostLeft === 0) c.boostStrength = 0;
  }
  const ab = c.ab;
  ab.cd = Math.max(0, ab.cd - dt);
  ab.immune = Math.max(0, ab.immune - dt);

  // --- rivals' trail traps: spin out (jumping over a trail clears it) ---
  if (env && c.grounded && ab.spin <= 0 && ab.immune <= 0) {
    const hit = env.trapAt(c.x, c.z);
    if (hit) {
      ab.spin = TRAIL.spinTime; ab.immune = TRAIL.immune + TRAIL.spinTime;
      // spin away from the side the trap was touched on
      ab.spinDir = (hit.x - c.x) * Math.cos(c.heading) - (hit.z - c.z) * Math.sin(c.heading) > 0 ? -1 : 1;
      c.vx *= TRAIL.hitKeep; c.vz *= TRAIL.hitKeep;
      c.drifting = false; c.driftTime = 0; c.driftTier = 0;
      c.boostLeft = 0; c.boostStrength = 0;
    }
  }

  // --- jump ---
  if (input.jump && c.grounded && c.jumpCooldown <= 0) {
    c.vy = JUMP_VY;
    c.grounded = false;
    c.jumpCooldown = JUMP_COOLDOWN;
  }

  // --- drift state machine (the slide itself; what a drift earns is up to the twist ability) ---
  const speedBefore = Math.hypot(c.vx, c.vz) / KMH;
  const ev: DriftEvents = { started: false, ended: null };
  const spinning = ab.spin > 0;
  if (c.drifting) {
    if (!input.drift) { c.drifting = false; ev.ended = 'release'; }
    else if (speedBefore < DRIFT_MIN_SPEED_KMH) { c.drifting = false; ev.ended = 'slow'; }
  } else if (!spinning && input.drift && Math.abs(steer) > 0.2 && speedBefore >= DRIFT_MIN_SPEED_KMH && c.grounded) {
    c.drifting = true; ev.started = true;
  }

  // --- twist ability (Drift Charge, Grapple, Ghost Trail, Paint) ---
  ability.step(c, spinning ? { ...input, ability: false } : input, dt, ev, env);
  const surf = env && c.grounded ? env.surface(c.x, c.z) : NO_SURFACE;
  ab.surf = surf.tag;

  if (ab.spin > 0) {
    // spin-out: a full 360 over TRAIL.spinTime, sliding on in the old direction with extra drag
    const st = Math.min(dt, ab.spin);
    ab.spin = Math.max(0, ab.spin - dt);
    c.heading += ab.spinDir * ((2 * Math.PI) / TRAIL.spinTime) * st;
    const k = Math.exp(-TRAIL.spinDrag * dt);
    c.vx *= k; c.vz *= k;
    if (!c.grounded) {
      c.vy -= GRAVITY * dt;
      c.y += c.vy * dt;
      if (c.y <= 0) { c.y = 0; c.vy = 0; c.grounded = true; }
    }
    c.x += c.vx * dt;
    c.z += c.vz * dt;
    c.speedKmh = Math.hypot(c.vx, c.vz) / KMH;
    return c;
  }

  // --- planar dynamics ---
  const sinH = Math.sin(c.heading), cosH = Math.cos(c.heading);
  let fwd = c.vx * sinH + c.vz * cosH;
  let lat = c.vx * cosH - c.vz * sinH;

  const boosted = c.boostLeft > 0;
  // One speed channel: the strongest of boost, ability bonus and own paint wins (they never stack); rival paint drags.
  let bonus = boosted ? c.boostStrength : 0;
  if (ab.bonus > bonus) bonus = ab.bonus;
  if (surf.bonus > bonus) bonus = surf.bonus;
  let mult = 1 + bonus;
  if (surf.bonus < 0) mult *= 1 + surf.bonus;
  const maxSpeed = MAX_SPEED * mult;
  const grip = gripMult * surf.grip;

  if (c.grounded) {
    const effThrottle = boosted ? Math.max(throttle, 1) : throttle;
    if (effThrottle > 0) {
      if (fwd < 0) fwd += BRAKE * dt;
      else fwd += ACCEL * mult * accelMult * effThrottle * dt;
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
    lat *= Math.exp(-(c.drifting ? DRIFT_GRIP : GRIP) * grip * dt);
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
  ability.post?.(c, dt, env);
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
