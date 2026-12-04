import { describe, expect, it } from 'vitest';
import { DRIFT_TIERS, DT } from './constants';
import { applyWallHit, createCar, stepCar } from './sim';
import type { CarState, Input } from './types';

const idle: Input = { throttle: 0, steer: 0, drift: false, jump: false };
const run = (car: CarState, input: Input, n: number) => {
  for (let i = 0; i < n; i++) car = stepCar(car, input, DT);
  return car;
};
const fast = (): CarState => {
  const c = createCar();
  c.vz = 150 / 3.6; c.speedKmh = 150;
  return c;
};
const driftIn: Input = { throttle: 1, steer: 0.8, drift: true, jump: false };

describe('movement', () => {
  it('reaches ~190 km/h in about 6 s and not beyond', () => {
    const at5 = run(createCar(), { ...idle, throttle: 1 }, 300);
    expect(at5.speedKmh).toBeLessThan(185);
    const at65 = run(at5, { ...idle, throttle: 1 }, 90);
    expect(at65.speedKmh).toBeGreaterThan(188);
    expect(at65.speedKmh).toBeLessThanOrEqual(190.001);
  });
  it('steering scales with speed', () => {
    const slow = createCar(); slow.vz = 5;
    const quick = createCar(); quick.vz = 40;
    const s = run(slow, { ...idle, steer: 1 }, 30);
    const q = run(quick, { ...idle, steer: 1 }, 30);
    expect(Math.abs(q.heading)).toBeGreaterThan(Math.abs(s.heading) * 2);
    expect(run(createCar(), { ...idle, steer: 1 }, 30).heading).toBe(0);
  });
});

describe('drift', () => {
  it('needs speed >= 70 km/h and steer > 0.2', () => {
    const slow = createCar(); slow.vz = 60 / 3.6; slow.speedKmh = 60;
    expect(stepCar(slow, driftIn, DT).drifting).toBe(false);
    expect(stepCar(fast(), { ...driftIn, steer: 0.1 }, DT).drifting).toBe(false);
    expect(stepCar(fast(), driftIn, DT).drifting).toBe(true);
  });
  it('tiers at 0.8 / 1.6 / 2.6 s', () => {
    let c = fast();
    const tierAt = (frames: number) => { for (let i = 0; i < frames; i++) c = stepCar(c, driftIn, DT); return c.driftTier; };
    expect(tierAt(47)).toBe(0);
    expect(tierAt(2)).toBe(1);      // ~0.82 s
    expect(tierAt(46)).toBe(1);     // ~1.58 s
    expect(tierAt(4)).toBe(2);      // ~1.65 s
    expect(tierAt(56)).toBe(2);     // ~2.58 s
    expect(tierAt(4)).toBe(3);
    expect(c.driftTime).toBeGreaterThan(2.6);
  });
  it('slides at a larger angle than normal cornering', () => {
    const angle = (car: CarState) => Math.abs(Math.atan2(car.vx, car.vz) - car.heading);
    const grip = run(fast(), { ...driftIn, drift: false }, 40);
    const drift = run(fast(), driftIn, 40);
    expect(angle(drift)).toBeGreaterThan(angle(grip) * 2);
  });
  it.each([1, 2, 3] as const)('release at tier %i grants that tier boost', (tier) => {
    let c = fast();
    const frames = Math.ceil(DRIFT_TIERS[tier - 1].time / DT) + 1;
    c = run(c, driftIn, frames);
    expect(c.driftTier).toBe(tier);
    c = stepCar(c, { ...driftIn, drift: false }, DT);
    expect(c.drifting).toBe(false);
    expect(c.driftTier).toBe(0);
    expect(c.boostStrength).toBe(DRIFT_TIERS[tier - 1].boost);
    expect(c.boostLeft).toBeGreaterThan(DRIFT_TIERS[tier - 1].duration - 2 * DT);
  });
  it('boost raises max speed and expires', () => {
    let c = run(fast(), driftIn, 50);
    c = stepCar(c, { ...driftIn, drift: false, steer: 0 }, DT);
    const cruise = { ...idle, throttle: 1 };
    c = run(c, cruise, 30);
    expect(c.speedKmh).toBeGreaterThan(150);
    c = run(c, cruise, 600);
    expect(c.boostLeft).toBe(0);
    expect(c.boostStrength).toBe(0);
    expect(c.speedKmh).toBeLessThanOrEqual(190.001);
  });
  it('no boost when released below tier 1', () => {
    let c = run(fast(), driftIn, 30);
    expect(c.driftTier).toBe(0);
    c = stepCar(c, { ...driftIn, drift: false }, DT);
    expect(c.boostLeft).toBe(0);
    expect(c.boostStrength).toBe(0);
    expect(c.driftTime).toBe(0);
  });
  it('charge resets when speed drops below 70 km/h', () => {
    let c = run(fast(), driftIn, 20);
    expect(c.drifting).toBe(true);
    c.vx = 0; c.vz = 10;
    c = stepCar(c, driftIn, DT);
    expect(c.drifting).toBe(false);
    expect(c.driftTime).toBe(0);
    expect(c.boostLeft).toBe(0);
  });
});

