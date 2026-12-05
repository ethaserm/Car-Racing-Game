import { Room, type Client, type Delayed } from '@colyseus/core';
import {
  COUNTDOWN_MS, FORCE_START_AFTER_MS, MAX_LAPS, MAX_PLAYERS, MIN_LAPS, MIN_PLAYERS, PALETTE, RESPAWN_COOLDOWN_MS, RESPAWN_MAX_ARC_M,
  abilityUseAllowed, isTwist, parseTwist, type AbilityEventMsg,
  type CheckpointMsg, type HostSetTrackMsg, type LapMsg, type ResultsMsg, type RejectedMsg, type ResultEntry,
} from '@racer/shared';
import { PlayerState, RaceState } from './schema';
import {
  DEFAULT_MOTION_LIMITS, RATE_LIMITS, RateLimiter, checkMotion, firstFreeColor, isPaletteColor,
  parseRespawnMsg, parseStateMsg, releaseCode, reserveCode, sanitizeName, type MotionLimits, type Pose,
} from './util';
import { DEFAULT_CHECKPOINT_RULES, checkRespawn, minSegmentMs, type CheckpointRules, type TrackCatalog, type TrackInfo } from './tracks';
import type { Leaderboard } from './leaderboard';

export interface RaceRoomConfig {
  catalog: TrackCatalog;
  leaderboard: Leaderboard | null;
  countdownMs: number;
  forceStartAfterMs: number;
  /** Seconds a dropped client may reconnect before its seat is freed. */
  reconnectSeconds: number;
  /** After the first finisher, remaining racers get this long before the race is closed (DNF). */
  dnfAfterFirstMs: number;
  /** Hard cap on race duration. */
  maxRaceMs: number;
  rules: CheckpointRules;
  motion: MotionLimits;
  /** Consecutive rejected 'state' samples after which the server re-baselines at the client pose (player stays flagged). */
  rebaselineAfter: number;
  /** Minimum time between two accepted respawns of one player. */
  respawnCooldownMs: number;
  /** Max arc distance (m) between a respawn point and the player's last accepted checkpoint. */
  respawnMaxArcM: number;
  log: boolean;
}

export const DEFAULT_ROOM_CONFIG: Omit<RaceRoomConfig, 'catalog' | 'leaderboard'> = {
  countdownMs: COUNTDOWN_MS,
  forceStartAfterMs: FORCE_START_AFTER_MS,
  reconnectSeconds: 20,
  dnfAfterFirstMs: 60_000,
  maxRaceMs: 20 * 60_000,
  rules: DEFAULT_CHECKPOINT_RULES,
  motion: DEFAULT_MOTION_LIMITS,
  rebaselineAfter: 20,
  respawnCooldownMs: RESPAWN_COOLDOWN_MS,
  respawnMaxArcM: RESPAWN_MAX_ARC_M,
  log: false,
};

interface Internal {
  joinOrder: number;
  lastPose: Pose | null;
  lastHeading: number;
  lastPoseAt: number;
  lastSeq: number;
  rejectStreak: number;
  /** Race time (ms) of the last validated gate, and of the current lap start. */
  lastCpMs: number;
  lapStartMs: number;
  /** Server time (Date.now) of the last accepted respawn. */
  lastRespawnAt: number;
  /** Suspicious activity seen this race: result will not be stored on the leaderboard. */
  flagged: boolean;
  flagReasons: string[];
  /** Server time (Date.now) of the last relayed twist activation. */
  lastAbilityAt: number;
}

/** `twist` is optional (older clients omit it); unknown values fall back to the default twist. */
/** Garage car ids are cosmetic: accept any short lowercase slug (clients fall back to the default car for unknown ids). */
export function sanitizeCar(v: unknown): string {
  return typeof v === 'string' && /^[a-z0-9-]{1,24}$/.test(v) ? v : '';
}

export interface JoinOptions { name?: string; private?: boolean; twist?: string }

/** Build a RaceRoom class bound to a config (keeps server config out of client-controlled join options). */
export function makeRaceRoom(config: RaceRoomConfig) {
  return class ConfiguredRaceRoom extends RaceRoom {
    override cfg = config;
  };
}

export class RaceRoom extends Room<RaceState> {
  maxClients = MAX_PLAYERS;
  cfg!: RaceRoomConfig;

