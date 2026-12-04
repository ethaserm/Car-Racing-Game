// Closed-loop circuit centreline (~750 m). Heading convention: 0 = +z, forward = (sin h, cos h).
// Right-hand perpendicular of the centreline is (cos h, -sin h).
export const ROAD_LENGTH = 750;     // length of one lap (m)
export const ROAD_WIDTH = 12;
export const WALL_HALF = 10;        // barrier distance from centreline (m)
export const STEP = 2;
export const N_CHECKPOINTS = 10;
export const LAPS = 3;

export interface TrackPoint { x: number; z: number; h: number; s: number }

const N = Math.round(ROAD_LENGTH / STEP);

export const track: TrackPoint[] = (() => {
  // Dense wobbly ellipse-like closed curve, resampled to uniform arc length.
  const M = 6000;
  const raw: { x: number; z: number }[] = [];
  for (let i = 0; i < M; i++) {
    const t = (i / M) * Math.PI * 2;
    const r = 1 + 0.2 * Math.cos(2 * t) + 0.1 * Math.sin(3 * t + 0.5) + 0.04 * Math.cos(5 * t + 1);
    raw.push({ x: r * Math.cos(t), z: r * Math.sin(t) });
  }
  const cum = [0];
  for (let i = 1; i <= M; i++) {
    const a = raw[i - 1], b = raw[i % M];
    cum.push(cum[i - 1] + Math.hypot(b.x - a.x, b.z - a.z));
  }
  const total = cum[M];
  const k = ROAD_LENGTH / total;
  const pts: { x: number; z: number }[] = [];
  let j = 0;
  for (let i = 0; i < N; i++) {
    const target = (i * STEP) / k;
    while (cum[j + 1] < target) j++;
    const f = (target - cum[j]) / (cum[j + 1] - cum[j]);
    const a = raw[j], b = raw[(j + 1) % M];
    pts.push({ x: (a.x + (b.x - a.x) * f) * k, z: (a.z + (b.z - a.z) * f) * k });
  }
  // headings from central differences
  const hs = pts.map((_, i) => {
    const a = pts[(i - 1 + N) % N], b = pts[(i + 1) % N];
    return Math.atan2(b.x - a.x, b.z - a.z);
  });
  // rotate so point 0 is the origin heading +z
  const rot = -hs[0];
  const c = Math.cos(rot), s = Math.sin(rot);
  // heading h rotates by +rot; point rotation about y consistent with forward=(sin h, cos h)
  const o = pts[0];
  return pts.map((p, i): TrackPoint => {
    const dx = p.x - o.x, dz = p.z - o.z;
    // rotate vector so that direction angle atan2(x,z) increases by rot
    return { x: dx * c + dz * s, z: -dx * s + dz * c, h: hs[i] + rot, s: i * STEP };
  });
})();

const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
export const wrapS = (s: number) => ((s % ROAD_LENGTH) + ROAD_LENGTH) % ROAD_LENGTH;

export function trackAt(s: number): TrackPoint {
  s = wrapS(s);
  const f = s / STEP;
  const i = Math.floor(f) % N, t = f - Math.floor(f);
  const a = track[i], b = track[(i + 1) % N];
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, h: a.h + angDiff(b.h, a.h) * t, s };
}

export interface Projection { s: number; lateral: number; nx: number; nz: number; dist: number }

/** Project a world point onto the centreline. lateral > 0 means right of the centreline; (nx,nz) points that way. */
export function project(x: number, z: number): Projection {
  let bi = 0, bd = Infinity;
  for (let i = 0; i < N; i++) {
    const p = track[i];
    const d = (p.x - x) ** 2 + (p.z - z) ** 2;
    if (d < bd) { bd = d; bi = i; }
  }
  let bestS = track[bi].s, best = Infinity;
  for (const j of [(bi - 1 + N) % N, bi]) {
    const a = track[j], b = track[(j + 1) % N];
    const ex = b.x - a.x, ez = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez)));
    const d = (a.x + ex * t - x) ** 2 + (a.z + ez * t - z) ** 2;
    if (d < best) { best = d; bestS = wrapS(a.s + t * STEP); }
  }
  const p = trackAt(bestS);
  const nx = Math.cos(p.h), nz = -Math.sin(p.h);
  return { s: bestS, lateral: (x - p.x) * nx + (z - p.z) * nz, nx, nz, dist: Math.sqrt(best) };
}

/** Checkpoint arc positions; index 0 is the start/finish line. */
export const checkpointS: number[] = Array.from({ length: N_CHECKPOINTS }, (_, i) => (i * ROAD_LENGTH) / N_CHECKPOINTS);

/** Forward distance along the lap from s to target (0..ROAD_LENGTH). */
export const forwardDist = (s: number, target: number) => wrapS(target - s);
