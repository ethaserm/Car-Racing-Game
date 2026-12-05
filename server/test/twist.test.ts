import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { RaceConnection } from '../../client/src/net/net';
import type { RunningServer } from '../src/app';
import { car, collect, netFor, readyAndRace, sleep, startTestServer, waitMsg, waitState } from './helpers';

let server: RunningServer;
const open: RaceConnection[] = [];
beforeAll(async () => { server = await startTestServer(); });
afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.leave().catch(() => {})));
  await sleep(50);
});
afterAll(async () => { await server.close(); });

async function pair(twistA?: string, twistB?: string): Promise<[RaceConnection, RaceConnection]> {
  const a = await netFor(server).createRoom('A', twistA);
  const b = await netFor(server).joinByCode(a.code, 'B', twistB);
  open.push(a, b);
  await waitState(a, (v) => Object.keys(v.players).length === 2);
  return [a, b];
}

describe('twist loadouts', () => {
  it('takes the twist from the join options; unknown or missing twists fall back to drift charge', async () => {
    const [a, b] = await pair('grapple', 'rocket-boots');
    const v = await waitState(a, (s) => s.players[a.sessionId]?.twist === 'grapple');
    expect(v.players[b.sessionId].twist).toBe('drift-charge');
    const c = await netFor(server).joinByCode(a.code, 'C');
    open.push(c);
    const w = await waitState(a, (s) => !!s.players[c.sessionId]);
    expect(w.players[c.sessionId].twist).toBe('drift-charge');
  });

  it('setTwist accepts known twists in the lobby and rejects unknown ones', async () => {
    const [a] = await pair();
    a.setTwist('paint');
    await waitState(a, (s) => s.players[a.sessionId].twist === 'paint');
    const rej = waitMsg(a, 'rejected', (m) => m.kind === 'command');
    a.setTwist('nitro');
    expect((await rej).reason).toBe('unknown-twist');
    expect(a.state!.players[a.sessionId].twist).toBe('paint');
  });

  it('setReady can carry the twist (backward compatible: optional)', async () => {
    const [a] = await pair();
    a.setReady(true, 'ghost-trail');
    const v = await waitState(a, (s) => s.players[a.sessionId].ready);
    expect(v.players[a.sessionId].twist).toBe('ghost-trail');
  });

  it('relays activations to rivals only, for the picked twist, at most once per cooldown', async () => {
    const [a, b] = await pair('ghost-trail');
    // not racing yet: ignored
    const early = collect(b, 'ability');
    a.sendAbility({ twist: 'ghost-trail', x: 0, z: 0, heading: 0 });
    await sleep(100);
    early.stop();
    expect(early.items).toEqual([]);

    await readyAndRace([a, b]);
    a.sendState(car(0, 0, 100), true);
    await sleep(60);
    const got = collect(b, 'ability');
    const own = collect(a, 'ability');
    a.sendAbility({ twist: 'grapple', x: 0, z: 0, heading: 0 }); // not this player's twist
    a.sendAbility({ twist: 'ghost-trail', x: 1, z: 2, heading: 0.5 });
    a.sendAbility({ twist: 'ghost-trail', x: 1, z: 3, heading: 0.5 }); // within cooldown
    await sleep(200);
    got.stop(); own.stop();
    expect(got.items).toEqual([{ id: a.sessionId, twist: 'ghost-trail', x: 1, z: 2, heading: 0.5 }]);
    expect(own.items).toEqual([]);
  });

  it('drift charge never sends network events', async () => {
    const [a, b] = await pair();
    await readyAndRace([a, b]);
    const got = collect(b, 'ability');
    a.sendAbility({ twist: 'drift-charge', x: 0, z: 0, heading: 0 });
    await sleep(100);
    got.stop();
    expect(got.items).toEqual([]);
  });
});
