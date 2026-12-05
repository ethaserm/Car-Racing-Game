import { authorRoute, generateRouteMap, parseGeneratedMapId } from './routeGen';
import type { RouteMapDef } from './routeTypes';
import { buildRouteTerrain } from './terrain';
import type { RouteTerrain } from './terrain';

/**
 * Golden Pass (hand-tuned, Medium): six gates up a golden valley. Road vs fast line per segment:
 * 1 mesa (climb it, fly off the cliff), 2 chasm with a ramp, 3 big hill, 4 lake jump, 5 boulder field with a
 * packed lane. Road bot ~44 s, straight-line shortcut bot ~28 s.
 */
export const GOLDEN_PASS: RouteMapDef = authorRoute({
  id: 'route-golden-pass',
  name: 'Golden Pass',
  seed: 20261204,
  biome: 'golden',
  difficulty: 'Medium',
  points: [[0, 0], [20, 215], [-75, 425], [-45, 645], [70, 845], [60, 1055]],
  segments: [
    { kind: 'mesa', side: 1, halfWidth: 26, approach: 55, top: 55, height: 14 },
    { kind: 'chasm', side: 1, half: 7, reach: 85, depth: 40, rampHeight: 3 },
    { kind: 'hill', side: -1, radius: 74, height: 28 },
    { kind: 'lake', side: -1, half: 9, reach: 90, rampHeight: 3 },
    { kind: 'rough', side: 1, radius: 46, laneOffset: 6 },
  ],
  gateHalfWidth: 30,
  // shortcut bot (no drift boosts) ~28.3 s, road bot ~43.8 s
  medalsMs: [26500, 31000, 38000],
  extra: {
    // scenery hills along the valley sides
    hills: [
      { x: -190, z: 130, radius: 90, height: 34 }, { x: 210, z: 380, radius: 110, height: 42 },
      { x: -230, z: 760, radius: 120, height: 48 }, { x: 230, z: 980, radius: 90, height: 30 },
    ],
  },
});

/** Hand-made route maps in display order. */
export const ROUTE_MAPS: RouteMapDef[] = [GOLDEN_PASS];

/** Route map by id: a hand-made one, or a generated one (`gen-<biome>-<seed>-<e|m|h>`). */
export function getRouteMap(id: string): RouteMapDef | undefined {
  const hit = ROUTE_MAPS.find((m) => m.id === id);
  if (hit) return hit;
  const g = parseGeneratedMapId(id);
  return g ? generateRouteMap(g.seed, g.biome, g.difficulty) : undefined;
}

export function isRouteMapId(id: string): boolean {
  return getRouteMap(id) !== undefined;
}

const terrainCache = new Map<string, RouteTerrain>();
const TERRAIN_CACHE_MAX = 12;
/** Cached terrain for a route map (small LRU, the server may host many generated maps). */
export function getRouteTerrain(def: RouteMapDef): RouteTerrain {
  let t = terrainCache.get(def.id);
  if (t && t.def !== def && JSON.stringify(t.def) !== JSON.stringify(def)) t = undefined;
  if (t) { terrainCache.delete(def.id); terrainCache.set(def.id, t); return t; }
  t = buildRouteTerrain(def);
  terrainCache.set(def.id, t);
  while (terrainCache.size > TERRAIN_CACHE_MAX) terrainCache.delete(terrainCache.keys().next().value as string);
  return t;
}
