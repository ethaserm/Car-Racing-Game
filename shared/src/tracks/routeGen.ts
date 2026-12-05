import type { TrackDifficulty } from './types';
import type {
  Biome, RouteChasm, RouteGate, RouteHill, RouteLake, RouteMapDef, RouteMesa, RouteRamp, RouteZone,
} from './routeTypes';
import { BIOMES } from './routeTypes';
import { mulberry32 } from './terrain';

type Obstacle = 'hill' | 'chasm' | 'mesa' | 'lake' | 'rough';

const BIOME_NAMES: Record<Biome, string> = { golden: 'Golden Hour', coast: 'Sunny Coast', snow: 'Snow Peaks', desert: 'Dust Bowl' };
const BIOME_RELIEF: Record<Biome, number> = { golden: 7, coast: 5, snow: 10, desert: 5 };
const DIFF_CODE: Record<TrackDifficulty, string> = { Easy: 'e', Medium: 'm', Hard: 'h' };
const CODE_DIFF: Record<string, TrackDifficulty> = { e: 'Easy', m: 'Medium', h: 'Hard' };

/** Id of a generated map: `gen-<biome>-<seed>-<e|m|h>` (fits the server's [a-z0-9-]{1,32} id rule). */
export function generatedMapId(seed: number, biome: Biome, difficulty: TrackDifficulty): string {
  return `gen-${biome}-${seed >>> 0}-${DIFF_CODE[difficulty]}`;
}

