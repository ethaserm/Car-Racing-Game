import type { Projection, TrackDef, TrackGeometry, TrackPoint } from './types';

/** Target spacing of resampled centreline points (m). */
export const TRACK_STEP = 2;
const SPLINE_SUB = 48; // dense samples per control-point span before arc-length resampling

export const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

/** Centripetal Catmull-Rom through a closed list of points, densely sampled. */
function splineLoop(cp: ReadonlyArray<readonly [number, number]>): { x: number; z: number }[] {
  const n = cp.length;
  if (n < 4) throw new Error('track needs at least 4 control points');
  const out: { x: number; z: number }[] = [];
  const P = (i: number) => cp[((i % n) + n) % n];
  for (let i = 0; i < n; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    const tj = (a: readonly [number, number], b: readonly [number, number]) => Math.max(1e-6, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
    const t0 = 0, t1 = t0 + tj(p0, p1), t2 = t1 + tj(p1, p2), t3 = t2 + tj(p2, p3);
    for (let k = 0; k < SPLINE_SUB; k++) {
      const t = t1 + ((t2 - t1) * k) / SPLINE_SUB;
      const lerp = (a: readonly [number, number] | number[], b: readonly [number, number] | number[], ta: number, tb: number) => {
        const u = (t - ta) / (tb - ta);
        return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
      };
      const A1 = lerp(p0, p1, t0, t1), A2 = lerp(p1, p2, t1, t2), A3 = lerp(p2, p3, t2, t3);
      const B1 = lerp(A1, A2, t0, t2), B2 = lerp(A2, A3, t1, t3);
      const C = lerp(B1, B2, t1, t2);
      out.push({ x: C[0], z: C[1] });
    }
  }
  return out;
}

export function defaultCheckpointCount(lengthM: number): number {
  return Math.max(10, Math.min(14, Math.round(lengthM / 75)));
}

/** Uniform arc-length resampling of a closed polyline into `n` points. */
function resampleLoop(raw: { x: number; z: number }[], n: number): { pts: { x: number; z: number }[]; total: number } {
  const M = raw.length;
  const cum = [0];
  for (let i = 1; i <= M; i++) {
    const a = raw[i - 1], b = raw[i % M];
    cum.push(cum[i - 1] + Math.hypot(b.x - a.x, b.z - a.z));
  }
  const total = cum[M];
  const pts: { x: number; z: number }[] = [];
  let j = 0;
  for (let i = 0; i < n; i++) {
    const target = (i * total) / n;
    while (cum[j + 1] < target) j++;
    const f = (target - cum[j]) / (cum[j + 1] - cum[j] || 1);
    const a = raw[j], b = raw[(j + 1) % M];
    pts.push({ x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f });
  }
  return { pts, total };
}

/**
 * Catmull-Rom curvature peaks at its control points; a few box-filter passes over a 1 m resampling even the
 * corners out (radius varies smoothly through each bend) while keeping the overall layout.
 */
function smoothLoop(pts: { x: number; z: number }[], halfWin: number, passes: number): { x: number; z: number }[] {
  const n = pts.length;
  let cur = pts;
  for (let p = 0; p < passes; p++) {
    const next: { x: number; z: number }[] = [];
    for (let i = 0; i < n; i++) {
      let sx = 0, sz = 0;
      for (let k = -halfWin; k <= halfWin; k++) { const q = cur[(i + k + n) % n]; sx += q.x; sz += q.z; }
      next.push({ x: sx / (2 * halfWin + 1), z: sz / (2 * halfWin + 1) });
    }
    cur = next;
  }
  return cur;
}

export function buildTrackGeometry(def: TrackDef): TrackGeometry {
  const spline = splineLoop(def.controlPoints);
  const fine = resampleLoop(spline, Math.round(resampleLoop(spline, spline.length).total));
  const raw = smoothLoop(fine.pts, 8, 3);
  const M = raw.length;
  const cum = [0];
  for (let i = 1; i <= M; i++) {
    const a = raw[i - 1], b = raw[i % M];
    cum.push(cum[i - 1] + Math.hypot(b.x - a.x, b.z - a.z));
  }
  const total = cum[M];
  const N = Math.max(8, Math.round(total / TRACK_STEP));
  const step = total / N;
  const pts: { x: number; z: number }[] = [];
  let j = 0;
  for (let i = 0; i < N; i++) {
    const target = i * step;
    while (cum[j + 1] < target) j++;
    const f = (target - cum[j]) / (cum[j + 1] - cum[j] || 1);
    const a = raw[j], b = raw[(j + 1) % M];
    pts.push({ x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f });
  }
  const hs = pts.map((_, i) => {
    const a = pts[(i - 1 + N) % N], b = pts[(i + 1) % N];
    return Math.atan2(b.x - a.x, b.z - a.z);
  });
  // normalise: start at the origin, start heading = def.startHeading
  const rot = (def.startHeading ?? 0) - hs[0];
  const c = Math.cos(rot), sn = Math.sin(rot);
  const o = pts[0];
  const points: TrackPoint[] = pts.map((p, i) => {
    const dx = p.x - o.x, dz = p.z - o.z;
    return { x: dx * c + dz * sn, z: -dx * sn + dz * c, h: Math.atan2(Math.sin(hs[i] + rot), Math.cos(hs[i] + rot)), s: i * step };
  });

  const lengthM = N * step;
  const wrapS = (s: number) => ((s % lengthM) + lengthM) % lengthM;
  const forwardDist = (s: number, target: number) => wrapS(target - s);

  const at = (s: number): TrackPoint => {
    s = wrapS(s);
    const f = s / step;
    const i = Math.floor(f) % N, t = f - Math.floor(f);
    const a = points[i], b = points[(i + 1) % N];
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, h: a.h + angDiff(b.h, a.h) * t, s };
  };

  // flat coordinate arrays for the brute-force nearest-point scan (N <= ~700, cheap at 60 Hz)
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of points) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
  const xs = new Float64Array(N), zs = new Float64Array(N);
  for (let i = 0; i < N; i++) { xs[i] = points[i].x; zs[i] = points[i].z; }

  const project = (x: number, z: number): Projection => {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < N; i++) {
      const d = (xs[i] - x) ** 2 + (zs[i] - z) ** 2;
      if (d < bd) { bd = d; bi = i; }
    }
    let bestS = points[bi].s, best = Infinity;
    for (const k of [(bi - 1 + N) % N, bi]) {
      const a = points[k], b = points[(k + 1) % N];
      const ex = b.x - a.x, ez = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez)));
      const d = (a.x + ex * t - x) ** 2 + (a.z + ez * t - z) ** 2;
      if (d < best) { best = d; bestS = wrapS(a.s + t * step); }
    }
    const p = at(bestS);
    const nx = Math.cos(p.h), nz = -Math.sin(p.h);
    return { s: bestS, lateral: (x - p.x) * nx + (z - p.z) * nz, normal: { x: nx, z: nz }, nx, nz, dist: Math.sqrt(best) };
  };

  const nCp = def.checkpointCount ?? defaultCheckpointCount(lengthM);
  const checkpointS = Array.from({ length: nCp }, (_, i) => (i * lengthM) / nCp);
  const checkpoints = checkpointS.map(at);

  return {
    def, lengthM, step, points, checkpointS, checkpoints,
    bounds: { minX, maxX, minZ, maxZ },
    wrapS, forwardDist, at, project,
  };
}

/** Signed curvature (1/m) at each centreline point, measured over +/- `win` samples. */
export function curvature(g: TrackGeometry, win = 3): number[] {
  const P = g.points, N = P.length;
  return P.map((_, i) => angDiff(P[(i + win) % N].h, P[(i - win + N) % N].h) / (2 * win * g.step));
}

/** Smallest turning radius along the centreline (m). */
export function minCornerRadius(g: TrackGeometry, win = 3): number {
  return 1 / Math.max(1e-9, ...curvature(g, win).map(Math.abs));
}

/**
 * Smallest centreline-to-centreline distance between points that are more than `minArc` apart along the lap
 * (i.e. how close two different parts of the circuit come to each other).
 */
export function minSelfClearance(g: TrackGeometry, minArc: number): number {
  const P = g.points, N = P.length, L = g.lengthM;
  let best = Infinity;
  for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
    const arc = Math.min(P[j].s - P[i].s, L - (P[j].s - P[i].s));
    if (arc <= minArc) continue;
    const d = Math.hypot(P[i].x - P[j].x, P[i].z - P[j].z);
    if (d < best) best = d;
  }
  return best;
}
