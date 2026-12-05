import type { TwistId } from './abilities/types';

/**
 * Multiplayer wire protocol shared by the server (/server) and the client net layer (/client/src/net).
 * Pure types + constants only (no runtime deps), so both sides can import it.
 */

export const ROOM_NAME = 'race';
export const DEFAULT_PORT = 2567;

export type Phase = 'lobby' | 'countdown' | 'racing' | 'results';
/** Twist loadout id (see abilities/). Unknown values from older / newer clients fall back to 'drift-charge'. */
export type Twist = TwistId;

export const PALETTE = [
  '#e6194b', // red
  '#3cb44b', // green
  '#ffe119', // yellow
  '#4363d8', // blue
  '#f58231', // orange
  '#911eb4', // purple
  '#42d4f4', // cyan
  '#f032e6', // magenta
] as const;
export type PaletteColor = (typeof PALETTE)[number];

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 8;
export const NAME_MAX = 16;
export const MIN_LAPS = 1;
export const MAX_LAPS = 10;
export const COUNTDOWN_MS = 3000;
export const FORCE_START_AFTER_MS = 30_000;
export const STATE_HZ = 20;
export const STATE_INTERVAL_MS = 1000 / STATE_HZ;
/** Server sanity limits for client-authoritative motion. */
export const MAX_SPEED_CHECK_KMH = 300; // tier-3 drift boost can reach ~280 km/h
export const MAX_JUMP_M_PER_50MS = 15;
/** Minimum time between two accepted respawns of one player. */
export const RESPAWN_COOLDOWN_MS = 3000;
/** A respawn point must lie within this arc distance (m) of the player's last accepted checkpoint. */
export const RESPAWN_MAX_ARC_M = 40;

/** Room codes look like 'FOX-482'. */
export const ROOM_CODE_RE = /^[A-Z]{3}-\d{3}$/;
export function normalizeRoomCode(code: string): string {
  return String(code ?? '').trim().toUpperCase();
}

// ---------- client -> server messages ----------
export interface SetNameMsg { name: string }
export interface SetColorMsg { color: string }
/** `twist` is optional (older clients omit it); when present and known it also sets the player's twist. */
export interface SetReadyMsg {
  ready: boolean; twist?: string;
  /** Optional garage car id (cosmetic). Accepted in any phase, even when the ready flag itself is ignored. */
  car?: string;
}
/** Change twist loadout (lobby / results phase only). Unknown twists are rejected with 'unknown-twist'. */
export interface SetTwistMsg { twist: string }
/**
 * The local car fired its twist ability (Grapple / Ghost Trail / Paint; Drift Charge sends nothing). Pose at the
 * moment of activation; `tid` + target position for a grapple. The server checks twist + cooldown and relays it.
 */
export interface AbilityUseMsg { twist: string; x: number; z: number; heading: number; tid?: string; tx?: number; tz?: number }
export interface HostSetTrackMsg { trackId: string; laps: number }
/** Client-authoritative motion sample, sent at <= 20 Hz. `t` = client race clock in ms (diagnostic only). */
export interface StateMsg {
  seq: number; t: number;
  x: number; y: number; z: number;
  heading: number; vx: number; vz: number;
  speedKmh: number; driftTier: number;
}
/** Gate `index` was just crossed. Index 0 is the start/finish line. `t` = client race clock in ms (diagnostic). */
export interface CheckpointMsg { index: number; t: number }
export interface PingMsg { c: number }
/**
 * Legitimate teleport back onto the track (stuck / off-track / player pressed T). The server accepts it at most
 * once per RESPAWN_COOLDOWN_MS, only on the track (within wallHalf of the centreline) and near the player's last
 * accepted checkpoint; otherwise it answers `rejected` with kind 'respawn' and the last accepted pose.
 */
export interface RespawnMsg { x: number; y: number; z: number; heading: number }

export interface ClientMessages {
  setName: SetNameMsg;
  setColor: SetColorMsg;
  setReady: SetReadyMsg;
  setTwist: SetTwistMsg;
  ability: AbilityUseMsg;
  hostSetTrack: HostSetTrackMsg;
  hostStart: Record<string, never> | undefined;
  again: Record<string, never> | undefined;
  state: StateMsg;
  checkpoint: CheckpointMsg;
  respawn: RespawnMsg;
  ping: PingMsg;
}
export type ClientMessageType = keyof ClientMessages;

// ---------- server -> client messages ----------
export type RejectKind = 'state' | 'checkpoint' | 'command' | 'respawn';
/** Sent to the offending client only. For kinds 'state' and 'respawn' the last accepted pose is included (when known) so the client can snap back. */
export interface RejectedMsg {
  kind: RejectKind;
  reason: string;
  x?: number; y?: number; z?: number; heading?: number;
}
export interface PongMsg { c: number; s: number }
export interface LapMsg { id: string; lap: number; lapMs: number; bestLapMs: number }
export interface ResultEntry { id: string; name: string; color: string; place: number; finishedMs: number; bestLapMs: number }
export interface ResultsMsg { trackId: string; laps: number; results: ResultEntry[] }
/** Relayed twist activation of player `id` (never sent back to the player who fired it). */
export interface AbilityEventMsg { id: string; twist: Twist; x: number; z: number; heading: number; tid?: string; tx?: number; tz?: number }

export interface ServerMessages {
  rejected: RejectedMsg;
  pong: PongMsg;
  lap: LapMsg;
  results: ResultsMsg;
  ability: AbilityEventMsg;
}

// ---------- synced state (plain-object view of the Colyseus schema) ----------
export interface PlayerView {
  id: string;
  name: string;
  color: string;
  twist: Twist;
  /** Garage car id (cosmetic; '' or absent = default car). Older servers do not send it. */
  car?: string;
  ready: boolean;
  connected: boolean;
  /** True for late joiners / unready players during a race they are not part of. */
  spectator: boolean;
  /** Starting grid slot for the current race (0-based). */
  grid: number;
  /** Completed laps. */
  lap: number;
  /** Next expected checkpoint index (cycles 1..N-1, then 0 = finish line). */
  nextCp: number;
  /** Race time in ms when the player finished, or -1. */
  finishedMs: number;
  bestLapMs: number;
  /** Finishing position (1-based), 0 if not finished. */
  place: number;
  x: number; y: number; z: number;
  heading: number;
  speedKmh: number;
  driftTier: number;
}

export interface RaceView {
  code: string;
  phase: Phase;
  hostId: string;
  trackId: string;
  laps: number;
  checkpointCount: number;
  /** Server epoch ms. 0 when not applicable. */
  countdownEndsAt: number;
  raceStartedAt: number;
  /** Server epoch ms after which the host may force-start (0 = nobody ready yet). */
  forceStartAt: number;
  players: Record<string, PlayerView>;
}

export interface LeaderboardRow { trackId: string; name: string; totalMs: number; bestLapMs: number; createdAt: number }
