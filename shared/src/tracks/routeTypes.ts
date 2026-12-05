import type { TrackDifficulty } from './types';

/**
 * A-to-B route maps (Hoone-style): open heightfield terrain, a start, ordered wide gates, a finish, an easy
 * road ribbon (grippy but slow) and off-road shortcuts (hills, mesas with cliff drops, chasms and lakes with
 * jump ramps, fast and rough zones). Everything is plain serialisable data; the heightfield is rebuilt
 * deterministically from it (see terrain.ts), so client and server agree and a seed fully determines a map.
 *
 * Heading convention (same as circuits): 0 = +z, forward = (sin h, cos h), right-hand normal = (cos h, -sin h).
 */
export type Biome = 'golden' | 'coast' | 'snow' | 'desert';
export const BIOMES: readonly Biome[] = ['golden', 'coast', 'snow', 'desert'];

/** Ground surface kinds. The numeric code (index) is what the terrain surface grid stores. */
export const SURFACE_KINDS = ['grass', 'road', 'fast', 'rough', 'rock', 'sand', 'snow', 'water'] as const;
export type Surface = (typeof SURFACE_KINDS)[number];

export interface SurfaceParams {
  /** Lateral grip multiplier (1 = circuit tarmac). */
  grip: number;
  /** Throttle acceleration multiplier. */
  accel: number;
  /** Top speed cap as a fraction of MAX_SPEED_KMH (boosts scale it up). */
  speedCap: number;
}

/**
 * Tuning: the road is the grippiest surface but capped low, so the fast line is always off it. 'fast' is
 * packed dirt (full top speed), 'rough' is a boulder field (slow, loose).
 */
export const SURFACES: Record<Surface, SurfaceParams> = {
  road: { grip: 1.15, accel: 1.0, speedCap: 0.7 },
  grass: { grip: 0.8, accel: 0.95, speedCap: 0.88 },
  fast: { grip: 0.9, accel: 1.1, speedCap: 1.0 },
  rough: { grip: 0.55, accel: 0.7, speedCap: 0.5 },
  rock: { grip: 0.75, accel: 0.85, speedCap: 0.8 },
  sand: { grip: 0.65, accel: 0.85, speedCap: 0.78 },
  snow: { grip: 0.6, accel: 0.9, speedCap: 0.84 },
  water: { grip: 0.3, accel: 0.3, speedCap: 0.2 },
};

/** A gate is a line segment centred at (x, z), perpendicular to `heading`, 2*halfWidth long. No overhead parts. */
export interface RouteGate { x: number; z: number; heading: number; halfWidth: number }

/** Segment (x0,z0)-(x1,z1) inflated by radius r. A circle when both ends coincide. */
export interface Capsule { x0: number; z0: number; x1: number; z1: number; r: number }

/** Smooth round hill. */
export interface RouteHill { x: number; z: number; radius: number; height: number }

/**
 * Table mountain: a gentle approach slope of length `approach` facing -heading rises to a flat top of length
 * `top` centred on (x, z); the +heading end and both sides are sheer cliffs. Driving off the far end is a drop.
 */
export interface RouteMesa { x: number; z: number; heading: number; halfWidth: number; approach: number; top: number; height: number }

/** Trench with sheer walls; falling in is a respawn at the last gate. */
export interface RouteChasm extends Capsule { depth: number }

/** Water body (surface at RouteMapDef.waterY); touching the water is a respawn at the last gate. */
export type RouteLake = Capsule;

/** Wedge ramp: rises over `length` along `heading` to a sheer lip of `height` at (x, z). Launches the car. */
export interface RouteRamp { x: number; z: number; heading: number; length: number; width: number; height: number }

/** Surface override zone (later zones win). */
export interface RouteZone extends Capsule { surface: Exclude<Surface, 'road' | 'water'> }

export interface RouteMapDef {
  kind: 'route';
  id: string;
  name: string;
  /** Seed the map was generated from (hand-made maps still use it for terrain noise). */
  seed: number;
  biome: Biome;
  difficulty: TrackDifficulty;
  /** Open polyline of road control points from before the start to past the finish (smoothed when built). */
  road: ReadonlyArray<readonly [number, number]>;
  roadHalf: number;
  /** Index 0 is the start line, the last gate is the finish. */
  gates: readonly RouteGate[];
  hills: readonly RouteHill[];
  mesas: readonly RouteMesa[];
  chasms: readonly RouteChasm[];
  lakes: readonly RouteLake[];
  ramps: readonly RouteRamp[];
  zones: readonly RouteZone[];
  /** Base terrain noise amplitude (m). */
  relief: number;
  /** Water surface height (m). */
  waterY: number;
  /** Driveable world rectangle; outside it the terrain rises into sheer mountains. */
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  /** Optional author-tuned medal times (ms): gold, silver, bronze. */
  medalsMs?: readonly [number, number, number];
}
