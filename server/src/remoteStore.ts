import type { LeaderboardRow } from '@racer/shared';

/** Where finish times are mirrored so they survive restarts of a host with a throw-away disk. */
export interface RemoteStore {
  load(): Promise<LeaderboardRow[]>;
  save(row: LeaderboardRow): Promise<void>;
}

type Cell = { type: string; value?: string };
type PipelineResult =
  | { type: 'ok'; response: { type: string; result?: { rows?: Cell[][] } } }
  | { type: 'error'; error?: { message?: string } };

/** Turso / libSQL over its HTTP pipeline API (free tier). No driver needed, just fetch. */
export class TursoStore implements RemoteStore {
  private ready: Promise<void> | null = null;
  private readonly endpoint: string;

  constructor(url: string, private token: string, private fetchImpl: typeof fetch = fetch) {
    this.endpoint = url.replace(/^libsql:\/\//i, 'https://').replace(/\/+$/, '') + '/v2/pipeline';
  }

  private async exec(stmts: Array<{ sql: string; args?: Array<string | number> }>): Promise<Cell[][][]> {
    const requests = stmts.map((s) => ({
      type: 'execute',
      stmt: {
        sql: s.sql,
        args: (s.args ?? []).map((a) =>
          typeof a === 'number' ? { type: 'integer', value: String(Math.round(a)) } : { type: 'text', value: a }),
      },
    }));
    const res = await this.fetchImpl(this.endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ requests: [...requests, { type: 'close' }] }),
    });
    if (!res.ok) throw new Error(`turso ${res.status}`);
    const body = (await res.json()) as { results?: PipelineResult[] };
    const out: Cell[][][] = [];
    for (let i = 0; i < stmts.length; i++) {
      const r = body.results?.[i];
      if (!r || r.type === 'error') throw new Error(`turso: ${r && r.type === 'error' ? r.error?.message : 'no result'}`);
      out.push(r.response.result?.rows ?? []);
    }
    return out;
  }

  private init(): Promise<void> {
    this.ready ??= this.exec([{
      sql: `CREATE TABLE IF NOT EXISTS best_times (
        track_id TEXT NOT NULL, name TEXT NOT NULL, total_ms INTEGER NOT NULL,
        best_lap_ms INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
    }]).then(() => undefined).catch((e) => { this.ready = null; throw e; });
    return this.ready;
  }

  async load(): Promise<LeaderboardRow[]> {
    await this.init();
    const [rows] = await this.exec([{
      sql: 'SELECT track_id, name, total_ms, best_lap_ms, created_at FROM best_times ORDER BY created_at ASC',
    }]);
    return rows.map((c) => ({
      trackId: String(c[0].value), name: String(c[1].value), totalMs: Number(c[2].value),
      bestLapMs: Number(c[3].value), createdAt: Number(c[4].value),
    }));
  }

  async save(r: LeaderboardRow): Promise<void> {
    await this.init();
    await this.exec([{
      sql: 'INSERT INTO best_times (track_id, name, total_ms, best_lap_ms, created_at) VALUES (?, ?, ?, ?, ?)',
      args: [r.trackId, r.name, r.totalMs, r.bestLapMs, r.createdAt],
    }]);
  }
}
