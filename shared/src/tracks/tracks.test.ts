import { describe, expect, it } from 'vitest';
import { TRACKS, getTrack, getTrackGeometry, minCornerRadius, minSelfClearance, DEFAULT_TRACK_ID } from './index';

const RANGES: Record<string, [number, number]> = {
  'cliffside-run': [700, 800],
  'palm-harbour': [900, 1000],
  'ridge-rally': [1100, 1300],
};

describe('track registry', () => {
  it('has the three tracks with unique ids and sane defs', () => {
    expect(TRACKS.map((t) => t.id)).toEqual(['cliffside-run', 'palm-harbour', 'ridge-rally']);
    expect(getTrack(DEFAULT_TRACK_ID)?.id).toBe('cliffside-run');
    expect(getTrack('nope')).toBeUndefined();
    expect(() => getTrackGeometry('nope')).toThrow();
    for (const t of TRACKS) {
      expect(t.laps).toBe(3);
      expect(t.wallHalf).toBeGreaterThan(t.roadHalf);
    }
    expect(TRACKS.map((t) => t.difficulty)).toEqual(['Easy', 'Medium', 'Hard']);
  });

  it('geometry is deterministic and cached', () => {
    const a = getTrackGeometry('palm-harbour');
    expect(getTrackGeometry('palm-harbour')).toBe(a);
  });
});

for (const def of TRACKS) {
  describe(`track ${def.id}`, () => {
    const g = getTrackGeometry(def.id);
    const P = g.points;

    it('has the intended lap length', () => {
      const [lo, hi] = RANGES[def.id];
      expect(g.lengthM).toBeGreaterThanOrEqual(lo);
      expect(g.lengthM).toBeLessThanOrEqual(hi);
    });

    it('is a closed loop with uniform spacing, starting at the origin with the start heading', () => {
      expect(P[0].x).toBeCloseTo(0, 6);
      expect(P[0].z).toBeCloseTo(0, 6);
      expect(P[0].h).toBeCloseTo(def.startHeading ?? 0, 6);
      for (let i = 0; i < P.length; i++) {
        const a = P[i], b = P[(i + 1) % P.length];
        const d = Math.hypot(b.x - a.x, b.z - a.z);
        expect(d).toBeGreaterThan(g.step * 0.97);
        expect(d).toBeLessThan(g.step * 1.01);
      }
      expect(g.points.length * g.step).toBeCloseTo(g.lengthM, 6);
      expect(g.wrapS(g.lengthM + 5)).toBeCloseTo(5, 6);
      expect(g.wrapS(-5)).toBeCloseTo(g.lengthM - 5, 6);
      expect(g.forwardDist(g.lengthM - 10, 10)).toBeCloseTo(20, 6);
    });

    it('project() round-trips points offset from the centreline', () => {
      for (let s = 0.7; s < g.lengthM; s += 13.3) {
        const p = g.at(s);
        for (const lat of [-def.wallHalf, -3, 0, 2.5, def.wallHalf]) {
          const x = p.x + Math.cos(p.h) * lat, z = p.z - Math.sin(p.h) * lat;
          const pr = g.project(x, z);
          const ds = Math.abs(((pr.s - s + g.lengthM * 1.5) % g.lengthM) - g.lengthM / 2);
          expect(ds).toBeLessThan(0.6);
          expect(pr.lateral).toBeCloseTo(lat, 0);
          expect(Math.hypot(pr.normal.x, pr.normal.z)).toBeCloseTo(1, 6);
        }
      }
    });

    it('has 10-14 ordered checkpoints, the first on the start line', () => {
      expect(g.checkpointS.length).toBeGreaterThanOrEqual(10);
      expect(g.checkpointS.length).toBeLessThanOrEqual(14);
      expect(g.checkpointS[0]).toBe(0);
      for (let i = 1; i < g.checkpointS.length; i++) expect(g.checkpointS[i]).toBeGreaterThan(g.checkpointS[i - 1]);
      expect(g.checkpointS[g.checkpointS.length - 1]).toBeLessThan(g.lengthM);
      for (const c of g.checkpoints) expect(g.project(c.x, c.z).dist).toBeLessThan(0.05);
    });

    it('has no corner tighter than 25 m', () => {
      expect(minCornerRadius(g)).toBeGreaterThanOrEqual(25);
    });

    it('does not come within 2*wallHalf of itself', () => {
      // points further apart along the lap than a half-turn of the walls must keep the walls apart
      expect(minSelfClearance(g, Math.PI * def.wallHalf)).toBeGreaterThanOrEqual(2 * def.wallHalf);
    });
  });
}