  private internal = new Map<string, Internal>();
  private limiter = new RateLimiter(RATE_LIMITS);
  private joinCounter = 0;
  private track!: TrackInfo;
  private countdownTimer: Delayed | null = null;
  private endTimer: Delayed | null = null;
  private capTimer: Delayed | null = null;
  private finishCount = 0;

  onCreate(options: JoinOptions = {}) {
    this.setState(new RaceState());
    const code = reserveCode();
    this.roomId = code;
    this.state.code = code;
    this.applyTrack(this.cfg.catalog.get(this.cfg.catalog.defaultTrackId) ?? { id: this.cfg.catalog.defaultTrackId, checkpointCount: 12, defaultLaps: 3 });
    this.state.laps = this.track.defaultLaps;
    this.patchRate = 50;
    void this.setMetadata({ code });
    if (options.private) void this.setPrivate(true);

    const on = <T>(type: string, fn: (client: Client, msg: T) => void) => {
      this.onMessage(type, (client: Client, msg: T) => {
        if (!this.limiter.take(client.sessionId, type)) return; // over budget: drop silently
        try { fn(client, msg); } catch (err) { if (this.cfg.log) console.error(`[room ${this.roomId}] ${type}`, err); }
      });
    };

    on<{ name?: unknown }>('setName', (c, m) => {
      const p = this.player(c); if (!p) return;
      p.name = sanitizeName(m?.name, p.name || 'Racer');
    });
    on<{ color?: unknown }>('setColor', (c, m) => {
      const p = this.player(c); if (!p) return;
      const col = typeof m?.color === 'string' ? m.color.toLowerCase() : '';
      if (!isPaletteColor(col)) return this.reject(c, 'command', 'bad-color');
      for (const other of this.state.players.values()) {
        if (other !== p && other.color === col) return this.reject(c, 'command', 'color-taken');
      }
      p.color = col;
    });
    on<{ ready?: unknown; twist?: unknown; car?: unknown }>('setReady', (c, m) => {
      const p = this.player(c); if (!p) return;
      if (m?.car !== undefined) p.car = sanitizeCar(m.car); // cosmetic garage car, any phase
      if (this.state.phase !== 'lobby' || p.spectator) return;
      if (isTwist(m?.twist)) p.twist = m.twist; // optional; unknown values are ignored here (setTwist reports them)
      p.ready = m?.ready !== false;
      this.updateReadyClock();
      this.maybeAutoStart();
    });
    on<{ twist?: unknown }>('setTwist', (c, m) => {
      const p = this.player(c); if (!p) return;
      if (!isTwist(m?.twist)) return this.reject(c, 'command', 'unknown-twist');
      if (this.state.phase !== 'lobby' && this.state.phase !== 'results') return this.reject(c, 'command', 'bad-phase');
      p.twist = m.twist;
    });
    on<unknown>('ability', (c, m) => this.handleAbility(c, m));
    on<HostSetTrackMsg>('hostSetTrack', (c, m) => {
      if (!this.isHost(c)) return this.reject(c, 'command', 'not-host');
      if (this.state.phase !== 'lobby' && this.state.phase !== 'results') return this.reject(c, 'command', 'bad-phase');
      const t = this.cfg.catalog.get(String(m?.trackId ?? ''));
      if (!t) return this.reject(c, 'command', 'unknown-track');
      const laps = Math.round(Number(m?.laps));
      this.applyTrack(t);
      // A-to-B route maps are always a single run from start to finish.
      this.state.laps = t.kind === 'route' ? 1 : Number.isFinite(laps) ? Math.max(MIN_LAPS, Math.min(MAX_LAPS, laps)) : t.defaultLaps;
    });
    on('hostStart', (c) => {
      if (!this.isHost(c)) return this.reject(c, 'command', 'not-host');
      if (this.state.phase !== 'lobby') return this.reject(c, 'command', 'bad-phase');
      const why = this.canStart(true);
      if (why) return this.reject(c, 'command', why);
      this.startCountdown();
    });
    on('again', (c) => {
      if (!this.isHost(c)) return this.reject(c, 'command', 'not-host');
      if (this.state.phase !== 'results') return this.reject(c, 'command', 'bad-phase');
      this.toLobby();
    });
    on<{ c?: unknown }>('ping', (c, m) => {
      c.send('pong', { c: Number(m?.c) || 0, s: Date.now() });
    });
    on<unknown>('state', (c, m) => this.handleState(c, m));
    on<CheckpointMsg>('checkpoint', (c, m) => this.handleCheckpoint(c, m));
    on<unknown>('respawn', (c, m) => this.handleRespawn(c, m));
  }