/** Parse a generated-map id; null if it is not one. */
export function parseGeneratedMapId(id: string): { seed: number; biome: Biome; difficulty: TrackDifficulty } | null {
  const m = /^gen-([a-z]+)-(\d{1,10})-([emh])$/.exec(id);
  if (!m) return null;
  const biome = m[1] as Biome;
  const seed = Number(m[2]);
  if (!BIOMES.includes(biome) || !(seed >= 0 && seed <= 0xffffffff)) return null;
  return { seed, biome, difficulty: CODE_DIFF[m[3]] };
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** One gate-to-gate segment of an authored route: which obstacle blocks the straight line and its sizes. */
export type SegmentSpec =
  | { kind: 'hill'; side: 1 | -1; radius: number; height: number }
  | { kind: 'mesa'; side: 1 | -1; halfWidth: number; approach: number; top: number; height: number }
  | { kind: 'chasm'; side: 1 | -1; half: number; reach: number; depth: number; rampHeight: number }
  | { kind: 'lake'; side: 1 | -1; half: number; reach: number; rampHeight: number }
  | { kind: 'rough'; side: 1 | -1; radius: number; laneOffset: number }
  | { kind: 'open'; side: 1 | -1; bulge: number };

export interface RouteAuthoring {
  id: string; name: string; seed: number; biome: Biome; difficulty: TrackDifficulty;
  /** Gate centres in driving order; [0] is the start line, the last is the finish. */
  points: readonly (readonly [number, number])[];
  /** One spec per gap between consecutive points. */
  segments: readonly SegmentSpec[];
  gateHalfWidth: number;
  roadHalf?: number;
  relief?: number;
  /** Extra free-standing features (scenery hills, bonus ramps, zones). */
  extra?: Partial<Pick<RouteMapDef, 'hills' | 'ramps' | 'zones'>>;
  medalsMs?: readonly [number, number, number];
}

/**
 * Turn gate points + per-segment obstacle specs into a full RouteMapDef: obstacles sit on the straight line
 * between gates (the fast line), the road bulges around them to one side, ramps and fast run-ups are added
 * in front of chasms and lakes. Used by the generator and for hand-tuned maps.
 */
export function authorRoute(a: RouteAuthoring): RouteMapDef {
  const pts = a.points;
  const nGates = pts.length;
  const hills: RouteHill[] = [], mesas: RouteMesa[] = [], chasms: RouteChasm[] = [], lakes: RouteLake[] = [];
  const ramps: RouteRamp[] = [], zones: RouteZone[] = [];
  const road: [number, number][] = [];
  const axisHeading = (i: number) => Math.atan2(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);

  // run-up before the start
  const h0 = axisHeading(0);
  road.push([r1(pts[0][0] - Math.sin(h0) * 40), r1(pts[0][1] - Math.cos(h0) * 40)]);
  road.push([pts[0][0], pts[0][1]]);

  for (let i = 0; i < nGates - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const L = Math.hypot(bx - ax, bz - az);
    const ux = (bx - ax) / L, uz = (bz - az) / L;
    const nx = uz, nz = -ux; // right-hand normal
    const h = Math.atan2(ux, uz);
    const mx = (ax + bx) / 2, mz = (az + bz) / 2;
    const sp = a.segments[i];
    const at = (f: number, off: number): [number, number] => [r1(ax + ux * L * f + nx * off), r1(az + uz * L * f + nz * off)];
    let detour: number;
    switch (sp.kind) {
      case 'hill':
        // keep the steepest flank (~1.54 * height / radius) well under MAX_DRIVE_GRADE: hills are driven over, not walls
        hills.push({ x: r1(mx), z: r1(mz), radius: r1(sp.radius), height: r1(Math.min(sp.height, sp.radius * 0.42)) });
        detour = sp.radius + 30;
        break;
      case 'mesa': {
        const startU = 30, cliffU = L - 45;
        const scale = Math.min(1, (cliffU - startU) / (sp.approach + sp.top));
        const ap = sp.approach * scale, tp = sp.top * scale;
        const cu = cliffU - tp / 2;
        mesas.push({ x: r1(ax + ux * cu), z: r1(az + uz * cu), heading: h, halfWidth: r1(sp.halfWidth), approach: r1(ap), top: r1(tp), height: r1(sp.height) });
        detour = sp.halfWidth + 34;
        break;
      }
      case 'chasm':
      case 'lake': {
        const cap = { x0: r1(mx - nx * sp.reach), z0: r1(mz - nz * sp.reach), x1: r1(mx + nx * sp.reach), z1: r1(mz + nz * sp.reach), r: r1(sp.half) };
        if (sp.kind === 'lake') lakes.push(cap); else chasms.push({ ...cap, depth: r1(sp.depth) });
        const lip = sp.half + 3;
        ramps.push({ x: r1(mx - ux * lip), z: r1(mz - uz * lip), heading: h, length: 16, width: 12, height: r1(sp.rampHeight) });
        zones.push({ x0: r1(ax + ux * 25), z0: r1(az + uz * 25), x1: r1(mx - ux * (lip + 4)), z1: r1(mz - uz * (lip + 4)), r: 6, surface: 'fast' });
        detour = sp.reach + sp.half + 22;
        break;
      }
      case 'rough':
        zones.push({ x0: r1(mx - ux * 40), z0: r1(mz - uz * 40), x1: r1(mx + ux * 40), z1: r1(mz + uz * 40), r: r1(sp.radius), surface: 'rough' });
        zones.push({
          x0: r1(ax + ux * 20 + nx * sp.laneOffset), z0: r1(az + uz * 20 + nz * sp.laneOffset),
          x1: r1(bx - ux * 20 + nx * sp.laneOffset), z1: r1(bz - uz * 20 + nz * sp.laneOffset), r: 3.5, surface: 'fast',
        });
        detour = sp.radius + 26;
        break;
      case 'open':
        detour = sp.bulge;
        break;
    }
    road.push(at(0.22, sp.side * detour * 0.72), at(0.5, sp.side * detour), at(0.78, sp.side * detour * 0.72), [bx, bz]);
  }
  const hl = axisHeading(nGates - 2);
  const [fx, fz] = pts[nGates - 1];
  road.push([r1(fx + Math.sin(hl) * 60), r1(fz + Math.cos(hl) * 60)]);

  // gate line perpendicular to the bisector of the incoming and outgoing straight lines
  const gates: RouteGate[] = pts.map(([x, z], i) => {
    const hin = i > 0 ? axisHeading(i - 1) : axisHeading(0);
    const hout = i < nGates - 1 ? axisHeading(i) : hin;
    const heading = Math.atan2(Math.sin(hin) + Math.sin(hout), Math.cos(hin) + Math.cos(hout));
    return { x, z, heading, halfWidth: i === 0 ? 14 : a.gateHalfWidth };
  });

  if (a.extra?.hills) hills.push(...a.extra.hills);
  if (a.extra?.ramps) ramps.push(...a.extra.ramps);
  if (a.extra?.zones) zones.push(...a.extra.zones);

  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const grow = (x: number, z: number) => { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); };
  for (const [x, z] of road) grow(x, z);
  for (const c of [...chasms, ...lakes]) { grow(c.x0, c.z0); grow(c.x1, c.z1); }
  const M = 90;
  return {
    kind: 'route', id: a.id, name: a.name, seed: a.seed >>> 0, biome: a.biome, difficulty: a.difficulty,
    road, roadHalf: a.roadHalf ?? 6, gates, hills, mesas, chasms, lakes, ramps, zones,
    relief: a.relief ?? BIOME_RELIEF[a.biome],
    waterY: -1.5,
    bounds: { minX: Math.floor(minX - M), maxX: Math.ceil(maxX + M), minZ: Math.floor(minZ - M), maxZ: Math.ceil(maxZ + M) },
    ...(a.medalsMs ? { medalsMs: a.medalsMs } : {}),
  };
}

