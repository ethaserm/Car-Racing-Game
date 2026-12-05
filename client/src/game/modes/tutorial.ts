// First-run tutorial: a step machine driven only by ModeFrame (sim + HUD state), so it runs on today's circuits
// and on route maps later (ModeFrame.offPath / inShortcut carry the shortcut lesson on either).
import { DEFAULT_TRACK_ID } from '@racer/shared';
import { createTutorialOverlay, type TutorialView } from '../../ui/screens/tutorial';
import type { ModeContext, ModeController, ModeFrame } from './types';

export const TUTORIAL_DONE_KEY = 'racer.tutorialDone';
/** Easiest existing track: wide road, gentle sweepers, grass inside every bend. Swap for a route map later. */
export const TUTORIAL_TRACK_ID = DEFAULT_TRACK_ID;

export const tutorialDone = (): boolean => { try { return localStorage.getItem(TUTORIAL_DONE_KEY) === '1'; } catch { return true; } };
export const setTutorialDone = (): void => { try { localStorage.setItem(TUTORIAL_DONE_KEY, '1'); } catch { /* private mode */ } };

export type StepId = 'drive' | 'drift' | 'boost' | 'jump' | 'shortcut' | 'done';
export const STEPS: readonly Exclude<StepId, 'done'>[] = ['drive', 'drift', 'boost', 'jump', 'shortcut'];

const DRIVE_KMH = 80;
const DRIFT_TIER = 2;
/** After a step is cleared, its "Nice!" stays up this long before the next one appears. */
const CELEBRATE_MS = 1100;

export interface TutorialState {
  step: StepId;
  /** 0..1 progress within the step. */
  progress: number;
  hint: string | null;
  /** ms left on the "cleared" celebration of the previous step (0 = none). */
  celebrateMs: number;
  cleared: StepId | null;
}

/** Pure step machine. Feed it every frame; `skip()` clears the current step (Enter). */
export function createTutorialMachine(kind: 'circuit' | 'route' = 'circuit') {
  let i = 0;
  let st: TutorialState = { step: STEPS[0], progress: 0, hint: null, celebrateMs: 0, cleared: null };
  // per-step accumulators
  let steerMs = 0, shiftNoDriftMs = 0, offMs = 0, wasOff = false, wasAir = false, prevBoost = 0, prevTier = 0, chargeLost = false;
  const resetAcc = () => { steerMs = 0; shiftNoDriftMs = 0; offMs = 0; wasOff = false; wasAir = false; chargeLost = false; };

  function clear() {
    const done = STEPS[i];
    i++;
    resetAcc();
    st = { step: i < STEPS.length ? STEPS[i] : 'done', progress: 0, hint: null, celebrateMs: CELEBRATE_MS, cleared: done };
  }

  function update(f: ModeFrame, dtMs: number): TutorialState {
    if (st.celebrateMs > 0) st = { ...st, celebrateMs: Math.max(0, st.celebrateMs - dtMs) };
    const car = f.car;
    // boost edge is tracked every frame so a release right as the drift step clears still counts for "boost"
    const boostFired = car.boostLeft > 0 && prevBoost <= 0;
    if (prevTier > 0 && car.driftTier === 0 && !boostFired && !car.drifting) chargeLost = true;
    prevBoost = car.boostLeft;
    prevTier = car.driftTier;
    if (f.paused || f.finished || st.step === 'done') return st;
    let hint: string | null = null;
    switch (st.step) {
      case 'drive': {
        if (Math.abs(f.input.steer) > 0.2 && car.speedKmh > 10) steerMs += dtMs;
        const p = Math.min(1, car.speedKmh / DRIVE_KMH) * 0.7 + Math.min(1, steerMs / 300) * 0.3;
        if (car.speedKmh >= DRIVE_KMH && steerMs < 300) hint = 'Now steer a little with A / D';
        st = { ...st, progress: p, hint };
        if (car.speedKmh >= DRIVE_KMH && steerMs >= 300) clear();
        break;
      }
      case 'drift': {
        shiftNoDriftMs = f.input.drift && !car.drifting ? shiftNoDriftMs + dtMs : 0;
        if (shiftNoDriftMs > 500) hint = car.speedKmh < 70 ? 'Faster! Drifts start above 70 km/h' : 'Steer into the turn while holding Shift';
        else if (car.drifting && car.driftTier < DRIFT_TIER) hint = 'Keep holding Shift...';
        st = { ...st, progress: car.drifting ? Math.min(1, car.driftTime / 1.6) : 0, hint };
        if (car.driftTier >= DRIFT_TIER) clear();
        break;
      }
      case 'boost': {
        if (boostFired) { clear(); break; }
        if (car.drifting) hint = 'Let go of Shift now';
        else if (chargeLost) hint = 'Charge lost: drift again, then let go';
        st = { ...st, progress: car.drifting ? 0.5 : 0, hint };
        break;
      }
      case 'jump': {
        if (!car.grounded) wasAir = true;
        st = { ...st, progress: wasAir ? 0.6 : 0, hint: wasAir ? 'Air time!' : null };
        if (wasAir && car.grounded) clear();
        break;
      }
      case 'shortcut': {
        const off = kind === 'route' ? !!f.inShortcut : f.offPath;
        if (off) { offMs += dtMs; wasOff = true; }
        if (wasOff && !off && offMs >= 300) { clear(); break; }
        if (wasOff && !off) { wasOff = false; offMs = 0; } // just clipped the edge: try again
        st = { ...st, progress: Math.min(0.8, offMs / 300 * 0.8), hint: off ? 'Grass is slower: get back on the road' : null };
        break;
      }
    }
    return st;
  }

  return {
    update,
    skip() { if (st.step !== 'done') clear(); return st; },
    get state(): TutorialState { return st; },
    get index(): number { return Math.min(i, STEPS.length); },
  };
}

