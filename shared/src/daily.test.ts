import { describe, expect, it } from 'vitest';
import { dailyChallenge, dailyKey, dailySeed, msUntilNextDaily, utcDateString } from './daily';
import { TRACKS } from './tracks';

const IDS = TRACKS.map((t) => t.id);
const day = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000);

describe('daily challenge', () => {
  it('uses the UTC calendar date', () => {
    expect(utcDateString(new Date('2026-12-05T23:59:59.999Z'))).toBe('2026-12-05');
    expect(utcDateString(new Date('2026-12-05T23:30:00-05:00'))).toBe('2026-12-06'); // already tomorrow in UTC
    expect(utcDateString('2026-12-05')).toBe('2026-12-05');
    expect(dailyKey('2026-12-05')).toBe('daily-2026-12-05');
    expect(dailyKey('2026-12-05')).toMatch(/^[a-z0-9-]{1,32}$/); // server leaderboard id pattern
    expect(() => utcDateString('2026-02-30')).toThrow();
    expect(() => utcDateString('nope')).toThrow();
  });

  it('is deterministic and stable across the whole day', () => {
    const a = dailySeed(new Date('2026-12-05T00:00:00Z'));
    expect(dailySeed(new Date('2026-12-05T13:37:00Z'))).toBe(a);
    expect(dailySeed('2026-12-05')).toBe(a);
    expect(dailySeed(Date.parse('2026-12-05T23:59:59Z'))).toBe(a);
    expect(Number.isInteger(a) && a >= 0 && a < 2 ** 32).toBe(true);
    expect(dailyChallenge('2026-12-05', IDS)).toEqual(dailyChallenge(new Date('2026-12-05T18:00:00Z'), IDS));
  });

  it('pins known values (changing the hash would reshuffle everyone\'s dailies)', () => {
    expect(dailySeed('2026-12-05')).toBe(2930306010);
    const snap = [0, 1, 2, 3, 4, 5].map((i) => dailyChallenge(day(i), ['a', 'b', 'c']).trackId).join('');
    expect(snap).toMatchInlineSnapshot(`"bcacab"`);
  });

  it('gives different seeds on different days', () => {
    const seeds = new Set(Array.from({ length: 365 }, (_, i) => dailySeed(day(i))));
    expect(seeds.size).toBe(365);
  });

  it('picks a known track, never the same two days running, and uses every track', () => {
    for (const pool of [IDS, ['a', 'b'], ['a', 'b', 'c', 'd', 'e']]) {
      const counts = new Map<string, number>();
      let prev = '';
      for (let i = 0; i < 400; i++) {
        const c = dailyChallenge(day(i), pool);
        expect(pool).toContain(c.trackId);
        expect(c.trackId).not.toBe(prev);
        prev = c.trackId;
        counts.set(c.trackId, (counts.get(c.trackId) ?? 0) + 1);
      }
      expect(counts.size).toBe(pool.length);
      for (const n of counts.values()) expect(n).toBeGreaterThan(400 / pool.length - 3);
    }
    expect(dailyChallenge(day(0), ['only']).trackId).toBe('only');
    expect(() => dailyChallenge(day(0), [])).toThrow();
  });

  it('carries a route seed, twist and key', () => {
    const c = dailyChallenge('2026-12-05', IDS);
    expect(c.key).toBe('daily-2026-12-05');
    expect(c.twist).toBe('drift-charge');
    expect(c.routeSeed).not.toBe(c.seed);
    expect(dailyChallenge('2026-12-05', IDS, ['x', 'y']).twist).toMatch(/^[xy]$/);
  });

  it('counts down to the next UTC midnight', () => {
    expect(msUntilNextDaily(Date.parse('2026-12-05T23:00:00Z'))).toBe(3_600_000);
    expect(msUntilNextDaily(Date.parse('2026-12-05T00:00:00Z'))).toBe(86_400_000);
  });
});
