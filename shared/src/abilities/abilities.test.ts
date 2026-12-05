import { describe, expect, it } from 'vitest';
import { DRIFT_TIERS, DT, MAX_SPEED_KMH } from '../constants';
import { createCar, stepCar } from '../sim';
import type { CarState, Input } from '../types';
import {
  ABILITIES, GRAPPLE, HazardField, PAINT, TRAIL, TWISTS, TWIST_IDS, abilityUseAllowed, anchorsAlong, getAbility,
  isTwist, parseTwist, pickGrappleTarget, type GrappleTarget, type TwistId,
} from './index';

const cruise: Input = { throttle: 1, steer: 0, drift: false, jump: false };
const press: Input = { ...cruise, ability: true };
const fast = (twist: TwistId, kmh = 150): CarState => {
  const c = createCar(0, 0, 0, twist);
  c.vz = kmh / 3.6; c.speedKmh = kmh;
  return c;
};
const run = (car: CarState, input: Input | ((i: number) => Input), n: number, field?: HazardField, owner = 'me', targets: () => GrappleTarget[] = () => []) => {
  const env = field ? field.envFor(owner, targets) : null;
  for (let i = 0; i < n; i++) {
    field?.step(DT);
    car = stepCar(car, typeof input === 'function' ? input(i) : input, DT, { ability: env });
  }
  return car;
};

describe('registry', () => {
  it('knows exactly the four twists and validates ids', () => {
    expect(TWIST_IDS).toEqual(['drift-charge', 'grapple', 'ghost-trail', 'paint']);
    expect(TWISTS.map((t) => t.id)).toEqual([...TWIST_IDS]);
    for (const id of TWIST_IDS) expect(isTwist(id)).toBe(true);
    for (const bad of ['', 'nitro', null, 3, {}, 'DRIFT-CHARGE']) expect(isTwist(bad)).toBe(false);
    expect(parseTwist('nope')).toBe('drift-charge');
    expect(getAbility('nope')).toBe(ABILITIES['drift-charge']);
    expect(createCar().twist).toBe('drift-charge');
  });
  it('server spam gate follows the shared cooldowns', () => {
    expect(abilityUseAllowed('drift-charge', 1e9)).toBe(false);
    expect(abilityUseAllowed('grapple', GRAPPLE.cooldown * 1000)).toBe(true);
    expect(abilityUseAllowed('grapple', 1000)).toBe(false);
    expect(abilityUseAllowed('paint', (PAINT.activeTime + PAINT.cooldown) * 1000 - 100)).toBe(true);
    expect(abilityUseAllowed('ghost-trail', 3000)).toBe(false);
  });
});

describe('drift charge behind the interface', () => {
  it('other twists still slide but earn no drift boost', () => {
    const driftIn: Input = { throttle: 1, steer: 0.8, drift: true, jump: false };
    for (const id of ['grapple', 'ghost-trail', 'paint'] as const) {
      let c = run(fast(id), driftIn, Math.ceil(DRIFT_TIERS[2].time / DT) + 2);
      expect(c.drifting).toBe(true);
      expect(c.driftTier).toBe(0);
      c = stepCar(c, { ...driftIn, drift: false }, DT);
      expect(c.boostLeft).toBe(0);
    }
    let d = run(fast('drift-charge'), driftIn, Math.ceil(DRIFT_TIERS[2].time / DT) + 2);
    expect(d.driftTier).toBe(3);
    d = stepCar(d, { ...driftIn, drift: false }, DT);
    expect(d.boostStrength).toBe(DRIFT_TIERS[2].boost);
  });
  it('E does nothing for drift charge', () => {
    const c = run(fast('drift-charge'), press, 10, new HazardField());
    expect(c.ab.uses).toBe(0);
  });
});

