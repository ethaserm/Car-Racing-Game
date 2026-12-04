import { describe, expect, it } from 'vitest';
import { InterpBuffer, RemoteCars, lerpAngle, wrapAngle, type Snapshot } from '../../client/src/net/interp';

const snap = (t: number, x: number, heading = 0, extra: Partial<Snapshot> = {}): Snapshot =>
  ({ t, x, y: 0, z: x * 2, heading, speedKmh: x, driftTier: 0, ...extra });

describe('angles', () => {
  it('wrapAngle maps into [-PI, PI)', () => {
    expect(wrapAngle(0)).toBe(0);
    expect(wrapAngle(3 * Math.PI / 2)).toBeCloseTo(-Math.PI / 2);
    expect(wrapAngle(-3 * Math.PI / 2)).toBeCloseTo(Math.PI / 2);
    expect(wrapAngle(10 * Math.PI + 0.1)).toBeCloseTo(0.1);
  });
  it('lerpAngle takes the shortest arc across the +-PI seam', () => {
    const a = Math.PI - 0.1, b = -Math.PI + 0.1;
    const mid = lerpAngle(a, b, 0.5);
    expect(Math.abs(wrapAngle(mid))).toBeCloseTo(Math.PI);
    expect(wrapAngle(lerpAngle(a, b, 1) - b)).toBeCloseTo(0);
    expect(lerpAngle(0, 1, 0.25)).toBeCloseTo(0.25);
    expect(lerpAngle(0.1, -0.1, 0.5)).toBeCloseTo(0);
    expect(lerpAngle(0, 2 * Math.PI + 0.2, 0.5)).toBeCloseTo(0.1);
  });
});

describe('InterpBuffer', () => {
  it('returns null when empty and the only snapshot when single', () => {
    const b = new InterpBuffer(100);
    expect(b.sample(1000)).toBeNull();
    b.push(snap(1000, 5));
    expect(b.sample(5000)?.x).toBe(5);
  });

  it('samples 100 ms behind with linear position', () => {
    const b = new InterpBuffer(100);
    b.push(snap(0, 0));
    b.push(snap(50, 10));
    b.push(snap(100, 20));
    expect(b.sample(125)!.x).toBeCloseTo(5);       // render time 25 -> halfway 0..10
    expect(b.sample(125)!.z).toBeCloseTo(10);
    expect(b.sample(175)!.x).toBeCloseTo(15);      // render time 75
    expect(b.sample(175)!.speedKmh).toBeCloseTo(15);
  });

  it('clamps before the first and after the last snapshot (no extrapolation)', () => {
    const b = new InterpBuffer(100);
    b.push(snap(1000, 1));
    b.push(snap(1050, 2));
    expect(b.sample(1000)!.x).toBe(1);
    expect(b.sample(9999)!.x).toBe(2);
  });

  it('interpolates heading along the shortest arc', () => {
    const b = new InterpBuffer(0);
    b.push(snap(0, 0, Math.PI - 0.2));
    b.push(snap(100, 0, -Math.PI + 0.2));
    const h = b.sample(50)!.heading;
    expect(Math.abs(wrapAngle(h))).toBeCloseTo(Math.PI);
  });

  it('drops out-of-order snapshots, replaces equal timestamps, caps size', () => {
    const b = new InterpBuffer(0, 4);
    b.push(snap(100, 1));
    b.push(snap(50, 99));
    expect(b.size).toBe(1);
    b.push(snap(100, 2));
    expect(b.sample(100)!.x).toBe(2);
    for (let i = 1; i <= 10; i++) b.push(snap(100 + i * 50, i));
    expect(b.size).toBe(4);
  });

  it('switches drift tier at the halfway point', () => {
    const b = new InterpBuffer(0);
    b.push(snap(0, 0, 0, { driftTier: 1 }));
    b.push(snap(100, 0, 0, { driftTier: 3 }));
    expect(b.sample(40)!.driftTier).toBe(1);
    expect(b.sample(60)!.driftTier).toBe(3);
  });
});

describe('RemoteCars', () => {
  const p = (id: string, x: number, extra = {}) => ({ id, x, y: 0, z: 0, heading: 0, speedKmh: 0, driftTier: 0, ...extra });

  it('tracks other players only, skips spectators, forgets departed players', () => {
    const r = new RemoteCars(100);
    r.ingest([p('me', 0), p('a', 0), p('spec', 0, { spectator: true })], 0, 'me');
    r.ingest([p('me', 9), p('a', 10)], 100, 'me');
    let poses = r.sample(150);
    expect([...poses.keys()]).toEqual(['a']);
    expect(poses.get('a')!.x).toBeCloseTo(5);
    r.ingest([p('me', 9)], 200, 'me');
    poses = r.sample(300);
    expect(poses.size).toBe(0);
  });

  it('ignores unchanged poses so non-motion patches do not create flat segments', () => {
    const r = new RemoteCars(100);
    r.ingest([p('a', 0)], 0);
    r.ingest([p('a', 0)], 40);   // e.g. a ready/lap patch: same pose
    r.ingest([p('a', 10)], 100);
    expect(r.sample(150).get('a')!.x).toBeCloseTo(5);
  });
});
