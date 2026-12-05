// Daily challenge: everything is a pure function of the UTC calendar date, so every client (and the server)
// agrees on today's track, route seed and twist without talking to each other.

/** Twists a daily challenge may roll. Only the default exists today; abilities land later. */
export const DAILY_TWISTS = ['drift-charge'] as const;

export interface DailyChallenge {
  /** UTC date, YYYY-MM-DD. */
  date: string;
  /** Leaderboard / storage key: `daily-YYYY-MM-DD` (matches the server's /leaderboard/:id pattern). */
  key: string;
  /** 32-bit unsigned seed for the day. */
  seed: number;
  trackId: string;
  /** Seed for a generated route map (consumed once the route-map engine exists). */
  routeSeed: number;
  twist: string;
}

/** YYYY-MM-DD of `date` in UTC. Accepts a Date, epoch ms, or an ISO date string. */
export function utcDateString(date: Date | number | string): string {
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    if (new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw new Error(`invalid date: ${date}`);
    return date;
  }
  const d = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(d.getTime())) throw new Error(`invalid date: ${String(date)}`);
  return d.toISOString().slice(0, 10);
}

export const dailyKey = (date: Date | number | string): string => `daily-${utcDateString(date)}`;

/** FNV-1a 32-bit hash, then a murmur3 finaliser for better low-bit mixing. */
function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Deterministic 32-bit seed for a UTC calendar day. Same day => same seed everywhere. */
export function dailySeed(date: Date | number | string): number {
  return hash32(`racer-daily:${utcDateString(date)}`);
}

const DAY_MS = 86_400_000;

const dayIndex = (day: string): number => Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS);

/** Small seeded PRNG (mulberry32) for the per-block shuffle. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function blockOrder(block: number, n: number): number[] {
  const order = Array.from({ length: n }, (_, i) => i);
  const r = rng(hash32(`racer-daily-block:${n}:${block}`));
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  return order;
}

/**
 * Track index for a day. Days are grouped in blocks of n consecutive days; each block is a seeded shuffle of all
 * n tracks (every track once per block), and a block never starts with the track the previous block ended on, so
 * the same track never runs two days in a row.
 */
function trackIndex(day: string, n: number): number {
  if (n <= 1) return 0;
  const d = dayIndex(day);
  if (n === 2) return ((d % 2) + 2) % 2;
  const block = Math.floor(d / n), pos = d - block * n;
  const order = blockOrder(block, n);
  if (order[0] === blockOrder(block - 1, n)[n - 1]) [order[0], order[1]] = [order[1], order[0]];
  return order[pos];
}

/**
 * Today's challenge. `trackIds` is the pool to choose from (pass the shared TRACKS ids; route maps later).
 * The track never repeats on two consecutive days when the pool has more than one entry, and every track comes
 * up once in each block of trackIds.length days.
 */
export function dailyChallenge(
  date: Date | number | string, trackIds: readonly string[], twists: readonly string[] = DAILY_TWISTS,
): DailyChallenge {
  if (trackIds.length === 0) throw new Error('dailyChallenge needs at least one track');
  const day = utcDateString(date);
  const seed = dailySeed(day);
  const trackId = trackIds[trackIndex(day, trackIds.length)];
  return {
    date: day, key: `daily-${day}`, seed, trackId,
    routeSeed: hash32(`racer-route:${day}:${seed}`),
    twist: twists.length ? twists[(seed >>> 16) % twists.length] : 'drift-charge',
  };
}

/** Milliseconds until the next UTC midnight (when the next daily unlocks). */
export function msUntilNextDaily(now: Date | number = Date.now()): number {
  const t = now instanceof Date ? now.getTime() : now;
  return DAY_MS - (((t % DAY_MS) + DAY_MS) % DAY_MS);
}
