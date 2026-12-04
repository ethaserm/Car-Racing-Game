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
}

export interface TrackCatalog {
  defaultTrackId: string;
  get(trackId: string): TrackInfo | null;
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
    get(id) {
      if (typeof id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(id)) return null;
      if (allowed && !allowed.has(id)) return null;
      return { id, checkpointCount: count, defaultLaps: laps };
    },
  };
}
