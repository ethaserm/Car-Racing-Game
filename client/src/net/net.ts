/**
 * Typed wrapper around colyseus.js for the race room.
 *
 *   const net = connect();                       // ws://<page host>:2567 by default
 *   const race = await net.createRoom('Ana');    // or joinByCode('FOX-482', 'Ana') / quickMatch('Ana')
 *   race.onState((s) => render(s));
 *   race.sendState(car);                         // call every frame; throttled to 20 Hz
 */
import { Client, type Room } from 'colyseus.js';
import {
  DEFAULT_PORT, ROOM_CODE_RE, ROOM_NAME, STATE_INTERVAL_MS, normalizeRoomCode,
  type AbilityEventMsg, type AbilityUseMsg, type ClientMessages, type LapMsg, type PongMsg, type RaceView, type RejectedMsg, type ResultsMsg, type ServerMessages, type StateMsg,
} from './protocol';
import { RemoteCars, INTERP_DELAY_MS, type Pose } from './interp';

export * from './protocol';
export { RemoteCars, InterpBuffer, lerpAngle, wrapAngle, INTERP_DELAY_MS } from './interp';
export type { Pose, Snapshot } from './interp';

/** Anything car-like (the shared CarState satisfies this). */
export interface CarLike {
  x: number; y: number; z: number;
  heading: number; vx: number; vz: number;
  speedKmh: number; driftTier: number;
}