describe('grapple', () => {
  const anchor: GrappleTarget = { id: 'a:0', x: 0, z: 40 };
  it('aim assist: in range and in the forward cone only, prefers close + centred, likes rivals', () => {
    const car = { x: 0, z: 0, heading: 0 };
    expect(pickGrappleTarget(car, [anchor])?.id).toBe('a:0');
    expect(pickGrappleTarget(car, [{ id: 'far', x: 0, z: 80 }])).toBeNull();
    expect(pickGrappleTarget(car, [{ id: 'near', x: 0, z: 5 }])).toBeNull();
    expect(pickGrappleTarget(car, [{ id: 'behind', x: 0, z: -30 }])).toBeNull();
    expect(pickGrappleTarget(car, [{ id: 'side', x: 30, z: 5 }])).toBeNull();
    expect(pickGrappleTarget(car, [{ id: 'b', x: 15, z: 30 }, { id: 'c', x: 0, z: 30 }])?.id).toBe('c');
    expect(pickGrappleTarget(car, [{ id: 'a', x: 0, z: 30 }, { id: 'r:x', x: 0, z: 33, rival: true }])?.id).toBe('r:x');
  });
  it('hooks, pulls past top speed, releases with a slingshot, then cools down', () => {
    const field = new HazardField();
    let c = fast('grapple', 185);
    const plain = run(fast('grapple', 185), cruise, 40);
    c = run(c, (i) => (i === 0 ? press : cruise), 1, field, 'me', () => [anchor]);
    expect(c.ab.tid).toBe('a:0');
    expect(c.ab.uses).toBe(1);
    c = run(c, cruise, 39, field, 'me', () => [anchor]);
    expect(c.speedKmh).toBeGreaterThan(plain.speedKmh + 5);
    expect(c.speedKmh).toBeLessThanOrEqual(MAX_SPEED_KMH * (1 + GRAPPLE.slingBoost) + 0.01);
    c = run(c, cruise, 90, field, 'me', () => [anchor]);
    expect(c.ab.tid).toBe('');
    expect(c.ab.cd).toBeGreaterThan(0);
    const before = c.ab.uses;
    c = run(c, press, 5, field, 'me', () => [{ id: 'a:1', x: c.x, z: c.z + 30 }]);
    expect(c.ab.uses).toBe(before); // on cooldown
  });
  it('whiff: nothing in range costs only a short retry delay', () => {
    const c = run(fast('grapple'), (i) => (i === 0 ? press : cruise), 1, new HazardField());
    expect(c.ab.uses).toBe(0);
    expect(c.ab.cd).toBeCloseTo(GRAPPLE.whiffDelay, 5);
  });
  it('swings around a post: the rope keeps the car within its length', () => {
    const post: GrappleTarget = { id: 'a:p', x: 20, z: 30 };
    let c = fast('grapple', 120);
    c = run(c, (i) => (i === 0 ? press : cruise), 1, new HazardField(), 'me', () => [post]);
    expect(c.ab.tid).toBe('a:p');
    const rope0 = c.ab.rope;
    let maxD = 0;
    for (let i = 0; i < 40 && c.ab.tid; i++) {
      c = run(c, cruise, 1, new HazardField(), 'me', () => [post]);
      if (c.ab.tid) maxD = Math.max(maxD, Math.hypot(c.x - post.x, c.z - post.z) - c.ab.rope);
    }
    expect(maxD).toBeLessThan(1e-6);
    expect(rope0).toBeGreaterThan(GRAPPLE.releaseDist);
  });
  it('anchors sit on the inside of bends', () => {
    // circle of radius 100 driven with heading increasing: centre is at +x of the start, heading 0 at (0,0)
    const R = 100, L = 2 * Math.PI * R;
    const at = (s: number) => { const a = s / R; return { x: R - R * Math.cos(a), z: R * Math.sin(a), h: a }; };
    const as = anchorsAlong(at, L, 10);
    expect(as.length).toBeGreaterThan(10);
    for (const a of as) expect(Math.hypot(a.x - R, a.z)).toBeLessThan(R - 10);
  });
});

describe('ghost trail', () => {
  it('lays drops behind the owner, who is immune', () => {
    const field = new HazardField();
    const c = run(fast('ghost-trail'), (i) => (i === 0 ? press : cruise), 60, field, 'me');
    expect(field.trail.length).toBeGreaterThan(20);
    expect(field.trail.every((d) => d.owner === 'me')).toBe(true);
    expect(c.ab.spin).toBe(0);
    const t = run(c, cruise, Math.ceil((TRAIL.activeTime) / DT), field, 'me');
    expect(t.ab.t).toBe(0);
    expect(t.ab.cd).toBeGreaterThan(TRAIL.cooldown - 1.1); // cooling down since the trail ended
  });
  it('spins out a rival on the ground: 360, speed loss, immunity', () => {
    const field = new HazardField();
    for (let z = 0; z < 60; z += 1.5) field.add('rival', { kind: 'trail', x: 0, y: 0, z });
    let c = fast('paint', 150);
    c.z = -10;
    const h0 = c.heading;
    c = run(c, cruise, 20, field, 'me');
    expect(c.ab.spin).toBeGreaterThan(0);
    expect(c.speedKmh).toBeLessThan(150 * TRAIL.hitKeep + 1);
    c = run(c, cruise, Math.ceil(TRAIL.spinTime / DT) + 1, field, 'me');
    expect(c.ab.spin).toBe(0);
    expect(Math.abs(Math.abs(c.heading - h0) - 2 * Math.PI)).toBeLessThan(0.05); // full turn, still facing forward
    expect(c.ab.immune).toBeGreaterThan(0); // still inside the trail but not re-spun
  });
  it('jumping clears the trail', () => {
    const field = new HazardField();
    for (let z = 4; z < 10; z += 1.5) field.add('rival', { kind: 'trail', x: 0, y: 0, z });
    let c = fast('grapple', 150);
    c = run(c, (i) => ({ ...cruise, jump: i === 0 }), 20, field, 'me');
    expect(c.ab.spin).toBe(0);
  });
  it('drops expire', () => {
    const field = new HazardField();
    field.add('r', { kind: 'trail', x: 0, y: 0, z: 0 });
    for (let i = 0; i < Math.ceil(TRAIL.life / DT) + 1; i++) field.step(DT);
    expect(field.trail.length).toBe(0);
    expect(field.trapAt('me', 0, 0)).toBeNull();
  });
});

