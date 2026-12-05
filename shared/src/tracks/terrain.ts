import { SURFACE_KINDS } from './routeTypes';
import type { Capsule, RouteGate, RouteMapDef, Surface } from './routeTypes';

/** Heightfield cell size (m) used by the sim, the server and (resampled) the client mesh. */
export const TERRAIN_CELL = 2;
/** Spacing of the resampled road centreline (m). */
export const ROAD_STEP = 2;
/** Road edge blend distance beyond roadHalf (m): terrain fades into the road height over this band. */
const ROAD_BLEND = 12;

// ============================================================================ deterministic noise
/** 32-bit integer hash -> [0, 1). Uses Math.imul only, so results are identical on every JS engine. */
function hash2(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul(seed | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = Math.imul(h ^ (h >>> 16), 2246822519);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise in [0, 1). */
export function valueNoise(x: number, z: number, seed: number): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, seed), b = hash2(ix + 1, iz, seed), c = hash2(ix, iz + 1, seed), d = hash2(ix + 1, iz + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** Fractal value noise in [0, 1). */
export function fbm(x: number, z: number, seed: number, octaves = 4): number {
  let s = 0, amp = 0.5, norm = 0;
  for (let i = 0; i < octaves; i++) {
    s += valueNoise(x, z, seed + i * 1013) * amp;
    norm += amp; amp *= 0.5; x *= 2.03; z *= 2.03;
  }
  return s / norm;
}

/** mulberry32 PRNG: deterministic stream of [0, 1) from a 32-bit seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Distance from (x, z) to a capsule's core segment (subtract r for the signed distance to its surface). */
export function capsuleDist(c: Capsule, x: number, z: number): number {
  const ex = c.x1 - c.x0, ez = c.z1 - c.z0;
  const L2 = ex * ex + ez * ez;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - c.x0) * ex + (z - c.z0) * ez) / L2)) : 0;
  return Math.hypot(x - (c.x0 + ex * t), z - (c.z0 + ez * t));
}

// ============================================================================ road spline
export interface RoadSample { x: number; z: number; y: number; h: number; s: number }

