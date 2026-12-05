import { TRACKS } from './defs';
import { buildTrackGeometry } from './geometry';
import { getRouteMap } from './maps';
import type { TrackDef, TrackGeometry } from './types';
import type { RouteMapDef } from './routeTypes';

export * from './types';
export * from './routeTypes';
export { TRACKS, CLIFFSIDE_RUN, PALM_HARBOUR, RIDGE_RALLY } from './defs';
export { buildTrackGeometry, curvature, minCornerRadius, minSelfClearance, defaultCheckpointCount, TRACK_STEP } from './geometry';
export {
  buildRouteTerrain, roadPolyline, capsuleDist, valueNoise, fbm, mulberry32, TERRAIN_CELL, ROAD_STEP,
  type RouteTerrain, type RoadSample, type SpawnPose,
} from './terrain';
export {
  stepRouteCar, crossedGate, distToGate, routeGateToCheckpoint, checkpointToRouteGate, createRouteProgress, advanceRoute,
  MAX_DRIVE_GRADE, type RouteStepResult, type RouteProgress,
} from './routeSim';
export { generateRouteMap, authorRoute, generatedMapId, parseGeneratedMapId, type SegmentSpec, type RouteAuthoring } from './routeGen';
export { roadFollower, gateChaser, runRouteBot, type BotRunResult } from './routeBot';
export { GOLDEN_PASS, ROUTE_MAPS, getRouteMap, isRouteMapId, getRouteTerrain } from './maps';

export const DEFAULT_TRACK_ID = 'cliffside-run';

/** Track definition by id (undefined if unknown). Circuits only; see getMap() for circuits + route maps. */
export function getTrack(id: string): TrackDef | undefined {
  return TRACKS.find((t) => t.id === id);
}

/** Any playable map: a circuit (TrackDef, no `kind`) or an A-to-B route map (`kind: 'route'`). */
export type AnyMapDef = TrackDef | RouteMapDef;
export function isRouteMap(m: AnyMapDef | undefined | null): m is RouteMapDef {
  return !!m && (m as RouteMapDef).kind === 'route';
}
/** Adapter over both registries: circuits first, then hand-made and generated route maps. */
export function getMap(id: string): AnyMapDef | undefined {
  return getTrack(id) ?? getRouteMap(id);
}

const geoCache = new Map<string, TrackGeometry>();
/** Cached, deterministic geometry for a known track id (throws on unknown ids). */
export function getTrackGeometry(id: string): TrackGeometry {
  let g = geoCache.get(id);
  if (!g) {
    const def = getTrack(id);
    if (!def) throw new Error(`unknown track '${id}'`);
    g = buildTrackGeometry(def);
    geoCache.set(id, g);
  }
  return g;
}
