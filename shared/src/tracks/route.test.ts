import { describe, expect, it } from 'vitest';
import {
  BIOMES, GOLDEN_PASS, ROUTE_MAPS, DT, SURFACES, advanceRoute, buildRouteTerrain, checkpointToRouteGate, createCar, createRouteProgress,
  crossedGate, gateChaser, generateRouteMap, generatedMapId, getMap, getRouteMap, getRouteTerrain, isRouteMap, parseGeneratedMapId,
  roadFollower, routeGateToCheckpoint, runRouteBot, stepRouteCar, TRACKS, MAX_SPEED_KMH,
} from '../index';
import type { CarState, Input } from '../index';

const hashArr = (a: ArrayLike<number>) => {
  let h = 2166136261;
  for (let i = 0; i < a.length; i++) { h ^= Math.round(a[i] * 1000); h = Math.imul(h, 16777619); }
  return h >>> 0;
};
const FULL: Input = { throttle: 1, steer: 0, drift: false, jump: false };

describe('route map generator', () => {
  it('is deterministic: same seed + biome + difficulty => identical map and heightfield', () => {
    const a = generateRouteMap(123456, 'snow', 'Hard');
    const b = generateRouteMap(123456, 'snow', 'Hard');
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const ta = buildRouteTerrain(a), tb = buildRouteTerrain(b);
    expect(hashArr(ta.heights)).toBe(hashArr(tb.heights));
    expect(hashArr(ta.surf)).toBe(hashArr(tb.surf));
  });

  it('different seeds give different maps; difficulty sets the gate count', () => {
    const a = generateRouteMap(1, 'golden', 'Medium'), b = generateRouteMap(2, 'golden', 'Medium');
    expect(JSON.stringify(a.gates)).not.toBe(JSON.stringify(b.gates));
    expect(generateRouteMap(5, 'coast', 'Easy').gates).toHaveLength(5);
    expect(generateRouteMap(5, 'coast', 'Medium').gates).toHaveLength(6);
    expect(generateRouteMap(5, 'coast', 'Hard').gates).toHaveLength(7);
  });

  it('ids round-trip and resolve through the map registry', () => {
    for (const biome of BIOMES) {
      const id = generatedMapId(4036104030, biome, 'Medium');
      expect(id).toMatch(/^[a-z0-9-]{1,32}$/);
      expect(parseGeneratedMapId(id)).toEqual({ seed: 4036104030, biome, difficulty: 'Medium' });
      expect(getRouteMap(id)?.id).toBe(id);
    }
    expect(parseGeneratedMapId('gen-mars-1-m')).toBeNull();
    expect(getRouteMap('route-golden-pass')).toBe(GOLDEN_PASS);
    expect(ROUTE_MAPS.map((m) => m.id)).toContain('route-golden-pass');
    // circuits still resolve through the adapter
    for (const t of TRACKS) { expect(getMap(t.id)).toBe(t); expect(isRouteMap(getMap(t.id))).toBe(false); }
    expect(isRouteMap(getMap('route-golden-pass'))).toBe(true);
    expect(getMap('nope')).toBeUndefined();
  });

  it('every gate is on the road and the road is drivable at gate centres', () => {
    for (const def of [GOLDEN_PASS, generateRouteMap(99, 'desert', 'Hard')]) {
      const t = getRouteTerrain(def);
      for (const g of def.gates) {
        expect(t.roadDistAt(g.x, g.z)).toBeLessThan(def.roadHalf);
        expect(t.surfaceAt(g.x, g.z)).toBe('road');
        expect(t.isWater(g.x, g.z)).toBe(false);
      }
    }
  });
});

