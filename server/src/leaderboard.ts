import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LeaderboardRow } from '@racer/shared';
import type { RemoteStore } from './remoteStore';

export const LEADERBOARD_LIMIT = 20;
/** Largest `?limit` the HTTP API accepts. */
export const LEADERBOARD_MAX_LIMIT = 50;
const CACHE_PER_TRACK = 100;
/** Memory-only boards keep every row (up to this many per track) so ranks stay exact. */
const MEMORY_PER_TRACK = 10_000;

/** A racer's best entry on one track and where it sits on the full board. */
export interface RankInfo { rank: number; totalMs: number; bestLapMs: number; total: number }

interface Db {
  insert(row: LeaderboardRow): void;
  top(trackId: string, limit: number): LeaderboardRow[];
  /** Best (fastest, then earliest) row for a name, or null. */
  best(trackId: string, name: string): LeaderboardRow | null;
  /** Rows strictly ahead of (totalMs, createdAt): faster, or equally fast and earlier. */
  ahead(trackId: string, totalMs: number, createdAt: number): number;
  count(trackId: string): number;
  trackIds(): string[];
  close(): void;
}

const fromSql = (o: Record<string, number | string>): LeaderboardRow => ({
  trackId: String(o.track_id), name: String(o.name), totalMs: Number(o.total_ms),
  bestLapMs: Number(o.best_lap_ms), createdAt: Number(o.created_at),
});

/** node:sqlite (Node >= 22.5). Returns null if unavailable so the board degrades to memory-only. */
function openSqlite(path: string): Db | null {
  try {
    const require = createRequire(import.meta.url);
    // Silence the one-off ExperimentalWarning for node:sqlite.
    const origEmit = process.emitWarning;
    process.emitWarning = ((w: unknown, ...rest: unknown[]) => {
      const msg = typeof w === 'string' ? w : (w as Error)?.message ?? '';
      if (/SQLite/i.test(msg)) return;
      return (origEmit as (...a: unknown[]) => void).call(process, w, ...rest);
    }) as typeof process.emitWarning;
    let mod: typeof import('node:sqlite');
    try { mod = require('node:sqlite'); } finally { process.emitWarning = origEmit; }
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const db = new mod.DatabaseSync(path);
    db.exec(`CREATE TABLE IF NOT EXISTS best_times (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      track_id TEXT NOT NULL,
      name TEXT NOT NULL,
      total_ms INTEGER NOT NULL,
      best_lap_ms INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS best_times_track ON best_times(track_id, total_ms);`);
    const ins = db.prepare('INSERT INTO best_times (track_id, name, total_ms, best_lap_ms, created_at) VALUES (?, ?, ?, ?, ?)');
    const cols = 'track_id, name, total_ms, best_lap_ms, created_at';
    const sel = db.prepare(`SELECT ${cols} FROM best_times WHERE track_id = ? ORDER BY total_ms ASC, created_at ASC LIMIT ?`);
    const selBest = db.prepare(`SELECT ${cols} FROM best_times WHERE track_id = ? AND name = ? ORDER BY total_ms ASC, created_at ASC LIMIT 1`);
    const selAhead = db.prepare('SELECT COUNT(*) AS n FROM best_times WHERE track_id = ? AND (total_ms < ? OR (total_ms = ? AND created_at < ?))');
    const selCount = db.prepare('SELECT COUNT(*) AS n FROM best_times WHERE track_id = ?');
    const selTracks = db.prepare('SELECT DISTINCT track_id FROM best_times ORDER BY track_id');
    return {
      insert: (r) => { ins.run(r.trackId, r.name, r.totalMs, r.bestLapMs, r.createdAt); },
      top: (trackId, limit) => (sel.all(trackId, limit) as Record<string, number | string>[]).map(fromSql),
      best: (trackId, name) => {
        const o = selBest.get(trackId, name) as Record<string, number | string> | undefined;
        return o ? fromSql(o) : null;
      },
      ahead: (trackId, totalMs, createdAt) => Number((selAhead.get(trackId, totalMs, totalMs, createdAt) as { n: number }).n),
      count: (trackId) => Number((selCount.get(trackId) as { n: number }).n),
      trackIds: () => (selTracks.all() as Array<{ track_id: string }>).map((o) => String(o.track_id)),
      close: () => db.close(),
    };
  } catch (err) {
    console.warn('[leaderboard] SQLite unavailable, using memory only:', (err as Error).message);
    return null;
  }
}

const byTime = (a: LeaderboardRow, b: LeaderboardRow) => a.totalMs - b.totalMs || a.createdAt - b.createdAt;

/** In-memory top-N cache per track, backed by SQLite when available. */
export class Leaderboard {
  private cache = new Map<string, LeaderboardRow[]>();
  private db: Db | null;

  constructor(dbPath: string | null, private remote: RemoteStore | null = null) {
    this.db = dbPath ? openSqlite(dbPath) : null;
  }

  /** Pull every saved time from the remote store (call once at startup). Returns how many rows were loaded. */
  async restore(): Promise<number> {
    if (!this.remote) return 0;
    const rows = await this.remote.load();
    for (const r of rows) {
      if (this.db) this.db.insert(r);
      else this.load(r.trackId).push(r);
    }
    if (this.db) this.cache.clear();
    else for (const list of this.cache.values()) list.sort(byTime);
    return rows.length;
  }

  get persistent(): boolean { return this.db !== null; }

  add(row: LeaderboardRow): void {
    const list = this.load(row.trackId); // load before inserting so the row is not cached twice
    this.db?.insert(row);
    this.remote?.save(row).catch((err) => console.warn('[leaderboard] remote save failed:', (err as Error).message));
    list.push(row);
    list.sort(byTime);
    const cap = this.db ? CACHE_PER_TRACK : MEMORY_PER_TRACK;
    if (list.length > cap) list.length = cap;
  }

  top(trackId: string, limit = LEADERBOARD_LIMIT): LeaderboardRow[] {
    return this.load(trackId).slice(0, Math.max(0, limit));
  }

  /** Rank (1-based, over every finish on the track) of `name`'s best finish, or null if they have none. */
  rank(trackId: string, name: string): RankInfo | null {
    const list = this.load(trackId);
    const i = list.findIndex((r) => r.name === name);
    if (i >= 0) {
      const r = list[i];
      return { rank: i + 1, totalMs: r.totalMs, bestLapMs: r.bestLapMs, total: this.db ? this.db.count(trackId) : list.length };
    }
    if (!this.db) return null;
    const best = this.db.best(trackId, name);
    if (!best) return null;
    return {
      rank: this.db.ahead(trackId, best.totalMs, best.createdAt) + 1,
      totalMs: best.totalMs, bestLapMs: best.bestLapMs, total: this.db.count(trackId),
    };
  }

  /** Track ids that have at least one entry. */
  trackIds(): string[] {
    const ids = new Set(this.db ? this.db.trackIds() : []);
    for (const [id, list] of this.cache) if (list.length) ids.add(id);
    return [...ids].sort();
  }

  close(): void { this.db?.close(); this.db = null; }

  private load(trackId: string): LeaderboardRow[] {
    let list = this.cache.get(trackId);
    if (!list) {
      list = this.db ? this.db.top(trackId, CACHE_PER_TRACK) : [];
      this.cache.set(trackId, list);
    }
    return list;
  }
}
