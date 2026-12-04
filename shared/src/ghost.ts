import type { CarState } from './types';

export type GhostFrame = { t: number; x: number; y: number; z: number; heading: number };
export type GhostRun = { trackId: string; totalMs: number; frames: GhostFrame[] };

export const GHOST_MAX_FRAMES = 20000;
const TAIL_MS = 500;
const TWO_PI = Math.PI * 2;

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function createRecorder(trackId: string, sampleHz = 20) {
  const interval = 1000 / sampleHz;
  let frames: GhostFrame[] = [];
  let lastT = -Infinity;
  return {
    sample(timeMs: number, car: CarState): void {
      if (frames.length >= GHOST_MAX_FRAMES) return;
      if (timeMs - lastT < interval - 1e-6) return;
      lastT = timeMs;
      frames.push({ t: r3(timeMs), x: r3(car.x), y: r3(car.y), z: r3(car.z), heading: r3(car.heading) });
    },
    finish(totalMs: number): GhostRun {
      return { trackId, totalMs, frames: frames.slice() };
    },
    reset(): void {
      frames = [];
      lastT = -Infinity;
    },
  };
}

function lerpAngle(a: number, b: number, k: number): number {
  let d = (b - a) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  else if (d < -Math.PI) d += TWO_PI;
  return a + d * k;
}

export function sampleGhost(run: GhostRun, timeMs: number): GhostFrame | null {
  const f = run.frames;
  if (f.length === 0) return null;
  const first = f[0];
  const last = f[f.length - 1];
  if (timeMs < first.t || timeMs > last.t + TAIL_MS) return null;
  if (timeMs >= last.t) return { ...last, t: timeMs };
  let lo = 0;
  let hi = f.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (f[mid].t <= timeMs) lo = mid;
    else hi = mid;
  }
  const a = f[lo];
  const b = f[hi];
  const span = b.t - a.t;
  const k = span > 0 ? (timeMs - a.t) / span : 0;
  return {
    t: timeMs,
    x: a.x + (b.x - a.x) * k,
    y: a.y + (b.y - a.y) * k,
    z: a.z + (b.z - a.z) * k,
    heading: lerpAngle(a.heading, b.heading, k),
  };
}

export function serializeGhost(run: GhostRun): string {
  return JSON.stringify({
    trackId: run.trackId,
    totalMs: run.totalMs,
    frames: run.frames.map((g) => [g.t, g.x, g.y, g.z, g.heading]),
  });
}

export function parseGhost(s: string): GhostRun | null {
  try {
    const o = JSON.parse(s);
    if (!o || typeof o !== 'object' || typeof o.trackId !== 'string') return null;
    if (typeof o.totalMs !== 'number' || !Number.isFinite(o.totalMs)) return null;
    if (!Array.isArray(o.frames) || o.frames.length > GHOST_MAX_FRAMES) return null;
    const frames: GhostFrame[] = [];
    for (const row of o.frames) {
      if (!Array.isArray(row) || row.length !== 5) return null;
      for (const v of row) if (typeof v !== 'number' || !Number.isFinite(v)) return null;
      frames.push({ t: row[0], x: row[1], y: row[2], z: row[3], heading: row[4] });
    }
    return { trackId: o.trackId, totalMs: o.totalMs, frames };
  } catch {
    return null;
  }
}

export function pickBest(a: GhostRun | null, b: GhostRun): GhostRun {
  return a && a.totalMs <= b.totalMs ? a : b;
}
