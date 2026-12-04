import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PALETTE, ROOM_CODE_RE, type RaceConnection } from '../../client/src/net/net';
import type { RunningServer } from '../src/app';
import {
  TEST_CPS, car, collect, driveLaps, netFor, readyAndRace, sleep, startTestServer, waitMsg, waitState,
} from './helpers';

let server: RunningServer;
const open: RaceConnection[] = [];
const track = <T extends RaceConnection>(c: T) => { open.push(c); return c; };

beforeAll(async () => { server = await startTestServer(); });
afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.leave().catch(() => {})));
  await sleep(50);
});
afterAll(async () => { await server.close(); });

describe('http', () => {
  it('GET /health with CORS for the Vite origin', async () => {
    const res = await fetch(`${server.url}/health`, { headers: { Origin: 'http://localhost:5173' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(await res.json()).toMatchObject({ ok: true, persistent: true });
    const evil = await fetch(`${server.url}/health`, { headers: { Origin: 'http://evil.example' } });
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('GET /leaderboard/:trackId returns an empty list for an unknown track and 404 for bad paths', async () => {
    const res = await fetch(`${server.url}/leaderboard/nothing-here`);
    expect(await res.json()).toEqual({ trackId: 'nothing-here', entries: [] });
    expect((await fetch(`${server.url}/leaderboard/../etc`)).status).toBe(404);
  });
});

describe('rooms', () => {
  it('creates by code, joins by code, assigns unique colours, sanitises names, migrates host', async () => {
    const net = netFor(server);
    const a = track(await net.createRoom('  Alice  '));
    expect(a.code).toMatch(ROOM_CODE_RE);
    const b = track(await netFor(server).joinByCode(a.code.toLowerCase(), '<script>Bob</script> the very long name'));
    const s = await waitState(a, (v) => Object.keys(v.players).length === 2);
    expect(s.code).toBe(a.code);
    expect(s.hostId).toBe(a.sessionId);
    expect(s.players[a.sessionId].name).toBe('Alice');
    const bob = s.players[b.sessionId].name;
    expect(bob.length).toBeLessThanOrEqual(16);
    expect(bob).not.toMatch(/[<>/]/);
    expect(s.players[a.sessionId].color).not.toBe(s.players[b.sessionId].color);
    expect(PALETTE).toContain(s.players[b.sessionId].color);
    expect(s.players[a.sessionId].twist).toBe('drift-charge');

    // colour already taken -> rejected, free colour -> applied
    const rej = waitMsg(b, 'rejected', (m) => m.reason === 'color-taken');
    b.setColor(s.players[a.sessionId].color);
    await rej;
    b.setColor(PALETTE[7]);
    await waitState(a, (v) => v.players[b.sessionId]?.color === PALETTE[7]);

    // non-host commands are rejected
    const notHost = waitMsg(b, 'rejected', (m) => m.reason === 'not-host');
    b.hostSetTrack('other-track', 2);
    await notHost;

    // host leaves -> b becomes host
    await a.leave();
    open.splice(open.indexOf(a), 1);
    await waitState(b, (v) => v.hostId === b.sessionId && Object.keys(v.players).length === 1);
  });

  it('rejects malformed / unknown codes', async () => {
    await expect(netFor(server).joinByCode('NOPE', 'x')).rejects.toThrow();
    await expect(netFor(server).joinByCode('ZZZ-000', 'x')).rejects.toThrow();
  });

  it('quick match pairs public rooms but never lands in a private code room', async () => {
    const priv = track(await netFor(server).createRoom('Private'));
    const q1 = track(await netFor(server).quickMatch('Q1'));
    const q2 = track(await netFor(server).quickMatch('Q2'));
    expect(q1.code).toMatch(ROOM_CODE_RE);
    expect(q2.code).toBe(q1.code);
    expect(q1.code).not.toBe(priv.code);
  });

  it('rate-limits messages', async () => {
    const a = track(await netFor(server).createRoom('Spam'));
    await waitState(a, () => true);
    await sleep(1200); // let the wrapper's own pings settle the bucket
    const pongs: number[] = [];
    const off = a.room.onMessage('pong', () => pongs.push(1)) as unknown as () => void;
    for (let i = 0; i < 40; i++) a.room.send('ping', { c: Date.now() });
    await sleep(300);
    off();
    expect(pongs.length).toBeGreaterThan(0);
    expect(pongs.length).toBeLessThanOrEqual(7);
  });
});

describe('race', () => {
  it('3 players: ready -> countdown -> racing -> checkpoints -> finish order -> results -> again', async () => {
    const a = track(await netFor(server).createRoom('Ann'));
    const b = track(await netFor(server).joinByCode(a.code, 'Ben'));
    const c = track(await netFor(server).joinByCode(a.code, 'Cat'));
    await waitState(a, (v) => Object.keys(v.players).length === 3);

    a.hostSetTrack('test-track', 2);
    await waitState(a, (v) => v.trackId === 'test-track' && v.laps === 2 && v.checkpointCount === TEST_CPS);

    // countdown is observed before racing
    const countdown = waitState(b, (v) => v.phase === 'countdown');
    await readyAndRace([a, b, c]);
    const cd = await countdown;
    expect(cd.countdownEndsAt).toBeGreaterThan(0);
    expect(cd.raceStartedAt).toBe(cd.countdownEndsAt);
    const grids = new Set(Object.values(cd.players).map((p) => p.grid));
    expect(grids.size).toBe(3);

    // motion is relayed to the other clients
    b.sendState(car(1, 2, 50), true);
    await waitState(a, (v) => Math.abs(v.players[b.sessionId].z - 2) < 1e-3);

    // a late joiner spectates
    const late = track(await netFor(server).joinByCode(a.code, 'Late'));
    const lv = await waitState(late, (v) => !!v.players[late.sessionId]);
    expect(lv.players[late.sessionId].spectator).toBe(true);

    const results = waitMsg(a, 'results');
    const laps = collect(a, 'lap');
    // Ben fastest, then Ann, then Cat
    await Promise.all([driveLaps(b, 2, 110), driveLaps(a, 2, 150), driveLaps(c, 2, 200)]);
    const r = await results;
    laps.stop();
    expect(r.results.map((e) => e.name)).toEqual(['Ben', 'Ann', 'Cat']);
    expect(r.results.map((e) => e.place)).toEqual([1, 2, 3]);
    for (const e of r.results) {
      expect(e.finishedMs).toBeGreaterThan(0);
      expect(e.bestLapMs).toBeGreaterThan(0);
      expect(e.bestLapMs).toBeLessThanOrEqual(e.finishedMs);
    }
    expect(r.results[0].finishedMs).toBeLessThan(r.results[1].finishedMs);
    expect(laps.items.length).toBe(6);

    const s = await waitState(a, (v) => v.phase === 'results');
    expect(s.players[a.sessionId].lap).toBe(2);
    expect(s.players[late.sessionId].finishedMs).toBe(-1);

    // validated results reach the leaderboard (sorted)
    const lb = (await (await fetch(`${server.url}/leaderboard/test-track`)).json()) as { entries: { name: string; trackId: string; totalMs: number; bestLapMs: number }[] };
    expect(lb.entries.map((e: { name: string }) => e.name)).toEqual(['Ben', 'Ann', 'Cat']);
    expect(lb.entries[0]).toMatchObject({ trackId: 'test-track', totalMs: r.results[0].finishedMs, bestLapMs: r.results[0].bestLapMs });

    // only the host can restart; everybody (incl. the late joiner) is back in the lobby
    const notHost = waitMsg(b, 'rejected', (m) => m.reason === 'not-host');
    b.again();
    await notHost;
    a.again();
    const lobby = await waitState(late, (v) => v.phase === 'lobby');
    expect(lobby.players[late.sessionId].spectator).toBe(false);
    expect(Object.values(lobby.players).every((p) => !p.ready && p.lap === 0 && p.finishedMs === -1)).toBe(true);
  });

  it('ignores checkpoints out of order and rejects implausibly fast ones', async () => {
    const a = track(await netFor(server).createRoom('Ord'));
    const b = track(await netFor(server).joinByCode(a.code, 'Er'));
    await waitState(a, (v) => Object.keys(v.players).length === 2);
    await readyAndRace([a, b]);

    // too fast: gate 1 right at the start (< min segment time)
    const fast = waitMsg(a, 'rejected', (m) => m.kind === 'checkpoint' && m.reason === 'too-fast');
    a.sendCheckpoint(1);
    await fast;

    await sleep(150);
    // skipping gate 1 / finish line first / bad index: all ignored
    const order = collect(b, 'rejected');
    b.sendCheckpoint(2);
    b.sendCheckpoint(0);
    b.sendCheckpoint(99);
    await sleep(150);
    order.stop();
    expect(order.items.map((m) => m.reason)).toEqual(['order', 'order', 'bad-index']);
    let s = await waitState(b, () => true);
    expect(s.players[b.sessionId].nextCp).toBe(1);
    expect(s.players[b.sessionId].lap).toBe(0);

    // in-order gate is accepted
    b.sendCheckpoint(1);
    s = await waitState(b, (v) => v.players[b.sessionId].nextCp === 2);
    expect(s.players[b.sessionId].lap).toBe(0);
    // duplicate of the gate just passed is ignored
    b.sendCheckpoint(1);
    await sleep(100);
    expect(b.state!.players[b.sessionId].nextCp).toBe(2);
  });

  it('rejects teleport and speed hacks, keeps the last valid pose, and keeps flagged runs off the leaderboard', async () => {
    const a = track(await netFor(server).createRoom('Hon'));
    const b = track(await netFor(server).joinByCode(a.code, 'Hax'));
    await waitState(a, (v) => Object.keys(v.players).length === 2);
    a.hostSetTrack('flag-track', 1);
    await waitState(a, (v) => v.trackId === 'flag-track');
    await readyAndRace([a, b]);

    b.sendState(car(0, 0, 100), true);
    await sleep(60);
    b.sendState(car(0, 3, 100), true);
    await waitState(a, (v) => Math.abs(v.players[b.sessionId].z - 3) < 1e-3);

    // teleport 100 m in 50 ms
    const tele = waitMsg(b, 'rejected', (m) => m.kind === 'state' && m.reason === 'teleport');
    await sleep(50);
    b.sendState(car(0, 103, 100), true);
    const t = await tele;
    expect(t.z).toBeCloseTo(3, 3);

    // speed hack
    const spd = waitMsg(b, 'rejected', (m) => m.kind === 'state' && m.reason === 'speed');
    await sleep(50);
    b.sendState(car(0, 4, 400), true);
    await spd;

    // velocity vector over the limit with a lying speedKmh is also caught
    const spd2 = waitMsg(b, 'rejected', (m) => m.kind === 'state' && m.reason === 'speed');
    await sleep(50);
    b.sendState({ ...car(0, 4, 100), vz: 340 / 3.6 }, true);
    await spd2;

    await sleep(100);
    const s = a.state!;
    expect(s.players[b.sessionId].z).toBeCloseTo(3, 3);
    expect(s.players[b.sessionId].speedKmh).toBeLessThanOrEqual(300);

    // a valid move from the last accepted pose is accepted again
    b.sendState(car(0, 5, 100), true);
    await waitState(a, (v) => Math.abs(v.players[b.sessionId].z - 5) < 1e-3);

    const results = waitMsg(a, 'results');
    await Promise.all([driveLaps(b, 1, 110), driveLaps(a, 1, 160)]);
    const r = await results;
    expect(r.results.map((e) => e.name)).toEqual(['Hax', 'Hon']);
    const lb = (await (await fetch(`${server.url}/leaderboard/flag-track`)).json()) as { entries: { name: string; trackId: string; totalMs: number; bestLapMs: number }[] };
    expect(lb.entries.map((e: { name: string }) => e.name)).toEqual(['Hon']);
  });

  it('drops racers who leave mid-race and still ends the race', async () => {
    const a = track(await netFor(server).createRoom('Stay'));
    const b = track(await netFor(server).joinByCode(a.code, 'Quit'));
    await waitState(a, (v) => Object.keys(v.players).length === 2);
    await readyAndRace([a, b]);
    await b.leave();
    open.splice(open.indexOf(b), 1);
    const results = waitMsg(a, 'results');
    await driveLaps(a, 1, 110);
    const r = await results;
    expect(r.results.map((e) => e.name)).toEqual(['Stay']);
  });
});

describe('force start', () => {
  // Dedicated server with a force-start delay long enough that the "too early" check cannot race the
  // timer, even under heavy load. All later steps wait on observed state / server replies, not sleeps.
  const FORCE_MS = 1500;
  let fs: RunningServer;
  const conns: RaceConnection[] = [];
  beforeAll(async () => { fs = await startTestServer({ room: { forceStartAfterMs: FORCE_MS } }); });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.leave().catch(() => {})));
    await fs.close();
  });

  it('host can force-start only after the force-start delay; unready players spectate', async () => {
    const a = await netFor(fs).createRoom('Host');
    conns.push(a);
    const b = await netFor(fs).joinByCode(a.code, 'Slow');
    conns.push(b);
    await waitState(a, (v) => Object.keys(v.players).length === 2);

    const nobody = waitMsg(a, 'rejected', (m) => m.reason === 'nobody-ready');
    a.hostStart();
    await nobody;

    a.setReady(true);
    const v = await waitState(a, (s) => s.forceStartAt > 0);
    expect(v.phase).toBe('lobby');
    // Server and test share the machine clock, so Date.now() is comparable with forceStartAt.
    expect(Date.now()).toBeLessThan(v.forceStartAt);
    const early = waitMsg(a, 'rejected', (m) => m.reason === 'force-start-too-early');
    a.hostStart();
    await early;
    expect(a.state!.phase).toBe('lobby');

    // Wait until the server-announced force-start time has passed, then start.
    const wait = v.forceStartAt - Date.now() + 20;
    if (wait > 0) await sleep(wait);
    const started = waitState(a, (x) => x.phase === 'countdown' || x.phase === 'racing', 5000, 'countdown');
    a.hostStart();
    const s = await started;
    expect(s.players[b.sessionId].spectator).toBe(true);
    expect(s.players[a.sessionId].spectator).toBe(false);

    // solo racer finishing ends the race
    await waitState(a, (x) => x.phase === 'racing', 5000, 'racing');
    const results = waitMsg(a, 'results', () => true, 10_000);
    await driveLaps(a, 1, 120);
    const r = await results;
    expect(r.results.map((e) => e.name)).toEqual(['Host']);
  });
});
