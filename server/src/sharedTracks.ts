import { DEFAULT_TRACK_ID, TRACKS, getTrack, getTrackGeometry } from '@racer/shared';
import type { TrackCatalog, TrackInfo } from './tracks';

/** Track catalog backed by shared/src/tracks: real gate count, gate arc positions and gate centres. */
export function sharedCatalog(): TrackCatalog {
  const cache = new Map<string, TrackInfo>();
  return {
    defaultTrackId: getTrack(DEFAULT_TRACK_ID) ? DEFAULT_TRACK_ID : TRACKS[0]?.id ?? 'default',
    ids: TRACKS.map((t) => t.id),
    get(id) {
      if (typeof id !== 'string') return null;
      const hit = cache.get(id);
      if (hit) return hit;
      const def = getTrack(id);
      if (!def) return null;
      const g = getTrackGeometry(id);
      const info: TrackInfo = {
        id,
        checkpointCount: g.checkpointS.length,
        defaultLaps: def.laps,
        lengthM: g.lengthM,
        checkpointS: g.checkpointS,
        checkpoints: g.checkpoints.map((p) => ({ x: p.x, z: p.z })),
        gateRadiusM: def.wallHalf + 25,
        wallHalf: def.wallHalf,
        project: (x, z) => { const pr = g.project(x, z); return { s: pr.s, lateral: pr.lateral }; },
      };
      cache.set(id, info);
      return info;
    },
  };
}

export function defaultCatalog(): TrackCatalog {
  return sharedCatalog();
}
