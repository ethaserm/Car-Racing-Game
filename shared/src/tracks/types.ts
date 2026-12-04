export type TrackDifficulty = 'Easy' | 'Medium' | 'Hard';
export type TrackTheme = 'coast' | 'harbour' | 'ridge';

/** Pure, serialisable track description shared by client and server. All distances in metres. */
export interface TrackDef {
  id: string;
  name: string;
  difficulty: TrackDifficulty;
  laps: number;
  /**
   * Closed loop of centreline control points (x/z, metres), in driving order. The first point is the
   * start/finish line. The loop is smoothed with a centripetal Catmull-Rom spline, resampled to uniform
   * arc length and then normalised so the start sits at the origin.
   */
  controlPoints: ReadonlyArray<readonly [number, number]>;
  /** Half width of the tarmac. */
  roadHalf: number;
  /** Distance from the centreline at which the car centre is stopped by the barrier. */
  wallHalf: number;
  theme: TrackTheme;
  /** Heading of the start line after normalisation (radians, 0 = +z, forward = (sin h, cos h)). Default 0. */
  startHeading?: number;
  /** Number of checkpoint gates per lap including the start/finish line (default derived from length, 10..14). */
  checkpointCount?: number;
}

/** Centreline sample. Heading convention: 0 = +z, forward = (sin h, cos h); right-hand normal = (cos h, -sin h). */
export interface TrackPoint { x: number; z: number; h: number; s: number }

export interface Projection {
  /** Arc position of the closest centreline point, 0..lengthM. */
  s: number;
  /** Signed offset from the centreline, > 0 = right of the driving direction. */
  lateral: number;
  /** Unit right-hand normal at s (lateral grows along it). */
  normal: { x: number; z: number };
  nx: number;
  nz: number;
  /** Unsigned distance to the centreline. */
  dist: number;
}

export interface TrackGeometry {
  readonly def: TrackDef;
  /** Length of one lap (m). */
  readonly lengthM: number;
  /** Nominal spacing of `points` (m); the last segment closes the loop. */
  readonly step: number;
  readonly points: readonly TrackPoint[];
  /** Checkpoint arc positions; index 0 is the start/finish line. */
  readonly checkpointS: readonly number[];
  readonly checkpoints: readonly TrackPoint[];
  readonly bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  wrapS(s: number): number;
  /** Forward distance along the lap from s to target (0..lengthM). */
  forwardDist(s: number, target: number): number;
  /** Interpolated centreline sample at arc position s (wrapped). */
  at(s: number): TrackPoint;
  project(x: number, z: number): Projection;
}
