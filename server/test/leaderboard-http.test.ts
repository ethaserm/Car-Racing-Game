import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RunningServer } from '../src/app';
import { startTestServer } from './helpers';

let server: RunningServer;
const get = async (path: string, origin?: string) => {
  const res = await fetch(`${server.url}${path}`, { headers: origin ? { Origin: origin } : {} });
  return { res, body: (await res.json()) as Record<string, unknown> };
};

beforeAll(async () => {
  server = await startTestServer();
  for (let i = 0; i < 60; i++) {
    server.leaderboard.add({ trackId: 'test-track', name: `Racer ${i}`, totalMs: 60_000 + i * 250, bestLapMs: 20_000 + i, createdAt: i });
  }
  server.leaderboard.add({ trackId: 'test-track', name: 'Zoë', totalMs: 75_000, bestLapMs: 24_000, createdAt: 100 });
  server.leaderboard.add({ trackId: 'test-track', name: 'Zoë', totalMs: 74_000, bestLapMs: 23_500, createdAt: 101 });
  server.leaderboard.add({ trackId: 'other-track', name: 'Ana', totalMs: 50_000, bestLapMs: 16_000, createdAt: 1 });
});
afterAll(async () => { await server.close(); });

describe('GET /leaderboard/:trackId', () => {
  it('defaults to 20 rows and honours ?limit up to 50', async () => {
    expect(((await get('/leaderboard/test-track')).body.entries as unknown[])).toHaveLength(20);
    const five = (await get('/leaderboard/test-track?limit=5')).body.entries as Array<{ name: string }>;
    expect(five.map((e) => e.name)).toEqual(['Racer 0', 'Racer 1', 'Racer 2', 'Racer 3', 'Racer 4']);
    expect(((await get('/leaderboard/test-track?limit=500')).body.entries as unknown[])).toHaveLength(50);
    expect(((await get('/leaderboard/test-track?limit=0')).body.entries as unknown[])).toHaveLength(1);
    expect(((await get('/leaderboard/test-track?limit=abc')).body.entries as unknown[])).toHaveLength(20);
  });
});

describe('GET /leaderboard/:trackId/rank', () => {
  it("returns the name's best entry and its rank on the full board", async () => {
    const { res, body } = await get(`/leaderboard/test-track/rank?name=${encodeURIComponent('Zoë')}`);
    expect(res.status).toBe(200);
    // 74_000 ms: Racer 0..55 are faster (60_000 + 56*250 = 74_000 ties with Racer 56, who finished earlier).
    expect(body).toMatchObject({ trackId: 'test-track', name: 'Zoë', rank: 58, totalMs: 74_000, bestLapMs: 23_500, total: 62 });
    expect((await get('/leaderboard/test-track/rank?name=Racer%203')).body).toMatchObject({ rank: 4, totalMs: 60_750 });
  });

  it('normalises the name like the room does, 404s for no entry, 400s without a name', async () => {
    expect((await get('/leaderboard/test-track/rank?name=%20%20Racer%20%207%20')).body).toMatchObject({ rank: 8 });
    expect((await get('/leaderboard/test-track/rank?name=Nobody')).res.status).toBe(404);
    expect((await get('/leaderboard/test-track/rank?name=Ana')).res.status).toBe(404);
    expect((await get('/leaderboard/test-track/rank')).res.status).toBe(400);
    expect((await get('/leaderboard/test-track/rank?name=%3C%3E')).res.status).toBe(404);
  });

  it('answers with CORS for allowed origins only', async () => {
    const ok = await get('/leaderboard/test-track/rank?name=Racer%201', 'http://localhost:5173');
    expect(ok.res.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    const evil = await get('/leaderboard/test-track/rank?name=Racer%201', 'http://evil.example');
    expect(evil.res.headers.get('access-control-allow-origin')).toBeNull();
    const pre = await fetch(`${server.url}/leaderboard/test-track/rank?name=x`, { method: 'OPTIONS', headers: { Origin: 'http://127.0.0.1:5173' } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:5173');
  });
});

describe('GET /leaderboard', () => {
  it('summarises the top 3 for every known track', async () => {
    const { res, body } = await get('/leaderboard', 'http://localhost:5173');
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    const tracks = body.tracks as Array<{ trackId: string; entries: Array<{ name: string }> }>;
    expect(tracks.map((t) => t.trackId)).toEqual(['test-track', 'flag-track', 'other-track']);
    expect(tracks[0].entries.map((e) => e.name)).toEqual(['Racer 0', 'Racer 1', 'Racer 2']);
    expect(tracks[1].entries).toEqual([]);
    expect(tracks[2].entries).toHaveLength(1);
  });
});

describe('GET /rank', () => {
  it("lists the name's rank on every track it has finished", async () => {
    const { res, body } = await get(`/rank?name=${encodeURIComponent('Zoë')}`);
    expect(res.status).toBe(200);
    expect(body.name).toBe('Zoë');
    expect(body.ranks).toEqual([expect.objectContaining({ trackId: 'test-track', rank: 58, totalMs: 74_000 })]);
    expect((await get('/rank?name=Nobody')).body.ranks).toEqual([]);
    expect((await get('/rank')).res.status).toBe(400);
  });
});