  onJoin(client: Client, options: JoinOptions = {}) {
    const p = new PlayerState();
    p.id = client.sessionId;
    p.name = sanitizeName(options?.name);
    p.twist = parseTwist(options?.twist);
    p.color = firstFreeColor(Array.from(this.state.players.values(), (q) => q.color));
    p.connected = true;
    p.spectator = this.state.phase !== 'lobby';
    this.state.players.set(client.sessionId, p);
    this.internal.set(client.sessionId, this.freshInternal(++this.joinCounter));
    if (!this.state.hostId) this.state.hostId = client.sessionId;
    this.log(`join ${p.name} (${client.sessionId})${p.spectator ? ' as spectator' : ''}`);
  }

  async onLeave(client: Client, consented: boolean) {
    const p = this.state.players.get(client.sessionId);
    if (!p) return;
    if (!consented && this.cfg.reconnectSeconds > 0) {
      p.connected = false;
      this.afterRosterChange();
      try {
        await this.allowReconnection(client, this.cfg.reconnectSeconds);
        const q = this.state.players.get(client.sessionId);
        if (q) q.connected = true;
        this.afterRosterChange();
        return;
      } catch { /* timed out */ }
    }
    this.removePlayer(client.sessionId);
  }

  onDispose() {
    releaseCode(this.state.code);
    this.log('disposed');
  }

  // ---------------- lobby / phases ----------------

  private applyTrack(t: TrackInfo) {
    this.track = t;
    this.state.trackId = t.id;
    this.state.checkpointCount = t.checkpointCount;
  }

  private activePlayers(): PlayerState[] {
    return Array.from(this.state.players.values()).filter((p) => p.connected && !p.spectator);
  }

  private updateReadyClock() {
    const anyReady = this.activePlayers().some((p) => p.ready);
    if (!anyReady) this.state.forceStartAt = 0;
    else if (this.state.forceStartAt === 0) this.state.forceStartAt = Date.now() + this.cfg.forceStartAfterMs;
  }

  /** Returns null if a start is allowed, else a reason. */
  private canStart(force: boolean): string | null {
    const active = this.activePlayers();
    if (active.length < MIN_PLAYERS) return 'not-enough-players';
    const ready = active.filter((p) => p.ready).length;
    if (ready === active.length) return null;
    if (!force) return 'not-all-ready';
    if (ready === 0) return 'nobody-ready';
    if (this.state.forceStartAt === 0 || Date.now() < this.state.forceStartAt) return 'force-start-too-early';
    return null;
  }

  private maybeAutoStart() {
    if (this.state.phase === 'lobby' && this.canStart(false) === null) this.startCountdown();
  }

  private startCountdown() {
    const now = Date.now();
    let grid = 0;
    const ordered = Array.from(this.state.players.values()).sort((a, b) => this.order(a) - this.order(b));
    for (const p of ordered) {
      // Unready players (force start) and disconnected players watch this race.
      p.spectator = p.spectator || !p.ready || !p.connected;
      p.lap = 0; p.nextCp = 1; p.finishedMs = -1; p.bestLapMs = -1; p.place = 0;
      p.grid = p.spectator ? 0 : grid++;
      const i = this.internal.get(p.id);
      if (i) Object.assign(i, this.freshInternal(i.joinOrder));
    }
    this.finishCount = 0;
    this.state.phase = 'countdown';
    this.state.countdownEndsAt = now + this.cfg.countdownMs;
    this.state.raceStartedAt = this.state.countdownEndsAt;
    this.countdownTimer = this.clock.setTimeout(() => this.startRace(), this.cfg.countdownMs);
    this.log(`countdown (${grid} racers)`);
  }

