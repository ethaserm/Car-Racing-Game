import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_TRACK_ID, TRACKS } from '@racer/shared';
import type { RaceConnection } from '../../client/src/net/net';
import type { RunningServer } from '../src/app';
import { sharedCatalog } from '../src/sharedTracks';
import { minSegmentMs, DEFAULT_CHECKPOINT_RULES } from '../src/tracks';
import { car, netFor, readyAndRace, sleep, startTestServer, waitMsg, waitState } from './helpers';

describe('sharedCatalog', () => {
  it('exposes every shared track with gate geometry', () => {
    const cat = sharedCatalog();
    expect(cat.defaultTrackId).toBe(DEFAULT_TRACK_ID);
    for (const def of TRACKS) {
      const t = cat.get(def.id)!;
      expect(t.checkpointCount).toBeGreaterThanOrEqual(2);
      expect(t.checkpoints).toHaveLength(t.checkpointCount);
      expect(t.checkpointS![0]).toBe(0);
      expect(minSegmentMs(t, 0, 1, DEFAULT_CHECKPOINT_RULES)).toBeGreaterThan(300);
    }
    expect(cat.get('nope')).toBeNull();
  });
});

describe('gate proximity with real tracks', () => {
  let server: RunningServer;
  const conns: RaceConnection[] = [];
  beforeAll(async () => {
    server = await startTestServer({ catalog: sharedCatalog(), room: { rules: { ...DEFAULT_CHECKPOINT_RULES } } });
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.leave().catch(() => {})));
    await server.close();
  });

  it('rejects a checkpoint when the last accepted pose is far from the gate, accepts it near the gate', async () => {
    const a = await netFor(server).createRoom('Near');
    const b = await netFor(server).joinByCode(a.code, 'Far');
    conns.push(a, b);
    await waitState(a, (v) => Object.keys(v.players).length === 2);
    const cat = sharedCatalog();
    const t = cat.get(DEFAULT_TRACK_ID)!;
    await readyAndRace([a, b]);

    await sleep(minSegmentMs(t, 0, 1, DEFAULT_CHECKPOINT_RULES) + 100);
    a.sendState(car(0, 0, 0), true);
    const far = waitMsg(a, 'rejected', (m) => m.kind === 'checkpoint' && m.reason === 'far-from-gate');
    a.sendCheckpoint(1);
    await far;

    const g = t.checkpoints![1];
    const dist = Math.hypot(g.x, g.z);
    await sleep(Math.ceil((dist / 15) * 50) + 50); // stay within the 15 m / 50 ms jump limit
    a.sendState(car(g.x, g.z, 150), true);
    a.sendCheckpoint(1);
    const s = await waitState(a, (v) => v.players[a.sessionId].nextCp === 2);
    expect(s.players[a.sessionId].x).toBeCloseTo(g.x, 1);
  });
});
