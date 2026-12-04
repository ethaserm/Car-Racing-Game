import { describe, it, expect } from 'vitest';
import { createCar } from './sim';
import { createRecorder, sampleGhost, serializeGhost, parseGhost, pickBest, type GhostRun } from './ghost';

const run = (frames: GhostRun['frames'], totalMs = 1000): GhostRun => ({ trackId: 't', totalMs, frames });

describe('ghost', () => {
  it('interpolates midpoint', () => {
    const r = run([{ t: 0, x: 0, y: 0, z: 0, heading: 0 }, { t: 100, x: 10, y: 2, z: -4, heading: 1 }]);
    const f = sampleGhost(r, 50)!;
    expect(f.x).toBeCloseTo(5); expect(f.y).toBeCloseTo(1); expect(f.z).toBeCloseTo(-2); expect(f.heading).toBeCloseTo(0.5);
  });
  it('takes the shortest arc across pi', () => {
    const r = run([{ t: 0, x: 0, y: 0, z: 0, heading: Math.PI - 0.1 }, { t: 100, x: 0, y: 0, z: 0, heading: -Math.PI + 0.1 }]);
    const h = sampleGhost(r, 50)!.heading;
    expect(Math.abs(Math.cos(h) + 1)).toBeLessThan(1e-9);
    expect(Math.abs(h)).toBeCloseTo(Math.PI);
  });
  it('returns null outside range, holds for 0.5 s tail', () => {
    const r = run([{ t: 100, x: 1, y: 0, z: 0, heading: 0 }, { t: 200, x: 2, y: 0, z: 0, heading: 0 }]);
    expect(sampleGhost(r, 50)).toBeNull();
    expect(sampleGhost(r, 600)!.x).toBe(2);
    expect(sampleGhost(r, 701)).toBeNull();
    expect(sampleGhost(run([]), 0)).toBeNull();
  });
  it('recorder honours sample rate and reset', () => {
    const rec = createRecorder('t', 20);
    const car = createCar();
    for (let ms = 0; ms < 1000; ms += 1000 / 60) rec.sample(ms, car);
    const out = rec.finish(1000);
    expect(out.frames.length).toBeGreaterThanOrEqual(19);
    expect(out.frames.length).toBeLessThanOrEqual(21);
    expect(out.totalMs).toBe(1000);
    rec.reset();
    expect(rec.finish(0).frames.length).toBe(0);
  });
  it('roundtrips', () => {
    const rec = createRecorder('t');
    const car = createCar();
    rec.sample(0, car); car.x = 3.14159; rec.sample(60, car);
    const r = rec.finish(60);
    expect(parseGhost(serializeGhost(r))).toEqual(r);
  });
  it('rejects garbage', () => {
    expect(parseGhost('nope')).toBeNull();
    expect(parseGhost('null')).toBeNull();
    expect(parseGhost('{"trackId":1}')).toBeNull();
    expect(parseGhost('{"trackId":"a","totalMs":1,"frames":[[0,1,2,3]]}')).toBeNull();
    expect(parseGhost('{"trackId":"a","totalMs":1,"frames":[[0,1,2,3,"x"]]}')).toBeNull();
    expect(parseGhost('{"trackId":"a","totalMs":1e999,"frames":[]}')).toBeNull();
    const big = JSON.stringify({ trackId: 'a', totalMs: 1, frames: Array.from({ length: 20001 }, () => [0, 0, 0, 0, 0]) });
    expect(parseGhost(big)).toBeNull();
  });
  it('pickBest returns the faster', () => {
    const a = run([], 900), b = run([], 800);
    expect(pickBest(null, a)).toBe(a);
    expect(pickBest(a, b)).toBe(b);
    expect(pickBest(b, a)).toBe(b);
  });
});
