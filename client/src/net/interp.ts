/**
 * Pure helpers for rendering remote cars: a snapshot buffer that is sampled a fixed delay (default 100 ms)
 * behind real time, with linear position interpolation and shortest-arc heading interpolation.
 * No DOM / network dependencies so it can be unit-tested anywhere.
 */

export interface Snapshot {
  /** Local receive time in ms (e.g. performance.now()). */
  t: number;
  x: number; y: number; z: number;
  heading: number;
  speedKmh: number;
  driftTier: number;
}

export type Pose = Omit<Snapshot, 't'>;

export const INTERP_DELAY_MS = 100;
const TWO_PI = Math.PI * 2;

/** Wrap an angle to [-PI, PI). */
export function wrapAngle(a: number): number {
  return a - TWO_PI * Math.floor((a + Math.PI) / TWO_PI);
}

/** Interpolate from a to b along the shorter arc. k = 0 -> a, k = 1 -> a + shortest delta (== b mod 2PI). */
export function lerpAngle(a: number, b: number, k: number): number {
  return a + wrapAngle(b - a) * k;
}

export function lerp(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}

export class InterpBuffer {
  private snaps: Snapshot[] = [];

  constructor(public readonly delayMs = INTERP_DELAY_MS, private readonly maxSnapshots = 32) {}

  get size(): number { return this.snaps.length; }

  /** Add a snapshot. Out-of-order (older) snapshots are dropped; equal timestamps replace. */
  push(s: Snapshot): void {
    const last = this.snaps[this.snaps.length - 1];
    if (last && s.t < last.t) return;
    if (last && s.t === last.t) this.snaps[this.snaps.length - 1] = { ...s };
    else this.snaps.push({ ...s });
    if (this.snaps.length > this.maxSnapshots) this.snaps.splice(0, this.snaps.length - this.maxSnapshots);
  }

  clear(): void { this.snaps = []; }

  /** Pose at `nowMs - delayMs`; clamps to the oldest / newest snapshot outside the buffered range. */
  sample(nowMs: number): Pose | null {
    const n = this.snaps.length;
    if (n === 0) return null;
    const rt = nowMs - this.delayMs;
    const first = this.snaps[0];
    if (n === 1 || rt <= first.t) return strip(first);
    const last = this.snaps[n - 1];
    if (rt >= last.t) return strip(last);
    let hi = 1;
    while (hi < n - 1 && this.snaps[hi].t < rt) hi++;
    const a = this.snaps[hi - 1], b = this.snaps[hi];
    const span = b.t - a.t;
    const k = span > 0 ? (rt - a.t) / span : 1;
    // discard snapshots that can never be needed again (keep one before the render time)
    if (hi - 1 > 0) this.snaps.splice(0, hi - 1);
    return {
      x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), z: lerp(a.z, b.z, k),
      heading: lerpAngle(a.heading, b.heading, k),
      speedKmh: lerp(a.speedKmh, b.speedKmh, k),
      driftTier: k < 0.5 ? a.driftTier : b.driftTier,
    };
  }
}

function strip(s: Snapshot): Pose {
  return { x: s.x, y: s.y, z: s.z, heading: s.heading, speedKmh: s.speedKmh, driftTier: s.driftTier };
}

interface RemoteLike { id: string; x: number; y: number; z: number; heading: number; speedKmh: number; driftTier: number; spectator?: boolean }

/** One InterpBuffer per remote player, fed from synced room state. */
export class RemoteCars {
  private buffers = new Map<string, InterpBuffer>();
  private lastKey = new Map<string, string>();

  constructor(private readonly delayMs = INTERP_DELAY_MS) {}

  /** Feed the current players (any iterable of plain player views). Players not present are dropped. */
  ingest(players: Iterable<RemoteLike>, nowMs: number, selfId?: string): void {
    const seen = new Set<string>();
    for (const p of players) {
      if (p.id === selfId || p.spectator) continue;
      seen.add(p.id);
      let buf = this.buffers.get(p.id);
      if (!buf) { buf = new InterpBuffer(this.delayMs); this.buffers.set(p.id, buf); }
      // Only push when the pose actually changed (state patches also fire for lap/ready changes).
      const key = `${p.x},${p.y},${p.z},${p.heading},${p.speedKmh},${p.driftTier}`;
      if (this.lastKey.get(p.id) === key && buf.size > 0) continue;
      this.lastKey.set(p.id, key);
      buf.push({ t: nowMs, x: p.x, y: p.y, z: p.z, heading: p.heading, speedKmh: p.speedKmh, driftTier: p.driftTier });
    }
    for (const id of this.buffers.keys()) {
      if (!seen.has(id)) { this.buffers.delete(id); this.lastKey.delete(id); }
    }
  }

  sample(nowMs: number): Map<string, Pose> {
    const out = new Map<string, Pose>();
    for (const [id, buf] of this.buffers) {
      const p = buf.sample(nowMs);
      if (p) out.set(id, p);
    }
    return out;
  }

  clear(): void { this.buffers.clear(); this.lastKey.clear(); }
}
