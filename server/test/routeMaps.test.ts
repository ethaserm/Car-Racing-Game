import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GOLDEN_PASS, getRouteTerrain, routeGateToCheckpoint } from '@racer/shared';
import type { RaceConnection } from '../../client/src/net/net';
import type { RunningServer } from '../src/app';
import { routeTrackInfo, sharedCatalog } from '../src/sharedTracks';
import { DEFAULT_CHECKPOINT_RULES, checkRespawn, minSegmentMs } from '../src/tracks';
import { car, collect, netFor, readyAndRace, sleep, startTestServer, waitMsg, waitState } from './helpers';

const G = GOLDEN_PASS.gates.length;

describe('route map catalog', () => {
  it('exposes hand-made and generated route maps as one-lap A-to-B tracks', () => {
    const cat = sharedCatalog();
    expect(cat.ids).toContain('route-golden-pass');
    const t = cat.get('route-golden-pass')!;
    expect(t.kind).toBe('route');
    expect(t.defaultLaps).toBe(1);
    expect(t.checkpointCount).toBe(G - 1);
    expect(t.checkpoints).toHaveLength(G - 1);
    expect(t.checkpoints![0]).toEqual({ x: GOLDEN_PASS.gates[G - 1].x, z: GOLDEN_PASS.gates[G - 1].z }); // finish
    for (let i = 0; i < G - 1; i++) {
      expect(minSegmentMs(t, (i - 1 + G - 1) % (G - 1), i, DEFAULT_CHECKPOINT_RULES)).toBeGreaterThan(500);
      expect(t.gateRadii![i]).toBeGreaterThan(GOLDEN_PASS.gates[1].halfWidth);
    }
    const gen = cat.get('gen-snow-12345-h')!;
    expect(gen.kind).toBe('route');
    expect(gen.checkpointCount).toBe(6);
    expect(cat.get('gen-snow-12345-x')).toBeNull();
  });

  it('respawns are only accepted on the ground next to the last gate passed', () => {
    const t = routeTrackInfo(GOLDEN_PASS);
    const ter = getRouteTerrain(GOLDEN_PASS);
    const g1 = GOLDEN_PASS.gates[1];
    const ok = { x: g1.x, y: ter.groundAt(g1.x, g1.z), z: g1.z };
    expect(checkRespawn(t, 1, ok, 40, 45)).toBeNull();
    expect(checkRespawn(t, 1, { ...ok, y: ok.y + 10 }, 40, 45)).toBe('off-track');
    expect(checkRespawn(t, 2, ok, 40, 45)).toBe('far-from-checkpoint');
    const g0 = GOLDEN_PASS.gates[0];
    expect(checkRespawn(t, 0, { x: g0.x, y: ter.groundAt(g0.x, g0.z), z: g0.z }, 40, 45)).toBeNull(); // before gate 1: the start
  });
});

describe('route race on the server', () => {
  let server: RunningServer;
  const conns: RaceConnection[] = [];
  beforeAll(async () => {
    server = await startTestServer({ catalog: sharedCatalog(), room: { rules: { ...DEFAULT_CHECKPOINT_RULES } } });
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.leave().catch(() => {})));
    await server.close();
  });

  it('forces one lap, accepts gates crossed far off the road within the gate width, finishes at the last gate', async () => {
    const a = await netFor(server).createRoom('Cutter');
    const b = await netFor(server).joinByCode(a.code, 'Watcher');
    conns.push(a, b);
    await waitState(a, (v) => Object.keys(v.players).length === 2);
    a.hostSetTrack('route-golden-pass', 3);
    await waitState(a, (v) => v.trackId === 'route-golden-pass' && v.laps === 1 && v.checkpointCount === G - 1);
    await readyAndRace([a, b]);

    let px = 0, pz = 0;
    a.sendState(car(px, pz, 0), true);
    // gate 1 out of order is rejected
    const order = waitMsg(a, 'rejected', (m) => m.kind === 'checkpoint' && m.reason === 'order');
    a.sendCheckpoint(2);
    await order;

    const t = sharedCatalog().get('route-golden-pass')!;
    let lastAt = Date.now();
    for (let gi = 1; gi < G; gi++) {
      const g = GOLDEN_PASS.gates[gi];
      // cross 22 m off the gate centre (well off the road, still inside the 30 m half width)
      const tx = g.x + Math.cos(g.heading) * 22, tz = g.z - Math.sin(g.heading) * 22;
      const cp = routeGateToCheckpoint(gi, G);
      const dist = Math.hypot(tx - px, tz - pz);
      const minMs = minSegmentMs(t, (cp - 1 + G - 1) % (G - 1), cp, DEFAULT_CHECKPOINT_RULES);
      await sleep(Math.max(Math.ceil((dist / 14) * 50) + 60, minMs + 150 - (Date.now() - lastAt)));
      a.sendState(car(tx, tz, 200), true);
      px = tx; pz = tz;
      const rej = collect(a, 'rejected');
      const done = waitState(a, (v) => {
        const p = v.players[a.sessionId];
        return gi === G - 1 ? p.finishedMs >= 0 : p.nextCp === (cp + 1) % (G - 1);
      }, 4000, `gate ${gi}`);
      await sleep(80);
      a.sendCheckpoint(cp);
      try { await done; } catch (e) { throw new Error(`${(e as Error).message} rejected=${JSON.stringify(rej.items)}`); } finally { rej.stop(); }
      lastAt = Date.now();
    }
    const s = a.state!;
    expect(s.players[a.sessionId].lap).toBe(1);
    expect(s.players[a.sessionId].place).toBe(1);
  }, 30_000);
});
