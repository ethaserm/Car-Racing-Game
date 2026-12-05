/**
 * Checkpoint validation lives behind this interface so the room does not depend on the concrete track
 * module. `genericCatalog` is a fallback; `sharedCatalog` (see sharedTracks.ts) adapts shared/src/tracks
 * once that module exposes a registry.
 */
export interface TrackInfo {
  id: string;
  /** Gates per lap including the start/finish line (index 0). Must be >= 2. */
  checkpointCount: number;
  defaultLaps: number;
  /** Lap length (m). When present together with checkpointS, minimum segment times are derived from it. */
  lengthM?: number;
  /** Arc position of each gate (m), index 0 = start/finish. */
  checkpointS?: readonly number[];
  /** World position of each gate centre; enables the "was the car near the gate" check. */
  checkpoints?: readonly { x: number; z: number }[];
  /** Per-track override of CheckpointRules.gateRadiusM (e.g. wider roads). */
  gateRadiusM?: number;
  /** Barrier distance from the centreline (m); with `project`, enables the on-track check for respawns. */
  wallHalf?: number;
  /** Project a world point onto the centreline: arc position s (0..lengthM) and signed lateral offset (m). */
  project?(x: number, z: number): { s: number; lateral: number };
  /**
   * 'route' = A-to-B map (one lap; index 0 is the finish gate, the start line is implicit). Routes have no
   * centreline: validation uses the fields below instead of lengthM / checkpointS / project.
   */
  kind?: 'circuit' | 'route';
  /** Per gate (checkpoint index): shortest possible distance (m) from the previously required gate (or the start). */
  segmentMinM?: readonly number[];
  /** Per gate: max distance (m) of the last accepted pose from the gate centre (wide gates get wide radii). */
  gateRadii?: readonly number[];
  /** Respawn spot per last-accepted checkpoint index (route index 0 = the start, since the finish ends the race). */
  respawnPoints?: readonly { x: number; z: number }[];
  /** Max distance (m) of a respawn from its respawn point. */
  respawnRadiusM?: number;
  /** Ground height (m), for the respawn height check on terrain. */
  groundAt?(x: number, z: number): number;
}

export interface TrackCatalog {
  defaultTrackId: string;
  get(trackId: string): TrackInfo | null;
  /** Known track ids in display order (used by the GET /leaderboard summary). Optional for open catalogs. */
  ids?: string[];
}

export interface CheckpointRules {
  /** Fallback minimum time between consecutive gates when the track has no geometry. */
  fallbackMinSegmentMs: number;
  /** Speed used to derive minimum segment times from geometry (km/h). Higher = more lenient. */
  plausibleMaxKmh: number;
  /** Max distance (m) between the last accepted pose and the gate centre, when gate positions are known. */
  gateRadiusM: number;
}

export const DEFAULT_CHECKPOINT_RULES: CheckpointRules = {
  fallbackMinSegmentMs: 800,
  plausibleMaxKmh: 320,
  gateRadiusM: 45,
};

/** Minimum plausible time (ms) to travel from gate `from` to gate `to` (the next gate in order). */
export function minSegmentMs(track: TrackInfo, from: number, to: number, rules: CheckpointRules): number {
  const seg = track.segmentMinM?.[to];
  if (seg !== undefined) return (seg / (rules.plausibleMaxKmh / 3.6)) * 1000;
  const s = track.checkpointS;
  if (track.lengthM && s && s.length === track.checkpointCount) {
    const L = track.lengthM;
    const d = (((s[to] - s[from]) % L) + L) % L;
    return (d / (rules.plausibleMaxKmh / 3.6)) * 1000;
  }
  return rules.fallbackMinSegmentMs;
}

/** Accepts any id of the form [a-z0-9-]{1,32}; every track gets the same gate count. */
export function genericCatalog(opts: { defaultTrackId?: string; checkpointCount?: number; defaultLaps?: number; ids?: string[] } = {}): TrackCatalog {
  const count = Math.max(2, opts.checkpointCount ?? 12);
  const laps = opts.defaultLaps ?? 3;
  const allowed = opts.ids ? new Set(opts.ids) : null;
  return {
    defaultTrackId: opts.defaultTrackId ?? opts.ids?.[0] ?? 'default',
    ids: opts.ids ? [...opts.ids] : undefined,
    get(id) {
      if (typeof id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(id)) return null;
      if (allowed && !allowed.has(id)) return null;
      return { id, checkpointCount: count, defaultLaps: laps };
    },
  };
}

/**
 * Validate a respawn point. `lastCp` is the player's last accepted gate (index 0 = start/finish line).
 * Route maps (respawnPoints set): within respawnRadiusM of the last gate passed and on the ground.
 * Returns null if acceptable, else a rejection reason. With full geometry the point must lie within wallHalf of
 * the centreline and within `maxArcM` (arc distance) of the gate; with gate centres only it must be within
 * `gateRadiusM` of the gate centre; with no geometry any point is accepted (rate limits still apply).
 */
export function checkRespawn(track: TrackInfo, lastCp: number, pos: { x: number; y: number; z: number }, maxArcM: number, gateRadiusM: number): string | null {
  if (track.respawnPoints) {
    // route map: on the ground, next to the last gate passed (falls / stuck respawn there)
    const ground = track.groundAt ? track.groundAt(pos.x, pos.z) : 0;
    if (Math.abs(pos.y - ground) > 3) return 'off-track';
    const p = track.respawnPoints[lastCp];
    if (p && Math.hypot(pos.x - p.x, pos.z - p.z) > (track.respawnRadiusM ?? 20)) return 'far-from-checkpoint';
    return null;
  }
  if (Math.abs(pos.y) > 3) return 'off-track';
  if (track.project && track.wallHalf !== undefined) {
    const pr = track.project(pos.x, pos.z);
    if (!(Math.abs(pr.lateral) <= track.wallHalf + 1e-6)) return 'off-track';
    const s = track.checkpointS?.[lastCp];
    const L = track.lengthM;
    if (s !== undefined && L) {
      const d = ((((pr.s - s) % L) + L * 1.5) % L) - L / 2; // signed arc distance, wrapped to [-L/2, L/2)
      if (Math.abs(d) > maxArcM) return 'far-from-checkpoint';
    }
    return null;
  }
  const gate = track.checkpoints?.[lastCp];
  if (gate && Math.hypot(pos.x - gate.x, pos.z - gate.z) > gateRadiusM) return 'far-from-checkpoint';
  return null;
}