/**
 * Deterministically generate an A-to-B route map from a seed, biome and difficulty.
 *
 * Layout: gates are spaced 175-230 m apart along a gently wandering spine. Between two gates the straight line
 * is blocked by one obstacle and the road detours around it:
 *  - hill: a big round hill to drive over; - mesa: drive up the gentle side and fly off the cliff;
 *  - chasm: a sheer trench with a jump ramp and a fast run-up on the straight line;
 *  - lake: water with a ramp to jump it; - rough: a boulder field with a packed-dirt fast lane through it.
 * The road (grippy, capped at 70 % top speed) always reaches every gate without jumping.
 */
export function generateRouteMap(seed: number, biome: Biome = 'golden', difficulty: TrackDifficulty = 'Medium'): RouteMapDef {
  seed >>>= 0;
  const rng = mulberry32(seed ^ 0x9e3779b9);
  const rr = (lo: number, hi: number) => lo + (hi - lo) * rng();
  const hard = difficulty === 'Hard' ? 1 : difficulty === 'Medium' ? 0.5 : 0;
  const nGates = difficulty === 'Easy' ? 5 : difficulty === 'Medium' ? 6 : 7;

  const pts: [number, number][] = [[0, 0]];
  let ang = 0;
  for (let i = 1; i < nGates; i++) {
    ang = Math.max(-0.75, Math.min(0.75, ang + rr(-0.55, 0.55)));
    const len = rr(175, 230);
    const [px, pz] = pts[i - 1];
    pts.push([r1(px + Math.sin(ang) * len), r1(pz + Math.cos(ang) * len)]);
  }

  const pool: Obstacle[] = ['hill', 'chasm', 'mesa', 'lake', 'rough'];
  const segments: SegmentSpec[] = [];
  let prev: Obstacle | null = null;
  for (let i = 1; i < nGates; i++) {
    let k: Obstacle;
    do { k = pool[Math.floor(rng() * pool.length)]; } while (k === prev || (i === 1 && (k === 'chasm' || k === 'lake')));
    prev = k;
    const side: 1 | -1 = rng() < 0.5 ? -1 : 1;
    switch (k) {
      case 'hill': segments.push({ kind: k, side, radius: rr(62, 78), height: rr(20, 28) + 8 * hard }); break;
      case 'mesa': segments.push({ kind: k, side, halfWidth: rr(22, 30), approach: rr(45, 60), top: rr(40, 60), height: rr(11, 15) + 5 * hard }); break;
      case 'chasm': segments.push({ kind: k, side, half: rr(5.5, 7.5) + 1.5 * hard, reach: rr(70, 95), depth: rr(30, 45), rampHeight: 2.8 + 0.4 * hard }); break;
      case 'lake': segments.push({ kind: k, side, half: rr(7, 9) + 2 * hard, reach: rr(70, 95), rampHeight: 2.8 + 0.4 * hard }); break;
      case 'rough': segments.push({ kind: k, side, radius: rr(40, 52), laneOffset: rr(-12, 12) }); break;
    }
  }

  return authorRoute({
    id: generatedMapId(seed, biome, difficulty),
    name: `${BIOME_NAMES[biome]} #${seed % 100000}`,
    seed, biome, difficulty, points: pts, segments,
    gateHalfWidth: difficulty === 'Easy' ? 34 : difficulty === 'Medium' ? 30 : 26,
  });
}