describe('jump', () => {
  it('~1 s air time, ~3 m height', () => {
    let c = createCar();
    c = stepCar(c, { ...idle, jump: true }, DT);
    expect(c.grounded).toBe(false);
    let maxY = 0, frames = 1;
    while (!c.grounded && frames < 200) { c = stepCar(c, idle, DT); maxY = Math.max(maxY, c.y); frames++; }
    expect(frames / 60).toBeGreaterThan(0.95);
    expect(frames / 60).toBeLessThan(1.05);
    expect(maxY).toBeGreaterThan(2.85);
    expect(maxY).toBeLessThan(3.1);
    expect(c.y).toBe(0);
  });
  it('0.8 s cooldown and only when grounded', () => {
    let c = stepCar(createCar(), { ...idle, jump: true }, DT);
    expect(c.jumpCooldown).toBeCloseTo(0.8, 5);
    c = run(c, { ...idle, jump: true }, 10); // airborne: no re-jump
    expect(c.vy).toBeLessThan(12);
    const g = createCar(); g.jumpCooldown = 0.5;
    expect(stepCar(g, { ...idle, jump: true }, DT).grounded).toBe(true);
    g.jumpCooldown = 0;
    expect(stepCar(g, { ...idle, jump: true }, DT).grounded).toBe(false);
  });
});

describe('wall hit', () => {
  it('slows 30% and resets drift above 120 km/h', () => {
    const c = run(fast(), driftIn, 60);
    const hit = applyWallHit(c, 1);
    expect(hit.speedKmh).toBeCloseTo(c.speedKmh * 0.7, 5);
    expect(hit.drifting).toBe(false);
    expect(hit.driftTime).toBe(0);
    expect(hit.driftTier).toBe(0);
  });
  it('keeps drift at <=120 km/h', () => {
    const c = run(fast(), driftIn, 20);
    c.speedKmh = 100;
    expect(applyWallHit(c, 1).drifting).toBe(true);
  });
});

describe('determinism', () => {
  it('same inputs give identical state', () => {
    const script = (i: number): Input => ({
      throttle: 1, steer: Math.sin(i / 20), drift: i % 200 > 60 && i % 200 < 150, jump: i % 97 === 0,
    });
    const sim = () => { let c = createCar(1, 2, 0.5); for (let i = 0; i < 1500; i++) c = stepCar(c, script(i), DT); return c; };
    expect(sim()).toStrictEqual(sim());
  });
  it('does not mutate input state', () => {
    const c = createCar();
    const copy = { ...c };
    stepCar(c, { ...idle, throttle: 1 }, DT);
    expect(c).toStrictEqual(copy);
  });
});
