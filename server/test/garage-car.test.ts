import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { RaceConnection } from '../../client/src/net/net';
import type { RunningServer } from '../src/app';
import { sanitizeCar } from '../src/RaceRoom';
import { netFor, sleep, startTestServer, waitState } from './helpers';

let server: RunningServer;
const open: RaceConnection[] = [];
beforeAll(async () => { server = await startTestServer(); });
afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.leave().catch(() => {})));
  await sleep(50);
});
afterAll(async () => { await server.close(); });

describe('garage car (cosmetic, optional field on setReady)', () => {
  it('defaults to empty and syncs the car id sent with setReady without changing ready', async () => {
    const a = await netFor(server).createRoom('A');
    const b = await netFor(server).joinByCode(a.code, 'B');
    open.push(a, b);
    const v0 = await waitState(b, (s) => !!s.players[a.sessionId]);
    expect(v0.players[a.sessionId].car).toBe('');
    a.room.send('setReady', { ready: false, car: 'buggy' });
    const v = await waitState(b, (s) => s.players[a.sessionId]?.car === 'buggy');
    expect(v.players[a.sessionId].ready).toBe(false);
    a.setReady(true); // older clients: no car field, car kept
    const w = await waitState(b, (s) => s.players[a.sessionId]?.ready === true);
    expect(w.players[a.sessionId].car).toBe('buggy');
  });

  it('sanitises car ids', () => {
    expect(sanitizeCar('muscle')).toBe('muscle');
    expect(sanitizeCar('<script>')).toBe('');
    expect(sanitizeCar(42)).toBe('');
    expect(sanitizeCar('x'.repeat(40))).toBe('');
  });
});
