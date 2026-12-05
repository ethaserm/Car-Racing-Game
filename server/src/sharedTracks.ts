import {
  DEFAULT_TRACK_ID, ROUTE_MAPS, TRACKS, distToGate, getRouteMap, getRouteTerrain, getTrack, getTrackGeometry, routeGateToCheckpoint,
  type RouteMapDef,
} from '@racer/shared';
import type { TrackCatalog, TrackInfo } from './tracks';

/** Extra slack (m) around a route gate's half width for the "last pose was near the gate" check (20 Hz samples). */
const ROUTE_GATE_SLACK_M = 30;

/**
 * Validation info for an A-to-B route map. Server checkpoint index i (1..G-2) = gate i, index 0 = the finish gate;
 * the start gate is implicit (one lap). No centreline: min segment times come from the straight-line distance
 * between the gate lines, proximity from the gate centre with a radius covering the whole gate width.
 */
export function routeTrackInfo(def: RouteMapDef): TrackInfo {
  const G = def.gates.length;
  const n = G - 1;
  const segmentMinM: number[] = new Array(n);
  const gateRadii: number[] = new Array(n);
  const checkpoints: { x: number; z: number }[] = new Array(n);
  const respawnPoints: { x: number; z: number }[] = new Array(n);
  for (let gi = 1; gi < G; gi++) {
    const cp = routeGateToCheckpoint(gi, G);
    const g = def.gates[gi], prev = def.gates[gi - 1];
    // closest approach of the two gate lines (sampled), never negative
    let best = Infinity;
    for (let k = -4; k <= 4; k++) {
      const v = (prev.halfWidth * k) / 4;
      const px = prev.x + Math.cos(prev.heading) * v, pz = prev.z - Math.sin(prev.heading) * v;
      best = Math.min(best, distToGate(g, px, pz));
    }
    segmentMinM[cp] = Math.max(0, best);
    gateRadii[cp] = g.halfWidth + ROUTE_GATE_SLACK_M;
    checkpoints[cp] = { x: g.x, z: g.z };
  }
  // respawn after passing checkpoint index c => at that gate; index 0 (finish) can't be "last" mid-race => start
  for (let c = 0; c < n; c++) {
    const gi = c === 0 ? 0 : c;
    respawnPoints[c] = { x: def.gates[gi].x, z: def.gates[gi].z };
  }
  return {
    id: def.id, kind: 'route', checkpointCount: n, defaultLaps: 1,
    checkpoints, segmentMinM, gateRadii, respawnPoints, respawnRadiusM: 15,
    gateRadiusM: Math.max(...gateRadii),
    groundAt: (x, z) => getRouteTerrain(def).groundAt(x, z),
  };
}

/** Track catalog backed by shared/src/tracks: circuits with real gate geometry, plus route maps (hand-made and `gen-*`). */
export function sharedCatalog(): TrackCatalog {
  const cache = new Map<string, TrackInfo>();
  return {
    defaultTrackId: getTrack(DEFAULT_TRACK_ID) ? DEFAULT_TRACK_ID : TRACKS[0]?.id ?? 'default',
    ids: [...TRACKS.map((t) => t.id), ...ROUTE_MAPS.map((m) => m.id)],
    get(id) {
      if (typeof id !== 'string' || id.length > 32) return null;
      const hit = cache.get(id);
      if (hit) return hit;
      const def = getTrack(id);
      if (!def) {
        const route = getRouteMap(id);
        if (!route) return null;
        const info = routeTrackInfo(route);
        if (cache.size > 64) cache.clear(); // generated ids are unbounded
        cache.set(id, info);
        return info;
      }
      const g = getTrackGeometry(id);
      const info: TrackInfo = {
        id,
        kind: 'circuit',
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