  private startRace() {
    this.countdownTimer = null;
    if (this.state.phase !== 'countdown') return;
    // The room clock only advances on ticks, so its timers can fire early relative to Date.now() when the
    // event loop is busy. Never go green before the announced countdownEndsAt (the race clock origin).
    const left = this.state.countdownEndsAt - Date.now();
    if (left > 0) {
      this.countdownTimer = this.clock.setTimeout(() => this.startRace(), left);
      return;
    }
    this.state.phase = 'racing'; // raceStartedAt was fixed to countdownEndsAt so all clients share one clock
    this.capTimer = this.clock.setTimeout(() => this.endRace('time-cap'), this.cfg.maxRaceMs);
    this.log('racing');
    this.checkRaceOver();
  }

  private raceMs(): number { return Date.now() - this.state.raceStartedAt; }

  private racers(): PlayerState[] {
    return Array.from(this.state.players.values()).filter((p) => !p.spectator);
  }

  private checkRaceOver() {
    if (this.state.phase === 'countdown') {
      if (!this.racers().some((p) => p.connected)) this.toLobby();
      return;
    }
    if (this.state.phase !== 'racing') return;
    const pending = this.racers().filter((p) => p.connected && p.finishedMs < 0);
    if (pending.length === 0) this.endRace('all-finished');
  }

  private endRace(reason: string) {
    if (this.state.phase !== 'racing') return;
    this.capTimer?.clear(); this.capTimer = null;
    this.endTimer?.clear(); this.endTimer = null;
    this.state.phase = 'results';
    const results = this.resultsList();
    const msg: ResultsMsg = { trackId: this.state.trackId, laps: this.state.laps, results };
    this.broadcast('results', msg);
    this.log(`results (${reason}): ${results.map((r) => `${r.place || 'DNF'} ${r.name}`).join(', ')}`);
  }

  private resultsList(): ResultEntry[] {
    return this.racers()
      .map((p) => ({ id: p.id, name: p.name, color: p.color, place: p.place, finishedMs: p.finishedMs, bestLapMs: p.bestLapMs }))
      .sort((a, b) => (a.place || 99) - (b.place || 99));
  }

  private toLobby() {
    this.countdownTimer?.clear(); this.countdownTimer = null;
    this.capTimer?.clear(); this.capTimer = null;
    this.endTimer?.clear(); this.endTimer = null;
    this.state.phase = 'lobby';
    this.state.countdownEndsAt = 0;
    this.state.raceStartedAt = 0;
    this.state.forceStartAt = 0;
    for (const p of this.state.players.values()) {
      p.ready = false; p.spectator = false;
      p.lap = 0; p.nextCp = 1; p.finishedMs = -1; p.bestLapMs = -1; p.place = 0;
      const i = this.internal.get(p.id);
      if (i) Object.assign(i, this.freshInternal(i.joinOrder));
    }
    this.log('lobby');
  }

  private removePlayer(id: string) {
    const p = this.state.players.get(id);
    this.state.players.delete(id);
    this.internal.delete(id);
    this.limiter.forget(id);
    if (p) this.log(`leave ${p.name} (${id})`);
    if (this.state.hostId === id) {
      const next = Array.from(this.state.players.values())
        .sort((a, b) => Number(b.connected) - Number(a.connected) || this.order(a) - this.order(b))[0];
      this.state.hostId = next ? next.id : '';
      if (next) this.log(`host -> ${next.name}`);
    }
    this.afterRosterChange();
  }

  private afterRosterChange() {
    if (this.state.phase === 'lobby') { this.updateReadyClock(); this.maybeAutoStart(); }
    else this.checkRaceOver();
  }

  // ---------------- motion ----------------

  private handleState(client: Client, raw: unknown) {
    const p = this.player(client); if (!p || p.spectator) return;
    const i = this.internal.get(client.sessionId)!;
    const s = parseStateMsg(raw);
    if (!s) return this.reject(client, 'state', 'malformed');
    if (s.seq <= i.lastSeq) return; // stale / duplicate
    i.lastSeq = s.seq;
    const now = Date.now();
    const why = checkMotion(s, i.lastPose, now - i.lastPoseAt, this.cfg.motion);
    if (why) {
      this.flag(i, why);
      i.rejectStreak++;
      if (i.rejectStreak < this.cfg.rebaselineAfter || why === 'speed') {
        const back: RejectedMsg = { kind: 'state', reason: why };
        if (i.lastPose) Object.assign(back, { x: i.lastPose.x, y: i.lastPose.y, z: i.lastPose.z, heading: i.lastHeading });
        client.send('rejected', back);
        return;
      }
      // Client keeps insisting (e.g. a respawn the server cannot verify): accept as new baseline, stay flagged.
    }
    i.rejectStreak = 0;
    i.lastPose = { x: s.x, y: s.y, z: s.z };
    i.lastHeading = s.heading;
    i.lastPoseAt = now;
    p.x = s.x; p.y = s.y; p.z = s.z;
    p.heading = s.heading;
    p.speedKmh = Math.max(0, s.speedKmh);
    p.driftTier = s.driftTier;
  }

