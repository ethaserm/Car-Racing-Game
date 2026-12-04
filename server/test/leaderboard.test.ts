import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Leaderboard } from '../src/leaderboard';
import { checkMotion, randomCode, sanitizeName, RateLimiter } from '../src/util';
import { ROOM_CODE_RE } from '../../client/src/net/protocol';

const dir = mkdtempSync(join(tmpdir(), 'lb-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('Leaderboard', () => {
  it('persists to SQLite, sorts by total time and caps to the top 20', () => {
    const file = join(dir, 'lb.sqlite');
    const lb = new Leaderboard(file);
    expect(lb.persistent).toBe(true);
    for (let i = 0; i < 25; i++) lb.add({ trackId: 't', name: `p${i}`, totalMs: 100_000 - i * 100, bestLapMs: 30_000, createdAt: i });
    lb.add({ trackId: 'u', name: 'other', totalMs: 1, bestLapMs: 1, createdAt: 0 });
    const top = lb.top('t');
    expect(top).toHaveLength(20);
    expect(top[0].name).toBe('p24');
    expect(top.every((r, i) => i === 0 || top[i - 1].totalMs <= r.totalMs)).toBe(true);
    lb.close();

    const again = new Leaderboard(file);
    expect(again.top('t')[0]).toMatchObject({ trackId: 't', name: 'p24', totalMs: 97_600, bestLapMs: 30_000 });
    expect(again.top('t')).toHaveLength(20);
    again.add({ trackId: 't', name: 'fresh', totalMs: 1000, bestLapMs: 500, createdAt: 99 });
    expect(again.top('t').filter((r) => r.name === 'fresh')).toHaveLength(1);
    again.close();
  });

  it('works memory-only', () => {
    const lb = new Leaderboard(null);
    expect(lb.persistent).toBe(false);
    lb.add({ trackId: 't', name: 'a', totalMs: 5, bestLapMs: 5, createdAt: 0 });
    expect(lb.top('t')).toHaveLength(1);
  });
});

describe('util', () => {
  it('room codes are 3 letters + 3 digits', () => {
    for (let i = 0; i < 200; i++) expect(randomCode()).toMatch(ROOM_CODE_RE);
  });

  it('sanitises names', () => {
    expect(sanitizeName('  Ana  ')).toBe('Ana');
    expect(sanitizeName('<b>x</b>')).toBe('bxb');
    expect(sanitizeName('a'.repeat(40))).toHaveLength(16);
    expect(sanitizeName('\u0000\u0007')).toBe('Racer');
    expect(sanitizeName(42)).toBe('Racer');
    expect(sanitizeName('Zoë   Δ')).toBe('Zoë Δ');
  });

  it('checkMotion enforces speed and per-50ms jump limits', () => {
    const s = (x: number, speedKmh = 100) => ({ seq: 1, t: 0, x, y: 0, z: 0, heading: 0, vx: speedKmh / 3.6, vz: 0, speedKmh, driftTier: 0 });
    expect(checkMotion(s(0), null, 0)).toBeNull();
    expect(checkMotion(s(14), { x: 0, y: 0, z: 0 }, 50)).toBeNull();
    expect(checkMotion(s(16), { x: 0, y: 0, z: 0 }, 50)).toBe('teleport');
    expect(checkMotion(s(16), { x: 0, y: 0, z: 0 }, 10)).toBe('teleport');
    expect(checkMotion(s(29), { x: 0, y: 0, z: 0 }, 100)).toBeNull();
    expect(checkMotion(s(0, 301), null, 0)).toBe('speed');
  });

  it('RateLimiter refills over time', () => {
    let t = 0;
    const rl = new RateLimiter({ x: { capacity: 2, perSec: 10 } }, () => t);
    expect([rl.take('a', 'x'), rl.take('a', 'x'), rl.take('a', 'x')]).toEqual([true, true, false]);
    expect(rl.take('b', 'x')).toBe(true);
    t += 100;
    expect(rl.take('a', 'x')).toBe(true);
    expect(rl.take('a', 'x')).toBe(false);
  });
});
