import { describe, expect, it } from 'vitest';
import { Leaderboard } from '../src/leaderboard';
import { TursoStore } from '../src/remoteStore';

function fakeTurso() {
  const rows: Array<Array<{ type: string; value: string }>> = [];
  const calls: string[] = [];
  const fetchImpl = (async (_url: string, init: { body: string }) => {
    const { requests } = JSON.parse(init.body) as { requests: Array<{ type: string; stmt?: { sql: string; args: Array<{ value: string }> } }> };
    const results = requests.filter((r) => r.type === 'execute').map((r) => {
      const sql = r.stmt!.sql;
      calls.push(sql.trim().split(/\s+/)[0]);
      if (sql.startsWith('INSERT')) rows.push(r.stmt!.args.map((a, i) => ({ type: i === 0 || i === 1 ? 'text' : 'integer', value: a.value })));
      return { type: 'ok', response: { type: 'execute', result: { rows: sql.startsWith('SELECT') ? rows : [] } } };
    });
    return new Response(JSON.stringify({ results }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, rows, calls };
}

describe('remote store', () => {
  it('saves finish times and restores them into a fresh leaderboard', async () => {
    const t = fakeTurso();
    const a = new Leaderboard(':memory:', new TursoStore('libsql://x.turso.io', 'tok', t.fetchImpl));
    a.add({ trackId: 'cliffside-run', name: 'Nova', totalMs: 60000, bestLapMs: 19000, createdAt: 1 });
    a.add({ trackId: 'cliffside-run', name: 'Kes', totalMs: 59000, bestLapMs: 19500, createdAt: 2 });
    await new Promise((r) => setTimeout(r, 20));
    expect(t.rows).toHaveLength(2);

    const b = new Leaderboard(':memory:', new TursoStore('libsql://x.turso.io', 'tok', t.fetchImpl));
    expect(await b.restore()).toBe(2);
    expect(b.top('cliffside-run').map((r) => r.name)).toEqual(['Kes', 'Nova']);
    expect(b.rank('cliffside-run', 'Nova')?.rank).toBe(2);
  });

  it('a failing remote never breaks add()', async () => {
    const bad = (async () => new Response('no', { status: 500 })) as unknown as typeof fetch;
    const lb = new Leaderboard(':memory:', new TursoStore('https://x', 't', bad));
    expect(() => lb.add({ trackId: 't', name: 'A', totalMs: 1, bestLapMs: 1, createdAt: 1 })).not.toThrow();
    await new Promise((r) => setTimeout(r, 20));
    expect(lb.top('t')).toHaveLength(1);
  });
});
