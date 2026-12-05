// Daily challenge: one seeded challenge per UTC day (shared/src/daily.ts), a local best, and the online board
// `daily-YYYY-MM-DD` on the leaderboard server when it is reachable.
//
// Server contract used here:
//   GET  /leaderboard/daily-YYYY-MM-DD?limit=N        -> { entries: LeaderboardRow[] }   (exists today)
//   GET  /leaderboard/daily-YYYY-MM-DD/rank?name=...  -> { rank, total, totalMs, ... } (exists today)
//   POST /leaderboard/daily-YYYY-MM-DD  {name, trackId, totalMs, bestLapMs, date}
//        -> 2xx when stored. Today's server answers 405 (it only records online-race finishes, validated in
//        RaceRoom), so a solo daily time stays local until a validated submit endpoint exists; the UI says so.
import { TRACKS, dailyChallenge, msUntilNextDaily, type DailyChallenge, type LeaderboardRow } from '@racer/shared';
import { httpUrl, savedName } from '../../ui/screens/online-util';
import { formatTime } from '../../ui/hud';
import { createTimeTrialMode } from './timeTrial';
import type { ModeController, RaceSummary } from './types';

export type { DailyChallenge };

/** Track pool for the daily pick. Route maps join this list once the engine ships them. */
export const DAILY_POOL: readonly string[] = TRACKS.map((t) => t.id);

export function todaysChallenge(now: Date | number = Date.now()): DailyChallenge {
  return dailyChallenge(now, DAILY_POOL);
}
export { msUntilNextDaily };

// ---- local best: racer.daily.<key> = {"bestTotalMs":..., "bestLapMs":..., "attempts":n} ----
export interface DailyLocal { bestTotalMs: number | null; bestLapMs: number | null; attempts: number }
const LKEY = (key: string) => `racer.daily.${key}`;

export function loadDailyLocal(key: string): DailyLocal {
  try {
    const o = JSON.parse(localStorage.getItem(LKEY(key)) ?? 'null') as Partial<DailyLocal> | null;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
    return { bestTotalMs: num(o?.bestTotalMs), bestLapMs: num(o?.bestLapMs), attempts: Math.max(0, Math.floor(Number(o?.attempts) || 0)) };
  } catch { return { bestTotalMs: null, bestLapMs: null, attempts: 0 }; }
}

export function recordDailyLocal(key: string, r: RaceSummary): { before: DailyLocal; after: DailyLocal; improved: boolean } {
  const before = loadDailyLocal(key);
  const lap = r.lapTimes.length ? Math.min(...r.lapTimes) : null;
  const improved = before.bestTotalMs === null || r.totalMs < before.bestTotalMs;
  const after: DailyLocal = {
    bestTotalMs: improved ? r.totalMs : before.bestTotalMs,
    bestLapMs: lap === null ? before.bestLapMs : before.bestLapMs === null ? lap : Math.min(before.bestLapMs, lap),
    attempts: before.attempts + 1,
  };
  try { localStorage.setItem(LKEY(key), JSON.stringify(after)); } catch { /* private mode */ }
  return { before, after, improved };
}

// ---- server ----
const TIMEOUT_MS = 4000;
function withTimeout(signal?: AbortSignal): { signal: AbortSignal; done(): void } {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
  const onAbort = () => ac.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  return { signal: ac.signal, done: () => { clearTimeout(t); signal?.removeEventListener('abort', onAbort); } };
}

export async function fetchDailyBoard(key: string, signal?: AbortSignal, limit = 8): Promise<LeaderboardRow[]> {
  const w = withTimeout(signal);
  try {
    const res = await fetch(`${httpUrl()}/leaderboard/${encodeURIComponent(key)}?limit=${limit}`, { signal: w.signal });
    if (!res.ok) throw new Error(`daily board ${res.status}`);
    const body = (await res.json()) as { entries?: LeaderboardRow[] };
    return Array.isArray(body.entries) ? body.entries : [];
  } finally { w.done(); }
}

export type SubmitResult = 'stored' | 'read-only' | 'offline';

export async function submitDaily(c: DailyChallenge, r: RaceSummary, name = savedName() || 'Racer'): Promise<SubmitResult> {
  const w = withTimeout();
  try {
    const res = await fetch(`${httpUrl()}/leaderboard/${encodeURIComponent(c.key)}`, {
      method: 'POST', signal: w.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name, trackId: c.trackId, date: c.date, totalMs: Math.round(r.totalMs),
        bestLapMs: Math.round(r.lapTimes.length ? Math.min(...r.lapTimes) : r.totalMs),
      }),
    });
    return res.ok ? 'stored' : 'read-only';
  } catch { return 'offline'; } finally { w.done(); }
}

export async function fetchDailyRank(key: string, name = savedName() || 'Racer'): Promise<{ rank: number; total: number } | null> {
  const w = withTimeout();
  try {
    const res = await fetch(`${httpUrl()}/leaderboard/${encodeURIComponent(key)}/rank?name=${encodeURIComponent(name)}`, { signal: w.signal });
    if (!res.ok) return null;
    const o = (await res.json()) as { rank?: number; total?: number };
    return typeof o.rank === 'number' && typeof o.total === 'number' ? { rank: o.rank, total: o.total } : null;
  } catch { return null; } finally { w.done(); }
}

/** Time trial + daily bookkeeping. `submit` is injectable for tests / screenshots. */
export function createDailyMode(c: DailyChallenge, deps: { submit?: typeof submitDaily; rank?: typeof fetchDailyRank } = {}): ModeController {
  const submit = deps.submit ?? submitDaily;
  const rank = deps.rank ?? fetchDailyRank;
  return createTimeTrialMode({
    id: 'daily',
    decorate(r, extra) {
      const local = recordDailyLocal(c.key, r);
      const notes = [local.improved
        ? (local.before.bestTotalMs === null ? 'First daily time set' : `New daily best, ${((local.before.bestTotalMs - r.totalMs) / 1000).toFixed(2)} s faster`)
        : `Daily best ${formatTime(local.after.bestTotalMs ?? r.totalMs)}`];
      const later = !local.improved ? null : submit(c, r).then(async (s): Promise<string[]> => {
        if (s === 'offline') return ['Offline: saved on this device'];
        if (s === 'read-only') return ['Saved on this device (online daily board is view-only on this server)'];
        const rk = await rank(c.key);
        return [rk ? `Daily board: #${rk.rank} of ${rk.total}` : 'Sent to the daily board'];
      });
      return { ...extra, title: `Daily ${c.date}`, notes, ...(later ? { later } : {}) };
    },
  });
}
