import { TRACKS, getTrackGeometry, type TrackDef } from '@racer/shared';

export type Difficulty = TrackDef['difficulty'];
export type MenuTrack = {
  id: string; name: string; difficulty: Difficulty; laps: number; lengthM?: number;
  /** Centreline control points from the shared TrackDef ([x,z] tuples or {x,z}/{x,y,z} objects). */
  controlPoints?: unknown;
};

type P = [number, number];

// Approximate outline used only if a TrackDef ever ships without control points.
const FALLBACK_SHAPE: P[] = [[0, 0], [5, -1.2], [10, -0.6], [13, 2], [12.4, 5.6], [9, 7.4], [5.5, 6.2], [2.4, 7.6], [-0.8, 6.4], [-2, 3]];

const lengthOf = (id: string): number | undefined => {
  try { return getTrackGeometry(id).lengthM; } catch { return undefined; }
};

export const MENU_TRACKS: MenuTrack[] = TRACKS.map((t) => ({
  id: t.id, name: t.name, difficulty: t.difficulty, laps: t.laps, controlPoints: t.controlPoints, lengthM: lengthOf(t.id),
}));

function toPoints(raw: unknown): P[] | null {
  if (!Array.isArray(raw) || raw.length < 3) return null;
  const out: P[] = [];
  for (const p of raw) {
    if (Array.isArray(p) && p.length >= 2) {
      const [x, a, b] = p as number[];
      out.push([x, -(p.length >= 3 ? b : a)]);
    } else if (p && typeof p === 'object') {
      const o = p as { x?: number; y?: number; z?: number };
      out.push([o.x ?? 0, -(o.z ?? o.y ?? 0)]);
    } else return null;
  }
  return out.every(([x, z]) => Number.isFinite(x) && Number.isFinite(z)) ? out : null;
}

/** Closed Catmull-Rom path through the points, fitted into a w x h box with padding. */
export function trackPath(t: MenuTrack, w: number, h: number, pad: number): { d: string; start: P; dir: P } {
  const pts = toPoints(t.controlPoints) ?? FALLBACK_SHAPE;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of pts) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  const sx = maxX - minX || 1, sz = maxZ - minZ || 1;
  const k = Math.min((w - pad * 2) / sx, (h - pad * 2) / sz);
  const ox = (w - sx * k) / 2, oz = (h - sz * k) / 2;
  const q: P[] = pts.map(([x, z]) => [ox + (x - minX) * k, oz + (z - minZ) * k]);
  const n = q.length;
  const f = (v: number) => v.toFixed(1);
  let d = `M${f(q[0][0])},${f(q[0][1])}`;
  for (let i = 0; i < n; i++) {
    const p0 = q[(i - 1 + n) % n], p1 = q[i], p2 = q[(i + 1) % n], p3 = q[(i + 2) % n];
    const c1: P = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: P = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${f(c1[0])},${f(c1[1])} ${f(c2[0])},${f(c2[1])} ${f(p2[0])},${f(p2[1])}`;
  }
  const dx = q[1][0] - q[n - 1][0], dz = q[1][1] - q[n - 1][1];
  const len = Math.hypot(dx, dz) || 1;
  return { d: d + ' Z', start: q[0], dir: [dx / len, dz / len] };
}