const COPY: Record<StepId, { title: string; body: (k: 'circuit' | 'route') => string; keys: string[][]; focus?: string }> = {
  drive: { title: 'Drive', body: () => 'Hold W or ↑ to go, steer with A / D or ← / →.', keys: [['W', 'A', 'S', 'D'], ['↑', '←', '↓', '→']], focus: '.hud-speed' },
  drift: { title: 'Drift', body: () => 'In a turn, hold Shift while steering. Watch the meter fill: blue, orange, purple.', keys: [['Shift']], focus: '.hud-drift' },
  boost: { title: 'Boost', body: () => 'Let go of Shift to fire the boost. The higher the tier, the bigger the kick.', keys: [['Shift']], focus: '.hud-drift' },
  jump: { title: 'Jump', body: () => 'Tap Space to hop. Use it over gaps, ramps and kerbs.', keys: [['Space']] },
  shortcut: {
    title: 'Shortcut',
    body: (k) => k === 'route'
      ? 'The easy path is slow. Cut across where the markers point, then rejoin the route.'
      : 'Cut a corner across the grass and come back onto the road. Off the road is slower, but a shorter line can win.',
    keys: [['A', 'D'], ['←', '→']],
  },
  done: { title: "You're ready!", body: () => 'Finish the lap, or press Enter to pick a track.', keys: [['Enter']] },
};

export function tutorialView(st: TutorialState, index: number, kind: 'circuit' | 'route'): TutorialView {
  const c = COPY[st.step];
  return {
    step: st.step, index, total: STEPS.length, title: c.title, body: c.body(kind), keys: c.keys, progress: st.progress,
    hint: st.hint, focus: c.focus ?? null, cleared: st.celebrateMs > 0 && st.cleared ? COPY[st.cleared].title : null,
  };
}

/** Tutorial mode controller: machine + coach-mark overlay. */
export function createTutorialMode(): ModeController {
  let ctx: ModeContext | null = null;
  let overlay: ReturnType<typeof createTutorialOverlay> | null = null;
  let m = createTutorialMachine();
  let lastT = 0;
  let paused = true;
  const onKey = (e: KeyboardEvent) => {
    if (paused || e.repeat || (e.code !== 'Enter' && e.code !== 'NumpadEnter')) return;
    e.preventDefault();
    if (m.state.step === 'done') ctx?.exit();
    else m.skip();
  };
  return {
    id: 'tutorial',
    attach(c) {
      ctx = c;
      m = createTutorialMachine(c.kind);
      overlay = createTutorialOverlay(c.overlayRoot);
      setTutorialDone(); // shown once automatically; replayable from the title and Settings
      addEventListener('keydown', onKey);
    },
    update(f) {
      paused = f.paused;
      const dt = f.timeMs >= lastT ? Math.min(100, f.timeMs - lastT) : 0;
      lastT = f.timeMs;
      const st = m.update(f, dt);
      overlay?.render(tutorialView(st, m.index, ctx?.kind ?? 'circuit'), f.paused);
    },
    onRestart() { lastT = 0; },
    onFinish() {
      const all = m.state.step === 'done';
      return { title: all ? 'Tutorial complete!' : 'Lap run complete', notes: [all ? 'Replay the tutorial any time from the title screen or Settings.' : `Lessons cleared: ${m.index} of ${STEPS.length}`] };
    },
    dispose() {
      removeEventListener('keydown', onKey);
      overlay?.destroy();
      overlay = null;
      ctx = null;
    },
  };
}
