// Thin client adapter over the shared, data-driven track geometry (@racer/shared tracks/*).
// Heading convention: 0 = +z, forward = (sin h, cos h); right-hand perpendicular = (cos h, -sin h).
import { DEFAULT_TRACK_ID, ROAD_STEP, checkpointToRouteGate, getRouteMap, getRouteTerrain, getTrack, getTrackGeometry } from '@racer/shared';
import type { Projection, RouteMapDef, RouteTerrain, TrackDef, TrackGeometry, TrackPoint } from '@racer/shared';

export type { Projection, TrackDef, TrackPoint };

export interface Track {
  readonly id: string;
  readonly name: string;
  readonly def: TrackDef;
  readonly geo: TrackGeometry;
  /** Length of one lap (m). */
  readonly lengthM: number;
  readonly roadWidth: number;
  readonly roadHalf: number;
  /** Barrier distance from the centreline for the car centre (m). */
  readonly wallHalf: number;
  readonly laps: number;
  readonly nCheckpoints: number;
  /** Spacing of `points` (m). */
  readonly step: number;
  readonly points: readonly TrackPoint[];
  /** Checkpoint arc positions; index 0 is the start/finish line. */
  readonly checkpointS: readonly number[];
  at(s: number): TrackPoint;
  /** lateral > 0 means right of the centreline; (nx,nz) points that way. */
  project(x: number, z: number): Projection;
  wrapS(s: number): number;
  /** Forward distance along the lap from s to target (0..lengthM). */
  forwardDist(s: number, target: number): number;
}

const cache = new Map<string, Track>();

/** Resolve a track id (unknown ids fall back to the default track). */
export function loadTrack(id: string = DEFAULT_TRACK_ID): Track {
  const def = getTrack(id) ?? getTrack(DEFAULT_TRACK_ID)!;
  let t = cache.get(def.id);
  if (t) return t;
  const geo = getTrackGeometry(def.id);
  t = {
    id: def.id, name: def.name, def, geo,
    lengthM: geo.lengthM, roadWidth: def.roadHalf * 2, roadHalf: def.roadHalf, wallHalf: def.wallHalf, laps: def.laps,
    nCheckpoints: geo.checkpointS.length, step: geo.step, points: geo.points, checkpointS: geo.checkpointS,
    at: geo.at, project: geo.project, wrapS: geo.wrapS, forwardDist: geo.forwardDist,
  };
  cache.set(def.id, t);
  return t;
}

// ============================================================================ A-to-B route maps
export interface RouteCourse {
  readonly id: string;
  readonly name: string;
  readonly def: RouteMapDef;
  readonly terrain: RouteTerrain;
  /**
   * Circuit-shaped adapter over the open road ribbon (1 lap, no walls) so lap bookkeeping, ghosts, the online
   * ranking fallback and other Track consumers keep working. checkpointS[c] is the road position of the gate
   * behind checkpoint index c (index 0 = the finish gate, as in the room protocol).
   */
  readonly track: Track;
  /** Route gate index for an online checkpoint index. */
  gateOfCheckpoint(cp: number): number;
}

const routeCache = new Map<string, RouteCourse>();

/** Resolve a route map id (hand-made or `gen-*`); null for circuits / unknown ids. */
export function loadRoute(id: string | undefined): RouteCourse | null {
  if (!id) return null;
  const hit = routeCache.get(id);
  if (hit) return hit;
  const def = getRouteMap(id);
  if (!def) return null;
  const terrain = getRouteTerrain(def);
  const R = terrain.road;
  const N = R.length;
  const points: TrackPoint[] = R.map((p) => ({ x: p.x, z: p.z, h: p.h, s: p.s }));
  const lengthM = terrain.roadLength;
  const G = def.gates.length;
  const nearestS = (x: number, z: number) => {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < N; i++) { const d = (R[i].x - x) ** 2 + (R[i].z - z) ** 2; if (d < bd) { bd = d; bi = i; } }
    return R[bi].s;
  };
  const checkpointS = Array.from({ length: G - 1 }, (_, c) => { const g = def.gates[checkpointToRouteGate(c, G)]; return nearestS(g.x, g.z); });
  const wrapS = (s: number) => Math.max(0, Math.min(lengthM, s));
  const at = (s: number): TrackPoint => {
    s = wrapS(s);
    const f = s / ROAD_STEP, i = Math.min(N - 2, Math.floor(f)), t = f - i;
    const a = points[i], b = points[i + 1];
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, h: a.h + Math.atan2(Math.sin(b.h - a.h), Math.cos(b.h - a.h)) * t, s };
  };
  const project = (x: number, z: number): Projection => {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < N; i++) { const d = (R[i].x - x) ** 2 + (R[i].z - z) ** 2; if (d < bd) { bd = d; bi = i; } }
    let bestS = points[bi].s, best = Infinity;
    for (const k of [Math.max(0, bi - 1), Math.min(N - 2, bi)]) {
      const a = points[k], b = points[k + 1];
      const ex = b.x - a.x, ez = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez || 1)));
      const d = (a.x + ex * t - x) ** 2 + (a.z + ez * t - z) ** 2;
      if (d < best) { best = d; bestS = a.s + t * ROAD_STEP; }
    }
    const p = at(bestS);
    const nx = Math.cos(p.h), nz = -Math.sin(p.h);
    return { s: bestS, lateral: (x - p.x) * nx + (z - p.z) * nz, normal: { x: nx, z: nz }, nx, nz, dist: Math.sqrt(best) };
  };
  const fakeDef: TrackDef = {
    id: def.id, name: def.name, difficulty: def.difficulty, laps: 1, controlPoints: def.road, roadHalf: def.roadHalf,
    wallHalf: 1e6, theme: 'coast', checkpointCount: G - 1,
  };
  const geo: TrackGeometry = {
    def: fakeDef, lengthM, step: ROAD_STEP, points, checkpointS, checkpoints: checkpointS.map(at), bounds: def.bounds,
    wrapS, forwardDist: (s, target) => Math.max(0, target - s), at, project,
  };
  const track: Track = {
    id: def.id, name: def.name, def: fakeDef, geo, lengthM, roadWidth: def.roadHalf * 2, roadHalf: def.roadHalf, wallHalf: 1e6, laps: 1,
    nCheckpoints: G - 1, step: ROAD_STEP, points, checkpointS, at, project, wrapS, forwardDist: geo.forwardDist,
  };
  const course: RouteCourse = { id: def.id, name: def.name, def, terrain, track, gateOfCheckpoint: (cp) => checkpointToRouteGate(cp, G) };
  routeCache.set(id, course);
  return course;
}