  /**
   * A respawn is a teleport the client announces explicitly: accepted once per cooldown while racing, only onto
   * the track near the last accepted checkpoint. It becomes the new motion baseline (speed 0).
   */
  private handleRespawn(client: Client, raw: unknown) {
    const p = this.player(client); if (!p || p.spectator) return;
    const i = this.internal.get(client.sessionId)!;
    const deny = (reason: string) => {
      const back: RejectedMsg = { kind: 'respawn', reason };
      if (i.lastPose) Object.assign(back, { x: i.lastPose.x, y: i.lastPose.y, z: i.lastPose.z, heading: i.lastHeading });
      client.send('rejected', back);
    };
    const r = parseRespawnMsg(raw);
    if (!r) return deny('malformed');
    if (this.state.phase !== 'racing' || p.finishedMs >= 0) return deny('bad-phase');
    const now = Date.now();
    if (now - i.lastRespawnAt < this.cfg.respawnCooldownMs) return deny('too-frequent');
    const n = this.track.checkpointCount;
    const lastCp = (p.nextCp - 1 + n) % n;
    const radius = Math.max(this.cfg.rules.gateRadiusM, this.track.gateRadiusM ?? 0);
    const why = checkRespawn(this.track, lastCp, r, this.cfg.respawnMaxArcM, radius);
    if (why) return deny(why);
    i.lastRespawnAt = now;
    i.rejectStreak = 0;
    i.lastPose = { x: r.x, y: r.y, z: r.z };
    i.lastHeading = r.heading;
    i.lastPoseAt = now;
    p.x = r.x; p.y = r.y; p.z = r.z;
    p.heading = r.heading;
    p.speedKmh = 0;
    p.driftTier = 0;
  }

  // ---------------- twist abilities ----------------

  /**
   * A racer fired their twist (Grapple / Ghost Trail / Paint). Accepted only while racing, for the twist the player
   * picked in the lobby, near their last accepted pose, and no faster than the shared ability cooldowns allow; then
   * relayed to everyone else, whose clients replay the same shared ability code (trail / paint drops). Dropped
   * silently otherwise (it is cosmetic for the sender, the effects only exist on the other clients).
   */
  private handleAbility(client: Client, raw: unknown) {
    const p = this.player(client); if (!p || p.spectator) return;
    if (this.state.phase !== 'racing' || p.finishedMs >= 0) return;
    const m = raw as Record<string, unknown> | null;
    if (!m || typeof m !== 'object' || m.twist !== p.twist || !isTwist(m.twist)) return;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
    const x = num(m.x), z = num(m.z), heading = num(m.heading);
    if (!Number.isFinite(x + z + heading)) return;
    const i = this.internal.get(client.sessionId)!;
    const now = Date.now();
    if (!abilityUseAllowed(p.twist, now - i.lastAbilityAt)) return;
    if (i.lastPose && Math.hypot(i.lastPose.x - x, i.lastPose.z - z) > 30) return;
    i.lastAbilityAt = now;
    const ev: AbilityEventMsg = { id: p.id, twist: p.twist, x, z, heading };
    if (p.twist === 'grapple' && typeof m.tid === 'string' && m.tid.length <= 40) {
      const tx = num(m.tx), tz = num(m.tz);
      if (Number.isFinite(tx + tz)) Object.assign(ev, { tid: m.tid, tx, tz });
    }
    this.broadcast('ability', ev, { except: client });
  }

  // ---------------- checkpoints ----------------

