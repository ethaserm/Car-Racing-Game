import { MAX_JUMP_M_PER_50MS, MAX_SPEED_CHECK_KMH, NAME_MAX, PALETTE } from '@racer/shared';
import type { RespawnMsg, StateMsg } from '@racer/shared';

// ---------- room codes ----------
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O to avoid confusion with 1/0
const activeCodes = new Set<string>();

export function randomCode(rand: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < 3; i++) s += LETTERS[Math.floor(rand() * LETTERS.length)];
  s += '-';
  for (let i = 0; i < 3; i++) s += String(Math.floor(rand() * 10));
  return s;
}

/** Reserve a code that is unique among live rooms in this process. */
export function reserveCode(rand: () => number = Math.random): string {
  for (let i = 0; i < 1000; i++) {
    const c = randomCode(rand);
    if (!activeCodes.has(c)) { activeCodes.add(c); return c; }
  }
  throw new Error('room code space exhausted');
}
export function releaseCode(code: string): void { activeCodes.delete(code); }
export function isCodeActive(code: string): boolean { return activeCodes.has(code); }

// ---------- names / colours ----------
export function sanitizeName(raw: unknown, fallback = 'Racer'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N} _\-.]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  const cut = Array.from(cleaned).slice(0, NAME_MAX).join('').trim();
  return cut.length > 0 ? cut : fallback;
}

export function isPaletteColor(c: unknown): c is string {
  return typeof c === 'string' && (PALETTE as readonly string[]).includes(c.toLowerCase());
}

export function firstFreeColor(taken: Iterable<string>): string {
  const used = new Set(taken);
  return PALETTE.find((c) => !used.has(c)) ?? PALETTE[0];
}

// ---------- rate limiting ----------
export interface BucketSpec { capacity: number; perSec: number }

/** Token bucket per (key). `take()` returns false when the caller is over its budget. */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; last: number }>();
  constructor(private specs: Record<string, BucketSpec>, private now: () => number = Date.now) {}
  take(key: string, type: string): boolean {
    const spec = this.specs[type] ?? this.specs.default;
    if (!spec) return true;
    const id = `${key}\u0000${type}`;
    const t = this.now();
    let b = this.buckets.get(id);
    if (!b) { b = { tokens: spec.capacity, last: t }; this.buckets.set(id, b); }
    b.tokens = Math.min(spec.capacity, b.tokens + ((t - b.last) / 1000) * spec.perSec);
    b.last = t;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
  forget(key: string): void {
    const prefix = `${key}\u0000`;
    for (const k of this.buckets.keys()) if (k.startsWith(prefix)) this.buckets.delete(k);
  }
}

export const RATE_LIMITS: Record<string, BucketSpec> = {
  state: { capacity: 10, perSec: 25 },      // 20 Hz nominal + jitter slack
  checkpoint: { capacity: 6, perSec: 5 },
  respawn: { capacity: 5, perSec: 1 },      // the 3 s respawn cooldown is enforced by the room (with a reply)
  ping: { capacity: 5, perSec: 2 },
  setName: { capacity: 4, perSec: 1 },
  setColor: { capacity: 4, perSec: 1 },
  setReady: { capacity: 4, perSec: 2 },
  hostSetTrack: { capacity: 4, perSec: 1 },
  hostStart: { capacity: 3, perSec: 1 },
  again: { capacity: 3, perSec: 1 },
  default: { capacity: 4, perSec: 1 },
};

// ---------- motion sanity ----------
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function parseStateMsg(m: unknown): StateMsg | null {
  if (!m || typeof m !== 'object') return null;
  const o = m as Record<string, unknown>;
  const keys = ['seq', 't', 'x', 'y', 'z', 'heading', 'vx', 'vz', 'speedKmh', 'driftTier'] as const;
  for (const k of keys) if (!finite(o[k])) return null;
  const s = o as unknown as StateMsg;
  if (Math.abs(s.x) > 1e5 || Math.abs(s.y) > 1e4 || Math.abs(s.z) > 1e5) return null;
  return {
    seq: s.seq, t: s.t, x: s.x, y: s.y, z: s.z, heading: s.heading, vx: s.vx, vz: s.vz,
    speedKmh: s.speedKmh, driftTier: Math.max(0, Math.min(3, Math.round(s.driftTier))),
  };
}

/** Validate a 'respawn' message: finite x/y/z/heading within the world bounds. */
export function parseRespawnMsg(m: unknown): RespawnMsg | null {
  if (!m || typeof m !== 'object') return null;
  const o = m as Record<string, unknown>;
  if (!finite(o.x) || !finite(o.y) || !finite(o.z) || !finite(o.heading)) return null;
  if (Math.abs(o.x) > 1e5 || Math.abs(o.y) > 1e4 || Math.abs(o.z) > 1e5) return null;
  return { x: o.x, y: o.y, z: o.z, heading: o.heading };
}

export interface MotionLimits { maxSpeedKmh: number; maxJumpMPer50ms: number }
export const DEFAULT_MOTION_LIMITS: MotionLimits = { maxSpeedKmh: MAX_SPEED_CHECK_KMH, maxJumpMPer50ms: MAX_JUMP_M_PER_50MS };

export interface Pose { x: number; y: number; z: number }

/**
 * Returns null if the sample is plausible, otherwise a rejection reason.
 * `prev` is the last accepted pose and `elapsedMs` the server-side time since it was accepted.
 */
export function checkMotion(s: StateMsg, prev: Pose | null, elapsedMs: number, lim: MotionLimits = DEFAULT_MOTION_LIMITS): string | null {
  const vKmh = Math.hypot(s.vx, s.vz) * 3.6;
  if (s.speedKmh > lim.maxSpeedKmh || vKmh > lim.maxSpeedKmh) return 'speed';
  if (prev) {
    const d = Math.hypot(s.x - prev.x, s.y - prev.y, s.z - prev.z);
    const allowed = lim.maxJumpMPer50ms * Math.max(1, elapsedMs / 50);
    if (d > allowed) return 'teleport';
  }
  return null;
}