describe('paint', () => {
  it('paints a strip; own paint is faster and grippier, rival paint drags', () => {
    const field = new HazardField();
    run(fast('paint'), (i) => (i === 0 ? press : cruise), 120, field, 'me');
    expect(field.paint.size).toBeGreaterThan(20);
    expect(field.surface('me', 0, 20)).toEqual({ bonus: PAINT.ownBonus, grip: PAINT.ownGrip, tag: 1 });
    expect(field.surface('rival', 0, 20).tag).toBe(-1);
    expect(field.surface('me', 500, 500).tag).toBe(0);

    // top speed on own paint vs plain vs rival paint
    const strip = new HazardField();
    for (let z = -10; z < 600; z += 2) strip.add('me', { kind: 'paint', x: 0, y: 0, z, heading: 0 });
    const top = (owner: string) => run(fast('paint', 185), cruise, 240, strip, owner).speedKmh;
    const plain = run(fast('paint', 185), cruise, 240).speedKmh;
    expect(top('me')).toBeGreaterThan(plain * 1.08);
    expect(top('me')).toBeLessThanOrEqual(MAX_SPEED_KMH * (1 + PAINT.ownBonus) + 0.01);
    expect(top('rival')).toBeLessThan(plain * 0.97);
    expect(top('rival')).toBeGreaterThan(plain * 0.9);
  });
  it('repainting claims a rival cell; paint expires', () => {
    const f = new HazardField();
    f.add('a', { kind: 'paint', x: 0, y: 0, z: 0, heading: 0 });
    f.add('b', { kind: 'paint', x: 0, y: 0, z: 0, heading: 0 });
    expect(f.surface('b', 0, 0).tag).toBe(1);
    for (let i = 0; i < Math.ceil(PAINT.life / DT) + 31; i++) f.step(DT);
    expect(f.surface('b', 0, 0).tag).toBe(0);
    expect(f.paint.size).toBe(0);
  });
});

describe('balance + determinism', () => {
  it('no twist pushes top speed past the strongest drift boost (server speed check stays valid)', () => {
    const cap = MAX_SPEED_KMH * (1 + DRIFT_TIERS[2].boost);
    expect(MAX_SPEED_KMH * (1 + GRAPPLE.hookBonus)).toBeLessThan(cap);
    expect(MAX_SPEED_KMH * (1 + GRAPPLE.slingBoost)).toBeLessThan(cap);
    expect(MAX_SPEED_KMH * (1 + PAINT.ownBonus)).toBeLessThan(cap);
    expect(MAX_SPEED_KMH * (1 + TRAIL.layBonus)).toBeLessThan(cap);
  });
  it.each(TWIST_IDS)('%s: same inputs + world give identical state', (id) => {
    const script = (i: number): Input => ({
      throttle: 1, steer: Math.sin(i / 25) * 0.7, drift: i % 180 > 50 && i % 180 < 140, jump: i % 211 === 0, ability: i % 97 === 3,
    });
    const sim = () => {
      const field = new HazardField();
      for (let z = 100; z < 160; z += 1.5) field.add('rival', { kind: 'trail', x: 2, y: 0, z });
      for (let z = 200; z < 260; z += 2) field.add('rival', { kind: 'paint', x: 0, y: 0, z, heading: 0 });
      const targets = (): GrappleTarget[] => [{ id: 'a:0', x: 5, z: 60 }, { id: 'a:1', x: -20, z: 160 }, { id: 'a:2', x: 10, z: 300 }];
      let c = createCar(1, 2, 0.05, id);
      const env = field.envFor('me', targets);
      for (let i = 0; i < 1500; i++) { field.step(DT); c = stepCar(c, script(i), DT, { ability: env }); }
      return { c, trail: field.trail.length, paint: field.paint.size };
    };
    expect(sim()).toStrictEqual(sim());
  });
  it('does not mutate the input car (ability state is copy-on-write)', () => {
    const field = new HazardField();
    const c = fast('ghost-trail');
    const snap = JSON.parse(JSON.stringify(c));
    stepCar(c, press, DT, { ability: field.envFor('me') });
    expect(c).toStrictEqual(snap);
  });
});