/** Open centripetal Catmull-Rom through the control points, resampled to uniform ROAD_STEP spacing. */
export function roadPolyline(cp: ReadonlyArray<readonly [number, number]>): { x: number; z: number }[] {
  const n = cp.length;
  if (n < 2) throw new Error('road needs at least 2 control points');
  const P = (i: number): readonly [number, number] => {
    if (i < 0) return [2 * cp[0][0] - cp[1][0], 2 * cp[0][1] - cp[1][1]];
    if (i >= n) return [2 * cp[n - 1][0] - cp[n - 2][0], 2 * cp[n - 1][1] - cp[n - 2][1]];
    return cp[i];
  };
  const dense: { x: number; z: number }[] = [];
  const SUB = 40;
  for (let i = 0; i < n - 1; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    const tj = (a: readonly [number, number], b: readonly [number, number]) => Math.max(1e-6, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
    const t0 = 0, t1 = t0 + tj(p0, p1), t2 = t1 + tj(p1, p2), t3 = t2 + tj(p2, p3);
    const last = i === n - 2;
    for (let k = 0; k < SUB + (last ? 1 : 0); k++) {
      const t = t1 + ((t2 - t1) * k) / SUB;
      const L = (a: readonly number[], b: readonly number[], ta: number, tb: number) => {
        const u = (t - ta) / (tb - ta);
        return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
      };
      const A1 = L(p0, p1, t0, t1), A2 = L(p1, p2, t1, t2), A3 = L(p2, p3, t2, t3);
      const B1 = L(A1, A2, t0, t2), B2 = L(A2, A3, t1, t3);
      const C = L(B1, B2, t1, t2);
      dense.push({ x: C[0], z: C[1] });
    }
  }
  const cum = [0];
  for (let i = 1; i < dense.length; i++) cum.push(cum[i - 1] + Math.hypot(dense[i].x - dense[i - 1].x, dense[i].z - dense[i - 1].z));
  const total = cum[cum.length - 1];
  const N = Math.max(2, Math.round(total / ROAD_STEP));
  const out: { x: number; z: number }[] = [];
  let j = 0;
  for (let i = 0; i <= N; i++) {
    const target = (i * total) / N;
    while (j < dense.length - 2 && cum[j + 1] < target) j++;
    const f = (target - cum[j]) / (cum[j + 1] - cum[j] || 1);
    out.push({ x: dense[j].x + (dense[j + 1].x - dense[j].x) * f, z: dense[j].z + (dense[j + 1].z - dense[j].z) * f });
  }
  return out;
}

// ============================================================================ terrain
export interface SpawnPose { x: number; y: number; z: number; heading: number }

export interface RouteTerrain {
  readonly def: RouteMapDef;
  readonly cell: number;
  /** Grid origin and size: vertex (i, j) sits at (x0 + i*cell, z0 + j*cell). */
  readonly x0: number; readonly z0: number; readonly nx: number; readonly nz: number;
  /** Heightfield without ramps (row-major, j * nx + i). */
  readonly heights: Float32Array;
  /** Surface code per vertex (index into SURFACE_KINDS). */
  readonly surf: Uint8Array;
  /** Distance to the road centreline per vertex (clamped to roadHalf + blend band). */
  readonly roadDist: Float32Array;
  readonly road: readonly RoadSample[];
  readonly roadLength: number;
  /** Anything below this height is a fall (chasm). */
  readonly killY: number;
  /** Ground height including ramps. */
  groundAt(x: number, z: number): number;
  /** Heightfield only (no ramps). */
  terrainAt(x: number, z: number): number;
  /** Height added by ramps at (x, z) (0 when not on a ramp). */
  rampAt(x: number, z: number): number;
  surfaceAt(x: number, z: number): Surface;
  /** True where the terrain lies below the water surface. */
  isWater(x: number, z: number): boolean;
  roadDistAt(x: number, z: number): number;
  /** Pose to (re)spawn at gate `i`: centre of the gate, on the ground, facing through it. */
  spawnAt(i: number): SpawnPose;
}

function rampHeight(def: RouteMapDef, x: number, z: number): number {
  let best = 0;
  for (const r of def.ramps) {
    const s = Math.sin(r.heading), c = Math.cos(r.heading);
    const dx = x - r.x, dz = z - r.z;
    const u = dx * s + dz * c, v = dx * c - dz * s;
    if (u > 0 || u < -r.length || Math.abs(v) > r.width / 2) continue;
    const h = (r.height * (u + r.length)) / r.length;
    if (h > best) best = h;
  }
  return best;
}

/** Terrain height from noise + features, before the road is cut in. */
function featureHeight(def: RouteMapDef, x: number, z: number): number {
  const seed = def.seed | 0;
  let h = def.relief * (fbm(x / 170, z / 170, seed, 4) * 0.8 + valueNoise(x / 31, z / 31, seed + 77) * 0.2);
  for (const hl of def.hills) {
    const t = Math.hypot(x - hl.x, z - hl.z) / hl.radius;
    if (t < 1) { const k = 1 - t * t; h += hl.height * k * k * (0.95 + 0.1 * valueNoise(x / 40, z / 40, seed + 5)); }
  }
  for (const m of def.mesas) {
    const s = Math.sin(m.heading), c = Math.cos(m.heading);
    const dx = x - m.x, dz = z - m.z;
    const u = dx * s + dz * c, v = dx * c - dz * s;
    const half = m.top / 2;
    let along = 0;
    if (u >= -half && u <= half) along = 1;
    else if (u < -half && u > -half - m.approach) along = ss(-half - m.approach, -half, u);
    else if (u > half && u < half + 1.5) along = 1 - (u - half) / 1.5;
    const lat = 1 - ss(m.halfWidth - 1, m.halfWidth + 1.5, Math.abs(v));
    if (along > 0 && lat > 0) h = Math.max(h, h * 0.3 + m.height * along * lat);
  }
  for (const lk of def.lakes) {
    const d = capsuleDist(lk, x, z) - lk.r;
    if (d < 40) {
      // a level shore just above the water (so ramp run-ups stay flat right up to the bank), then a short bank
      h = h + (def.waterY + 0.6 - h) * ss(40, 20, d);
      if (d < 3) {
        const floor = def.waterY - 3 - 2 * ss(0, -lk.r, d);
        h = h + (floor - h) * ss(3, -1.5, d);
      }
    }
  }
  for (const ch of def.chasms) {
    const d = capsuleDist(ch, x, z) - ch.r;
    if (d < 1) h = h + (def.waterY - ch.depth - h) * ss(1, -1, d);
  }
  // sheer mountains outside the bounds
  const b = def.bounds;
  const out = Math.max(b.minX - x, x - b.maxX, b.minZ - z, z - b.maxZ);
  if (out > -2) h += Math.max(0, out + 2) * 3 + ss(-2, 10, out) * (20 + 70 * fbm(x / 90, z / 90, seed + 9, 3));
  return h;
}

/** Build (deterministically) the heightfield, surface grid and road for a route map. ~0.1-0.3 s for a big map. */
export function buildRouteTerrain(def: RouteMapDef): RouteTerrain {
  const cell = TERRAIN_CELL;
  const pad = 60;
  const x0 = Math.floor((def.bounds.minX - pad) / cell) * cell, z0 = Math.floor((def.bounds.minZ - pad) / cell) * cell;
  const nx = Math.ceil((def.bounds.maxX + pad - x0) / cell) + 1, nz = Math.ceil((def.bounds.maxZ + pad - z0) / cell) + 1;
  const N = nx * nz;

  // road centreline with a smoothed height profile
  const line = roadPolyline(def.road);
  const RN = line.length;
  const raw = line.map((p) => Math.max(featureHeight(def, p.x, p.z), def.waterY + 1.2));
  let prof = raw;
  for (let pass = 0; pass < 3; pass++) {
    const W = 10;
    const next = new Array<number>(RN);
    for (let i = 0; i < RN; i++) {
      let s = 0, n = 0;
      for (let k = -W; k <= W; k++) { const q = Math.min(RN - 1, Math.max(0, i + k)); s += prof[q]; n++; }
      next[i] = s / n;
    }
    prof = next;
  }
  const road: RoadSample[] = line.map((p, i) => {
    const a = line[Math.max(0, i - 1)], b = line[Math.min(RN - 1, i + 1)];
    return { x: p.x, z: p.z, y: Math.max(prof[i], def.waterY + 1.2), h: Math.atan2(b.x - a.x, b.z - a.z), s: i * ROAD_STEP };
  });
  const roadLength = (RN - 1) * ROAD_STEP;

  // stamp the road distance + nearest road height into the grid
  const R = def.roadHalf + ROAD_BLEND + cell;
  const roadDist = new Float32Array(N).fill(R);
  const roadY = new Float32Array(N);
  for (const p of road) {
    const i0 = Math.max(0, Math.floor((p.x - R - x0) / cell)), i1 = Math.min(nx - 1, Math.ceil((p.x + R - x0) / cell));
    const j0 = Math.max(0, Math.floor((p.z - R - z0) / cell)), j1 = Math.min(nz - 1, Math.ceil((p.z + R - z0) / cell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = Math.hypot(x0 + i * cell - p.x, z0 + j * cell - p.z);
      const o = j * nx + i;
      if (d < roadDist[o]) { roadDist[o] = d; roadY[o] = p.y; }
    }
  }

  const heights = new Float32Array(N);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const o = j * nx + i;
    let h = featureHeight(def, x0 + i * cell, z0 + j * cell);
    const d = roadDist[o];
    if (d < def.roadHalf + ROAD_BLEND) h = roadY[o] + (h - roadY[o]) * ss(def.roadHalf + 0.5, def.roadHalf + ROAD_BLEND, d);
    heights[o] = h;
  }

  const code = (s: Surface) => SURFACE_KINDS.indexOf(s);
  const base: Surface = def.biome === 'snow' ? 'snow' : def.biome === 'desert' ? 'sand' : 'grass';
  const surf = new Uint8Array(N);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const o = j * nx + i, x = x0 + i * cell, z = z0 + j * cell, h = heights[o];
    let s: Surface = base;
    if (roadDist[o] <= def.roadHalf) s = 'road';
    else if (h < def.waterY && !def.chasms.some((ch) => capsuleDist(ch, x, z) <= ch.r + 1.5)) s = 'water';
    else {
      for (const zn of def.zones) if (capsuleDist(zn, x, z) <= zn.r) s = zn.surface;
      const hx = heights[o + (i < nx - 1 ? 1 : 0)] - heights[o - (i > 0 ? 1 : 0)];
      const hz = heights[o + (j < nz - 1 ? nx : 0)] - heights[o - (j > 0 ? nx : 0)];
      if (Math.hypot(hx, hz) / (2 * cell) > 0.75) s = 'rock';
    }
    surf[o] = code(s);
  }

  const sample = (arr: Float32Array, x: number, z: number): number => {
    let fx = (x - x0) / cell, fz = (z - z0) / cell;
    fx = Math.min(nx - 1.000001, Math.max(0, fx)); fz = Math.min(nz - 1.000001, Math.max(0, fz));
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, o = j * nx + i;
    const a = arr[o], b = arr[o + 1], c = arr[o + nx], d = arr[o + nx + 1];
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const terrainAt = (x: number, z: number) => sample(heights, x, z);
  const rampAt = (x: number, z: number) => rampHeight(def, x, z);
  const groundAt = (x: number, z: number) => terrainAt(x, z) + rampAt(x, z);
  const surfaceAt = (x: number, z: number): Surface => {
    if (rampAt(x, z) > 0) return 'fast';
    const i = Math.round(Math.min(nx - 1, Math.max(0, (x - x0) / cell)));
    const j = Math.round(Math.min(nz - 1, Math.max(0, (z - z0) / cell)));
    return SURFACE_KINDS[surf[j * nx + i]];
  };
  const isWater = (x: number, z: number) => groundAt(x, z) < def.waterY && surfaceAt(x, z) === 'water';
  const gates = def.gates;
  const spawnAt = (i: number): SpawnPose => {
    const g: RouteGate = gates[Math.max(0, Math.min(gates.length - 1, i))];
    return { x: g.x, z: g.z, y: groundAt(g.x, g.z), heading: g.heading };
  };
  return {
    def, cell, x0, z0, nx, nz, heights, surf, roadDist, road, roadLength,
    killY: def.waterY - 4,
    groundAt, terrainAt, rampAt, surfaceAt, isWater, roadDistAt: (x, z) => sample(roadDist, x, z), spawnAt,
  };
}
