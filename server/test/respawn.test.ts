import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_TRACK_ID, getTrack, getTrackGeometry } from '@racer/shared';
import type { RaceConnection } from '../../client/src/net/net';
import type { RunningServer } from '../src/app';
import { sharedCatalog } from '../src/sharedTracks';
import { DEFAULT_CHECKPOINT_RULES } from '../src/tracks';
import { car, collect, netFor, readyAndRace, sleep, startTestServer, waitMsg, waitState } from './helpers';

const COOLDOWN_MS = 400;
const geo = getTrackGeometry(DEFAULT_TRACK_ID);
const def = getTrack(DEFAULT_TRACK_ID)!;
/** Centreline point at arc position s, optionally pushed sideways (right-hand normal) by `lateral` m. */
function onTrack(s: number, lateral = 0) {
  const p = geo.at(s);
  return { x: p.x + Math.cos(p.h) * lateral, y: 0, z: p.z - Math.sin(p.h) * lateral, heading: p.h };
}

let server: RunningServer;
const open: RaceConnection[] = [];
beforeAll(async () => {
  server = await startTestServer({
    catalog: sharedCatalog(),
    room: { rules: { ...DEFAULT_CHECKPOINT_RULES }, respawnCooldownMs: COOLDOWN_MS },
  });
});
afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.leave().catch(() => {})));
  await sleep(50);
});
afterAll(async () => { await server.close(); });

async function race(): Promise<[RaceConnection, RaceConnection]> {
  const a = await netFor(server).createRoom('Resp');
  const b = await netFor(server).joinByCode(a.code, 'Other');
  open.push(a, b);
  await waitState(a, (v) => Object.keys(v.players).length === 2);
  return [a, b];
}

describe('respawn', () => {
  it('is rejected outside a race', async () => {
    const [a] = await race();
    const rej = waitMsg(a, 'rejected', (m) => m.kind === 'respawn');
    a.sendRespawn(onTrack(0));
    expect((await rej).reason).toBe('bad-phase');
  });

  it('accepts a respawn onto the track near the last checkpoint as a legitimate teleport', async () => {
    const [a, b] = await race();
    await readyAndRace([a, b]);
    a.sendState(car(0, 0, 0), true);
    await waitState(b, (v) => v.players[a.sessionId].x === 0 && v.players[a.sessionId].z === 0);

    // 30 m behind the start line on the centreline: far beyond the per-50 ms teleport limit, but a valid respawn
    const target = onTrack(geo.lengthM - 30);
    const rejected = collect(a, 'rejected');
    a.sendRespawn(target);
    const s = await waitState(b, (v) => Math.abs(v.players[a.sessionId].x - target.x) < 1e-3);
    expect(s.players[a.sessionId].z).toBeCloseTo(target.z, 3);
    expect(s.players[a.sessionId].speedKmh).toBe(0);

    // motion continues from the respawn point without teleport rejections
    await sleep(60);
    a.sendState({ ...car(target.x, target.z + 1, 20), heading: target.heading }, true);
    await waitState(b, (v) => Math.abs(v.players[a.sessionId].z - (target.z + 1)) < 1e-3);
    rejected.stop();
    expect(rejected.items).toEqual([]);
  });

  it('rejects a second respawn within the cooldown and returns the last accepted pose', async () => {
    const [a, b] = await race();
    await readyAndRace([a, b]);
    const first = onTrack(geo.lengthM - 10);
    a.sendRespawn(first);
    await waitState(b, (v) => Math.abs(v.players[a.sessionId].x - first.x) < 1e-3);

    const again = onTrack(5);
    const rej = waitMsg(a, 'rejected', (m) => m.kind === 'respawn');
    a.sendRespawn(again);
    const r = await rej;
    expect(r.reason).toBe('too-frequent');
    expect(r.x).toBeCloseTo(first.x, 3);
    expect(r.z).toBeCloseTo(first.z, 3);
    await sleep(100);
    expect(a.state!.players[a.sessionId].x).toBeCloseTo(first.x, 3);

    // after the cooldown the same respawn is accepted
    await sleep(COOLDOWN_MS);
    a.sendRespawn(again);
    await waitState(b, (v) => Math.abs(v.players[a.sessionId].x - again.x) < 1e-3);
  });

  it('rejects respawns off the track or away from the last accepted checkpoint', async () => {
    const [a, b] = await race();
    await readyAndRace([a, b]);
    a.sendState(car(0, 0, 0), true);

    const off = waitMsg(a, 'rejected', (m) => m.kind === 'respawn');
    a.sendRespawn(onTrack(0, def.wallHalf + 3));
    const o = await off;
    expect(o.reason).toBe('off-track');
    expect(o.x).toBeCloseTo(0, 3);
    expect(o.z).toBeCloseTo(0, 3);

    const air = waitMsg(a, 'rejected', (m) => m.kind === 'respawn');
    a.sendRespawn({ ...onTrack(0), y: 50 });
    expect((await air).reason).toBe('off-track');

    // on the centreline, but half a lap from the last accepted gate (the start line)
    const far = waitMsg(a, 'rejected', (m) => m.kind === 'respawn');
    a.sendRespawn(onTrack(geo.lengthM / 2));
    expect((await far).reason).toBe('far-from-checkpoint');

    // rejected attempts do not start the cooldown: a valid one right after is accepted
    const ok = onTrack(0, def.wallHalf - 1);
    a.sendRespawn(ok);
    await waitState(b, (v) => Math.abs(v.players[a.sessionId].x - ok.x) < 1e-3);
  });
});
