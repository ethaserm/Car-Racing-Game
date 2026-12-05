// Time trial: solo against your best ghost (game.ts already records it and shows split deltas) plus medals.
import { medalTimes, nextMedal, recordFinish } from './medals';
import type { ModeContext, ModeController, ModeFrame, RaceSummary, ResultsExtra } from './types';

export interface TimeTrialOptions {
  /** Extra results lines / async lines (the daily mode adds its board here). */
  decorate?(r: RaceSummary, extra: ResultsExtra): ResultsExtra;
  id?: ModeController['id'];
}

/** Medal part of the results card for a finished run (also records the medal). */
export function medalResults(trackId: string, totalMs: number): ResultsExtra['medal'] | undefined {
  const times = medalTimes(trackId);
  if (!times) return undefined;
  const { before, after, earned } = recordFinish(trackId, totalMs);
  const up = nextMedal(earned);
  return {
    earned,
    held: after.medal,
    upgraded: after.medal !== before.medal,
    times,
    chase: up ? { medal: up, gapMs: Math.max(0, totalMs - times[up]) } : null,
  };
}

export function createTimeTrialMode(o: TimeTrialOptions = {}): ModeController {
  let ctx: ModeContext | null = null;
  return {
    id: o.id ?? 'timeTrial',
    attach(c) { ctx = c; },
    update(_f: ModeFrame) { /* the ghost + split deltas are drawn by the game HUD */ },
    onFinish(r) {
      if (!ctx) return null;
      const extra: ResultsExtra = { medal: medalResults(ctx.trackId, r.totalMs) };
      return o.decorate ? o.decorate(r, extra) : extra;
    },
    dispose() { ctx = null; },
  };
}
