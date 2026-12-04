import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LeaderboardRow } from '../../client/src/net/protocol';

export const LEADERBOARD_LIMIT = 20;
const CACHE_PER_TRACK = 100;

interface Db {
  insert(row: LeaderboardRow): void;
  top(trackId: string, limit: number): LeaderboardRow[];
  close(): void;
}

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
    const sel = db.prepare('SELECT track_id, name, total_ms, best_lap_ms, created_at FROM best_times WHERE track_id = ? ORDER BY total_ms ASC, created_at ASC LIMIT ?');
    return {
      insert: (r) => { ins.run(r.trackId, r.name, r.totalMs, r.bestLapMs, r.createdAt); },
      top: (trackId, limit) => (sel.all(trackId, limit) as Record<string, number | string>[]).map((o) => ({
        trackId: String(o.track_id), name: String(o.name), totalMs: Number(o.total_ms),
        bestLapMs: Number(o.best_lap_ms), createdAt: Number(o.created_at),
      })),
      close: () => db.close(),
    };
  } catch (err) {
    console.warn('[leaderboard] SQLite unavailable, using memory only:', (err as Error).message);
    return null;
  }
}

/** In-memory top-N cache per track, backed by SQLite when available. */
export class Leaderboard {
  private cache = new Map<string, LeaderboardRow[]>();
  private db: Db | null;

  constructor(dbPath: string | null) {
    this.db = dbPath ? openSqlite(dbPath) : null;
  }

  get persistent(): boolean { return this.db !== null; }

  add(row: LeaderboardRow): void {
    const list = this.load(row.trackId); // load before inserting so the row is not cached twice
    this.db?.insert(row);
    list.push(row);
    list.sort((a, b) => a.totalMs - b.totalMs || a.createdAt - b.createdAt);
    if (list.length > CACHE_PER_TRACK) list.length = CACHE_PER_TRACK;
  }

  top(trackId: string, limit = LEADERBOARD_LIMIT): LeaderboardRow[] {
    return this.load(trackId).slice(0, limit);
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