describe('route physics', () => {
  const t = getRouteTerrain(GOLDEN_PASS);

  it('the road is grippy but capped below off-road top speed', () => {
    expect(SURFACES.road.grip).toBeGreaterThan(SURFACES.grass.grip);
    expect(SURFACES.road.speedCap).toBeLessThan(SURFACES.grass.speedCap);
    expect(SURFACES.fast.speedCap).toBe(1);
  });

  it('follows the ground while driving and never sinks into it', () => {
    const s = t.spawnAt(0);
    let car: CarState = { ...createCar(s.x, s.z, s.heading), y: s.y };
    for (let i = 0; i < 300; i++) {
      car = stepRouteCar(t, car, FULL, DT).car;
      if (car.grounded) expect(Math.abs(car.y - t.groundAt(car.x, car.z))).toBeLessThan(1e-6);
      else expect(car.y).toBeGreaterThanOrEqual(t.groundAt(car.x, car.z) - 1e-6);
    }
  });

  it('a ramp launches the car', () => {
    const r = GOLDEN_PASS.ramps[0];
    const back = r.length + 30;
    const x = r.x - Math.sin(r.heading) * back, z = r.z - Math.cos(r.heading) * back;
    let car: CarState = { ...createCar(x, z, r.heading), y: t.groundAt(x, z) };
    car.vx = Math.sin(r.heading) * 35; car.vz = Math.cos(r.heading) * 35;
    let maxAbove = 0, air = 0;
    for (let i = 0; i < 180; i++) {
      car = stepRouteCar(t, car, FULL, DT).car;
      if (!car.grounded) { air += DT; maxAbove = Math.max(maxAbove, car.y - t.groundAt(car.x, car.z)); }
    }
    expect(air).toBeGreaterThan(0.6);
    expect(maxAbove).toBeGreaterThan(2);
  });

  it('driving slowly into a chasm is a fall', () => {
    const ch = GOLDEN_PASS.chasms[0];
    const mx = (ch.x0 + ch.x1) / 2, mz = (ch.z0 + ch.z1) / 2;
    // approach the chasm perpendicular to its axis, away from the ramp
    const ax = ch.x1 - ch.x0, az = ch.z1 - ch.z0, L = Math.hypot(ax, az);
    const px = mx + (ax / L) * 40, pz = mz + (az / L) * 40; // 40 m along the chasm from its middle
    const nx = az / L, nz = -ax / L;
    const sx = px - nx * (ch.r + 15), sz = pz - nz * (ch.r + 15);
    const h = Math.atan2(nx, nz);
    let car: CarState = { ...createCar(sx, sz, h), y: t.groundAt(sx, sz) };
    car.vx = nx * 12; car.vz = nz * 12;
    let fell = false;
    for (let i = 0; i < 400 && !fell; i++) { const r = stepRouteCar(t, car, { ...FULL, throttle: 0.3 }, DT); car = r.car; fell = r.fell; }
    expect(fell).toBe(true);
  });

  it('a cliff face stops the car like a wall', () => {
    const m = GOLDEN_PASS.mesas[0];
    // drive at the far (cliff) end of the mesa from beyond it, heading back toward it
    const s = Math.sin(m.heading), c = Math.cos(m.heading);
    const off = m.top / 2 + 25;
    const sx = m.x + s * off, sz = m.z + c * off;
    const h = m.heading + Math.PI;
    let car: CarState = { ...createCar(sx, sz, h), y: t.groundAt(sx, sz) };
    car.vx = Math.sin(h) * 25; car.vz = Math.cos(h) * 25;
    let wall = 0;
    for (let i = 0; i < 240; i++) { const r = stepRouteCar(t, car, FULL, DT); car = r.car; wall = Math.max(wall, r.wall); }
    expect(wall).toBeGreaterThan(0);
    // never got onto the mesa top
    expect(car.y).toBeLessThan(t.groundAt(m.x, m.z) - 5);
  });
});

describe('gates', () => {
  const g = { x: 0, z: 0, heading: 0, halfWidth: 30 };
  it('counts crossings in the driving direction within the gate width only', () => {
    expect(crossedGate(g, 0, -1, 0, 1)).toBe(true);
    expect(crossedGate(g, 25, -1, 25, 1)).toBe(true);
    expect(crossedGate(g, 31, -1, 31, 1)).toBe(false);
    expect(crossedGate(g, 0, 1, 0, -1)).toBe(false);
    expect(crossedGate(g, 0, 1, 0, 2)).toBe(false);
  });
  it('progress is ordered and maps onto the circuit checkpoint protocol', () => {
    const gates = [g, { ...g, z: 100 }, { ...g, z: 200 }];
    const p = createRouteProgress();
    expect(advanceRoute(gates, p, 0, 150, 0, 250, 1)).toBe(-1); // skipping gate 1 does nothing
    expect(advanceRoute(gates, p, 0, 99, 0, 101, 2)).toBe(1);
    expect(advanceRoute(gates, p, 0, 199, 0, 201, 3)).toBe(2);
    expect(p.finished).toBe(true);
    expect(routeGateToCheckpoint(1, 3)).toBe(1);
    expect(routeGateToCheckpoint(2, 3)).toBe(0);
    expect(checkpointToRouteGate(0, 3)).toBe(2);
    expect(checkpointToRouteGate(1, 3)).toBe(1);
  });
});

describe('bots', () => {
  it('Golden Pass: the road bot completes the easy road, the shortcut bot is clearly faster', () => {
    const t = getRouteTerrain(GOLDEN_PASS);
    const road = runRouteBot(t, () => roadFollower(t));
    const cut = runRouteBot(t, (n) => gateChaser(t, n));
    expect(road.finished).toBe(true);
    expect(road.falls).toBe(0);
    expect(road.maxSpeedKmh).toBeLessThanOrEqual(SURFACES.road.speedCap * MAX_SPEED_KMH + 1);
    expect(cut.finished).toBe(true);
    expect(cut.falls).toBe(0);
    expect(cut.airborneS).toBeGreaterThan(1); // it really jumped
    expect(cut.timeMs).toBeLessThan(road.timeMs * 0.85);
  });

  it('generated maps: road always completes, the shortcut line always wins (sample of seeds)', () => {
    for (let s = 0; s < 8; s++) {
      const def = generateRouteMap(1000 + s * 7717, BIOMES[s % 4], (['Easy', 'Medium', 'Hard'] as const)[s % 3]);
      const t = getRouteTerrain(def);
      const road = runRouteBot(t, () => roadFollower(t));
      const cut = runRouteBot(t, (n) => gateChaser(t, n));
      expect(road.finished, def.id).toBe(true);
      expect(road.falls, def.id).toBe(0);
      expect(cut.finished, def.id).toBe(true);
      expect(cut.timeMs, def.id).toBeLessThan(road.timeMs);
    }
  });
});