  private handleCheckpoint(client: Client, m: CheckpointMsg) {
    const p = this.player(client); if (!p || p.spectator) return;
    if (this.state.phase !== 'racing' || p.finishedMs >= 0) return;
    const i = this.internal.get(client.sessionId)!;
    const index = Number(m?.index);
    const n = this.track.checkpointCount;
    if (!Number.isInteger(index) || index < 0 || index >= n) return this.reject(client, 'checkpoint', 'bad-index');
    if (index !== p.nextCp) {
      // Out of order or duplicate: ignored (no state change).
      return this.reject(client, 'checkpoint', 'order');
    }
    const t = this.raceMs();
    const prev = (index - 1 + n) % n;
    const minMs = minSegmentMs(this.track, prev, index, this.cfg.rules);
    if (t - i.lastCpMs < minMs) {
      this.flag(i, 'checkpoint-too-fast');
      return this.reject(client, 'checkpoint', 'too-fast');
    }
    const gate = this.track.checkpoints?.[index];
    if (gate) {
      // route gates are wide: each has its own radius covering its full width (no centreline assumption)
      const perGate = this.track.gateRadii?.[index];
      const radius = perGate !== undefined ? perGate : Math.max(this.cfg.rules.gateRadiusM, this.track.gateRadiusM ?? 0);
      if (!i.lastPose || Math.hypot(i.lastPose.x - gate.x, i.lastPose.z - gate.z) > radius) {
        this.flag(i, 'checkpoint-far');
        return this.reject(client, 'checkpoint', 'far-from-gate');
      }
    }
    i.lastCpMs = t;
    if (index !== 0) {
      p.nextCp = (index + 1) % n;
      return;
    }
    // Crossed the finish line after all gates: lap complete.
    const lapMs = t - i.lapStartMs;
    i.lapStartMs = t;
    p.lap += 1;
    p.nextCp = 1 % n;
    if (p.bestLapMs < 0 || lapMs < p.bestLapMs) p.bestLapMs = Math.round(lapMs);
    const lapMsg: LapMsg = { id: p.id, lap: p.lap, lapMs: Math.round(lapMs), bestLapMs: p.bestLapMs };
    this.broadcast('lap', lapMsg);
    if (p.lap >= this.state.laps) this.finish(p, i, t);
  }

  private finish(p: PlayerState, i: Internal, t: number) {
    p.finishedMs = Math.round(t);
    p.place = ++this.finishCount;
    this.log(`finish ${p.name} #${p.place} ${p.finishedMs}ms${i.flagged ? ` (flagged: ${i.flagReasons.join(',')})` : ''}`);
    if (!i.flagged && this.cfg.leaderboard && this.cfg.catalog.get(this.state.trackId)) {
      this.cfg.leaderboard.add({
        trackId: this.state.trackId, name: p.name, totalMs: p.finishedMs,
        bestLapMs: p.bestLapMs, createdAt: Date.now(),
      });
    }
    if (this.finishCount === 1 && !this.endTimer) {
      this.endTimer = this.clock.setTimeout(() => this.endRace('dnf-timeout'), this.cfg.dnfAfterFirstMs);
    }
    this.checkRaceOver();
  }

  // ---------------- helpers ----------------

  private freshInternal(joinOrder: number): Internal {
    return {
      joinOrder, lastPose: null, lastHeading: 0, lastPoseAt: 0, lastSeq: -Infinity, rejectStreak: 0,
      lastCpMs: 0, lapStartMs: 0, lastRespawnAt: -Infinity, flagged: false, flagReasons: [], lastAbilityAt: -Infinity,
    };
  }

  private flag(i: Internal, reason: string) {
    i.flagged = true;
    if (i.flagReasons.length < 16) i.flagReasons.push(reason);
  }

  private order(p: PlayerState): number { return this.internal.get(p.id)?.joinOrder ?? Infinity; }
  private player(c: Client): PlayerState | undefined { return this.state.players.get(c.sessionId); }
  private isHost(c: Client): boolean { return this.state.hostId === c.sessionId; }
  private reject(c: Client, kind: RejectedMsg['kind'], reason: string) { c.send('rejected', { kind, reason } satisfies RejectedMsg); }
  private log(msg: string) { if (this.cfg.log) console.log(`[room ${this.roomId}] ${msg}`); }

  /** Test/debug hook: whether a player has been flagged this race. */
  isFlagged(id: string): boolean { return this.internal.get(id)?.flagged ?? false; }
}

export { PALETTE };
