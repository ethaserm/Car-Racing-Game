// Thin client adapter over the shared, data-driven track geometry (@racer/shared tracks/*).
// Heading convention: 0 = +z, forward = (sin h, cos h); right-hand perpendicular = (cos h, -sin h).
import { DEFAULT_TRACK_ID, getTrack, getTrackGeometry } from '@racer/shared';
import type { Projection, TrackDef, TrackGeometry, TrackPoint } from '@racer/shared';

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
