import { connect, type NetClient, type RaceConnection, type RaceView, type ServerMessages } from '../../client/src/net/net';
import { startServer, type RunningServer, type StartOptions } from '../src/app';
import { genericCatalog } from '../src/tracks';

export const TEST_TRACKS = ['test-track', 'flag-track', 'other-track'];
export const TEST_CPS = 4;
export const TEST_MIN_SEG_MS = 100;

export async function startTestServer(extra: Partial<StartOptions> = {}): Promise<RunningServer> {
  return startServer({
    port: 0,
    dbPath: ':memory:',
    catalog: genericCatalog({ ids: TEST_TRACKS, checkpointCount: TEST_CPS, defaultLaps: 1 }),
    ...extra,
    room: {
      countdownMs: 300,
      forceStartAfterMs: 400,
      reconnectSeconds: 0,
      rules: { fallbackMinSegmentMs: TEST_MIN_SEG_MS, plausibleMaxKmh: 320, gateRadiusM: 45 },
      ...extra.room,
    },
  });
}

export function netFor(server: RunningServer): NetClient {
  return connect(`ws://localhost:${server.port}`);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function waitState(conn: RaceConnection, pred: (s: RaceView) => boolean, timeoutMs = 5000, label = 'state'): Promise<RaceView> {
  return new Promise((resolve, reject) => {
    let off = () => {};
    const timer = setTimeout(() => { off(); reject(new Error(`timeout waiting for ${label}; last=${JSON.stringify(conn.state)}`)); }, timeoutMs);
    off = conn.onState((s) => {
      if (pred(s)) { clearTimeout(timer); queueMicrotask(() => off()); resolve(s); }
    });
  });
}

export function waitMsg<K extends keyof ServerMessages>(
  conn: RaceConnection, type: K, pred: (m: ServerMessages[K]) => boolean = () => true, timeoutMs = 5000,
): Promise<ServerMessages[K]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { off(); reject(new Error(`timeout waiting for message ${type}`)); }, timeoutMs);
    const off = conn.room.onMessage(type, (m: ServerMessages[K]) => {
      if (pred(m)) { clearTimeout(timer); off(); resolve(m); }
    }) as unknown as () => void;
  });
}

/** Collect every message of a type until the returned stop() is called. */
export function collect<K extends keyof ServerMessages>(conn: RaceConnection, type: K): { items: ServerMessages[K][]; stop: () => void } {
  const items: ServerMessages[K][] = [];
  const stop = conn.room.onMessage(type, (m: ServerMessages[K]) => { items.push(m); }) as unknown as () => void;
  return { items, stop };
}

export function car(x = 0, z = 0, speedKmh = 0) {
  return { x, y: 0, z, heading: 0, vx: 0, vz: speedKmh / 3.6, speedKmh, driftTier: 0 };
}

/**
 * Drive all gates for `laps` laps with `gapMs` between gates (gates 1..N-1 then 0). Each gate waits for the
 * server to confirm it (nextCp advances / finish) before the next gap starts, so network/CPU jitter can never
 * bunch two gates closer together than `gapMs` on the server and trip the min-segment-time check.
 */
export async function driveLaps(conn: RaceConnection, laps: number, gapMs: number, n = TEST_CPS): Promise<void> {
  for (let lap = 0; lap < laps; lap++) {
    for (let k = 1; k <= n; k++) {
      await sleep(gapMs);
      const gate = k % n;
      const doneLaps = lap + (gate === 0 ? 1 : 0);
      const confirmed = waitState(conn, (s) => {
        const p = s.players[conn.sessionId];
        return !!p && (p.finishedMs >= 0 || (p.lap === doneLaps && p.nextCp === (gate + 1) % n));
      }, 5000, `gate ${gate} lap ${lap}`);
      const rej = collect(conn, 'rejected');
      conn.sendCheckpoint(gate);
      try { await confirmed; } catch (e) { throw new Error(`${(e as Error).message}; rejected=${JSON.stringify(rej.items)}`); } finally { rej.stop(); }
    }
  }
}

export async function readyAndRace(conns: RaceConnection[]): Promise<void> {
  const racing = conns.map((c) => waitState(c, (s) => s.phase === 'racing', 5000, 'racing'));
  for (const c of conns) c.setReady(true);
  await Promise.all(racing);
}
