import { TRACKS } from './defs';
import { buildTrackGeometry } from './geometry';
import type { TrackDef, TrackGeometry } from './types';

export * from './types';
export { TRACKS, CLIFFSIDE_RUN, PALM_HARBOUR, RIDGE_RALLY } from './defs';
export { buildTrackGeometry, curvature, minCornerRadius, minSelfClearance, defaultCheckpointCount, TRACK_STEP } from './geometry';

export const DEFAULT_TRACK_ID = 'cliffside-run';

/** Track definition by id (undefined if unknown). */
export function getTrack(id: string): TrackDef | undefined {
  return TRACKS.find((t) => t.id === id);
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
