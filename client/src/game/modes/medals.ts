// Time-trial medal times (full race, all laps, ms) and per-track medal storage.
//
// How the numbers were derived (re-run: `npx tsx client/src/game/modes/calibrate-medals.ts` from the repo root):
// two scripted bots drive the shared sim (@racer/shared stepCar, 60 Hz) around each track with the exact wall,
// grass-slowdown and checkpoint rules of game.ts:
//   - clean bot: pure-pursuit on the centreline, full throttle, brakes only for tight corners, no drift / jump.
//   - drift bot: same line plus drift-and-release through sustained corners; 96 threshold combinations swept,
//     the fastest kept (on Palm Harbour no drift setting beat the clean bot, so its best = clean).
// Measured on 2026-12-05 (3 laps each, standing start):
//   cliffside-run  clean 45.30 s  best 41.53 s (drift)
//   palm-harbour   clean 59.28 s  best 59.28 s (clean)
//   ridge-rally    clean 71.98 s  best 68.73 s (drift)
// Rule: gold = 99% of the best bot (rounded down to 0.5 s: you have to out-drive a perfect scripted line),
// silver = clean bot + 8%, bronze = clean bot + 25% (both rounded to the nearest 0.5 s).
// Re-run the script and update this table whenever track geometry or the sim's handling changes.
export type Medal = 'gold' | 'silver' | 'bronze';
export const MEDALS: readonly Medal[] = ['gold', 'silver', 'bronze'];
export interface MedalTimes { gold: number; silver: number; bronze: number }

export const MEDAL_TIMES: Readonly<Record<string, MedalTimes>> = {
  'cliffside-run': { gold: 41_000, silver: 49_000, bronze: 56_500 },
  'palm-harbour': { gold: 58_500, silver: 64_000, bronze: 74_000 },
  'ridge-rally': { gold: 68_000, silver: 77_500, bronze: 90_000 },
};

/** Medal times for a track, or null when the track has not been calibrated (e.g. a new route map). */
export function medalTimes(trackId: string): MedalTimes | null {
  return MEDAL_TIMES[trackId] ?? null;
}

/** Best medal a finishing time earns (null = none, or no medal table for the track). */
export function medalFor(trackId: string, totalMs: number, times = medalTimes(trackId)): Medal | null {
  if (!times || !Number.isFinite(totalMs) || totalMs <= 0) return null;
  for (const m of MEDALS) if (totalMs <= times[m]) return m;
  return null;
}

export const medalRank = (m: Medal | null): number => (m ? 3 - MEDALS.indexOf(m) : 0);
export const betterMedal = (a: Medal | null, b: Medal | null): Medal | null => (medalRank(a) >= medalRank(b) ? a : b);

/** The next medal to chase after `m` (null when gold is already held). */
export function nextMedal(m: Medal | null): Medal | null {
  return m === 'gold' ? null : m === 'silver' ? 'gold' : m === 'bronze' ? 'silver' : 'bronze';
}

export const MEDAL_LABEL: Record<Medal, string> = { gold: 'Gold', silver: 'Silver', bronze: 'Bronze' };

// ---- storage: racer.medals.<trackId> = {"medal":"silver","bestTotalMs":61234} ----
export interface MedalRecord { medal: Medal | null; bestTotalMs: number | null }
const KEY = (trackId: string) => `racer.medals.${trackId}`;

export function loadMedal(trackId: string): MedalRecord {
  try {
    const raw = localStorage.getItem(KEY(trackId));
    if (!raw) return { medal: null, bestTotalMs: null };
    const o = JSON.parse(raw) as Partial<MedalRecord>;
    const medal = (MEDALS as readonly string[]).includes(String(o.medal)) ? (o.medal as Medal) : null;
    const best = typeof o.bestTotalMs === 'number' && Number.isFinite(o.bestTotalMs) && o.bestTotalMs > 0 ? o.bestTotalMs : null;
    return { medal, bestTotalMs: best };
  } catch { return { medal: null, bestTotalMs: null }; }
}

/** Record a finished race; keeps the best medal and the best total. Returns before/after. */
export function recordFinish(trackId: string, totalMs: number): { before: MedalRecord; after: MedalRecord; earned: Medal | null } {
  const before = loadMedal(trackId);
  const earned = medalFor(trackId, totalMs);
  const after: MedalRecord = {
    medal: betterMedal(before.medal, earned),
    bestTotalMs: before.bestTotalMs === null ? totalMs : Math.min(before.bestTotalMs, totalMs),
  };
  try { localStorage.setItem(KEY(trackId), JSON.stringify(after)); } catch { /* private mode */ }
  return { before, after, earned };
}