type Unsub = () => void;
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function defaultServerUrl(): string {
  const loc = (globalThis as { location?: { protocol: string; hostname: string } }).location;
  if (!loc) return `ws://localhost:${DEFAULT_PORT}`;
  const proto = loc.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${loc.hostname}:${DEFAULT_PORT}`;
}

export class NetClient {
  readonly client: Client;
  constructor(readonly url: string = defaultServerUrl()) {
    this.client = new Client(url);
  }

  /** Create a private room; others join it with `race.code`. */
  async createRoom(name: string, twist?: string): Promise<RaceConnection> {
    return new RaceConnection(await this.client.create(ROOM_NAME, { name, private: true, ...(twist ? { twist } : {}) }));
  }

  /** Join a room by its code ('fox-482' is accepted and normalised). */
  async joinByCode(code: string, name: string, twist?: string): Promise<RaceConnection> {
    const c = normalizeRoomCode(code);
    if (!ROOM_CODE_RE.test(c)) throw new Error(`invalid room code '${code}'`);
    return new RaceConnection(await this.client.joinById(c, { name, ...(twist ? { twist } : {}) }));
  }

  /** Join any public room with a free seat, or create a new public one. */
  async quickMatch(name: string, twist?: string): Promise<RaceConnection> {
    return new RaceConnection(await this.client.joinOrCreate(ROOM_NAME, { name, ...(twist ? { twist } : {}) }));
  }

  /** Re-attach after a dropped connection (token from `race.reconnectionToken`). */
  async reconnect(token: string): Promise<RaceConnection> {
    return new RaceConnection(await this.client.reconnect(token));
  }
}

export function connect(url?: string): NetClient {
  return new NetClient(url);
}

export class RaceConnection {
  private seq = 0;
  private lastSentAt = -Infinity;
  private clockOffset = 0;      // serverNow ~= Date.now() + clockOffset
  private bestRtt = Infinity;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private stateCbs = new Set<(s: RaceView) => void>();
  private latest: RaceView | null = null;
  readonly remotes: RemoteCars;

  constructor(readonly room: Room, interpDelayMs = INTERP_DELAY_MS) {
    this.remotes = new RemoteCars(interpDelayMs);
    room.onStateChange((state: unknown) => {
      const view = toView(state);
      this.latest = view;
      this.remotes.ingest(Object.values(view.players), now(), this.sessionId);
      for (const cb of this.stateCbs) cb(view);
    });
    room.onMessage('pong', (m: PongMsg) => this.onPong(m));
    // Register no-op handlers so colyseus.js does not warn about unhandled messages.
    for (const t of ['rejected', 'lap', 'results', 'ability'] as const) room.onMessage(t, () => {});
    this.ping();
    let n = 0;
    this.pingTimer = setInterval(() => { this.ping(); if (++n === 5) this.restartPing(5000); }, 500);
    room.onLeave(() => this.stopPing());
  }

  get sessionId(): string { return this.room.sessionId; }
  get code(): string { return this.room.roomId; }
  get reconnectionToken(): string { return this.room.reconnectionToken; }
  get state(): RaceView | null { return this.latest; }
  get isHost(): boolean { return this.latest?.hostId === this.sessionId; }

  // ---------- events ----------
  onState(cb: (s: RaceView) => void): Unsub {
    this.stateCbs.add(cb);
    if (this.latest) cb(this.latest);
    return () => { this.stateCbs.delete(cb); };
  }
  onRejected(cb: (m: RejectedMsg) => void): Unsub { return this.on('rejected', cb); }
  onLap(cb: (m: LapMsg) => void): Unsub { return this.on('lap', cb); }
  onResults(cb: (m: ResultsMsg) => void): Unsub { return this.on('results', cb); }
  /** Another racer fired their twist ability. */
  onAbility(cb: (m: AbilityEventMsg) => void): Unsub { return this.on('ability', cb); }
  onLeave(cb: (code: number) => void): Unsub {
    this.room.onLeave(cb);
    return () => this.room.onLeave.remove(cb);
  }
  onError(cb: (code: number, message?: string) => void): Unsub {
    this.room.onError(cb);
    return () => this.room.onError.remove(cb);
  }

  // ---------- clock ----------
  /** Estimated server epoch ms. */
  serverNow(): number { return Date.now() + this.clockOffset; }
  /** Race clock in ms (negative during countdown, 0 if no race). */
  raceTimeMs(): number {
    const s = this.latest;
    return s && s.raceStartedAt > 0 ? this.serverNow() - s.raceStartedAt : 0;
  }
  get rttMs(): number { return this.bestRtt; }

  // ---------- commands ----------
  /** Send the local car pose. Safe to call every frame: at most one message per 50 ms is sent. Returns true if sent. */
  sendState(car: CarLike, force = false): boolean {
    const t = now();
    if (!force && t - this.lastSentAt < STATE_INTERVAL_MS - 1) return false;
    this.lastSentAt = t;
    const msg: StateMsg = {
      seq: ++this.seq, t: Math.round(this.raceTimeMs()),
      x: car.x, y: car.y, z: car.z, heading: car.heading, vx: car.vx, vz: car.vz,
      speedKmh: car.speedKmh, driftTier: car.driftTier,
    };
    this.send('state', msg);
    return true;
  }
  sendCheckpoint(index: number, t = this.raceTimeMs()): void { this.send('checkpoint', { index, t: Math.round(t) }); }
  /**
   * Announce a legitimate teleport back onto the track (speed 0). The server accepts it at most once per
   * RESPAWN_COOLDOWN_MS and only near the last accepted checkpoint; otherwise it replies `rejected` (kind 'respawn').
   * The next sendState() is forced out so the new pose follows immediately.
   */
  sendRespawn(pose: { x: number; y: number; z: number; heading: number }): void {
    this.send('respawn', { x: pose.x, y: pose.y, z: pose.z, heading: pose.heading });
    this.lastSentAt = -Infinity;
  }
  setName(name: string): void { this.send('setName', { name }); }
  setColor(color: string): void { this.send('setColor', { color }); }
  setReady(ready = true, twist?: string): void { this.send('setReady', twist ? { ready, twist } : { ready }); }
  /** Change twist loadout (lobby / results only; the server rejects unknown twists with 'unknown-twist'). */
  setTwist(twist: string): void { this.send('setTwist', { twist }); }
  /** Announce a twist activation of the local car (relayed to the other racers). */
  sendAbility(m: AbilityUseMsg): void { this.send('ability', m); }
  hostSetTrack(trackId: string, laps: number): void { this.send('hostSetTrack', { trackId, laps }); }
  hostStart(): void { this.send('hostStart', {}); }
  again(): void { this.send('again', {}); }
  async leave(): Promise<void> {
    this.stopPing();
    this.stateCbs.clear();
    this.remotes.clear();
    await this.room.leave(true);
  }

  /** Interpolated poses of the other racers (100 ms behind). Call once per render frame. */
  remotePoses(atMs = now()): Map<string, Pose> { return this.remotes.sample(atMs); }

  // ---------- internals ----------
  private send<K extends keyof ClientMessages>(type: K, msg: ClientMessages[K]): void {
    this.room.send(type, msg);
  }
  private on<K extends keyof ServerMessages>(type: K, cb: (m: ServerMessages[K]) => void): Unsub {
    return this.room.onMessage(type, cb) as unknown as Unsub;
  }
  private ping(): void {
    try { this.send('ping', { c: Date.now() }); } catch { /* socket closing */ }
  }
  private onPong(m: PongMsg): void {
    const t = Date.now();
    const rtt = t - m.c;
    if (rtt < 0 || rtt > 10_000) return;
    // Keep the sample with the smallest round trip (least queueing noise), but let it age slowly.
    if (rtt <= this.bestRtt * 1.2 || !Number.isFinite(this.bestRtt)) {
      this.bestRtt = Math.min(rtt, Number.isFinite(this.bestRtt) ? this.bestRtt * 1.05 : rtt);
      this.clockOffset = m.s + rtt / 2 - t;
    }
  }
  private restartPing(everyMs: number): void {
    this.stopPing();
    this.pingTimer = setInterval(() => this.ping(), everyMs);
  }
  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }
}

/** Convert the decoded Colyseus state into a plain RaceView snapshot. */
export function toView(state: unknown): RaceView {
  const s = state as { toJSON?: () => unknown };
  return (typeof s?.toJSON === 'function' ? s.toJSON() : JSON.parse(JSON.stringify(state))) as RaceView;
}
