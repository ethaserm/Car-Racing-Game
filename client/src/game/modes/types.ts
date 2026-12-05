// Game modes plug into a single-player session through this tiny contract. game.ts only knows ModeController and
// fills in a ModeContext / ModeFrame; everything mode-specific (tutorial coach marks, medals, daily boards) lives
// in client/src/game/modes/** and client/src/ui/screens/{tutorial,daily,modes}.ts.
//
// The frame deliberately describes the race in map-agnostic terms (checkpoints, "off the easy path", airborne) so
// the same modes run on today's circuits and on the route-map engine (A to B, gates, shortcuts) once it lands:
// the route-map game loop only has to fill the same fields.
import type { CarState, Input } from '@racer/shared';
import type { ResultsExtra } from '../../ui/hud';

export type { ResultsExtra };

/** Per-frame snapshot handed to the active mode (read-only; build a fresh object or reuse one, modes never keep it). */
export interface ModeFrame {
  readonly car: Readonly<CarState>;
  /** Player input this frame after pause/finish masking. */
  readonly input: Readonly<Input>;
  /** Race clock (ms) matching what the HUD shows. */
  readonly timeMs: number;
  readonly paused: boolean;
  readonly finished: boolean;
  /** Circuits: current lap (1-based) / laps. Route maps: 1 / 1. */
  readonly lap: number;
  readonly laps: number;
  /** Index of the next gate to cross and gates per lap (route maps: gates on the route, finish last). */
  readonly nextCheckpoint: number;
  readonly checkpoints: number;
  /** Off the easy path (grass on circuits, off the road ribbon on route maps). */
  readonly offPath: boolean;
  /** Route maps: inside a marked shortcut zone. Circuits: undefined. */
  readonly inShortcut?: boolean;
  /** Metres to the next gate along the path, null once finished. */
  readonly distanceToNextM: number | null;
}

/** What a mode can ask of the session. Stable for the session's lifetime. */
export interface ModeContext {
  readonly trackId: string;
  /** 'circuit' for the current lap tracks; 'route' for A-to-B route maps (not built yet). */
  readonly kind: 'circuit' | 'route';
  /** Element over the game canvas (inside the game host) to mount mode overlays into. */
  readonly overlayRoot: HTMLElement;
  /** Same as pressing R. */
  restart(): void;
  /** Ask the host to leave the race (track select / title). */
  exit(): void;
}

export interface RaceSummary { totalMs: number; lapTimes: number[]; bestMs: number | null }

export interface ModeController {
  readonly id: 'timeTrial' | 'tutorial' | 'daily';
  /** Called once when the session is ready (before the countdown). */
  attach(ctx: ModeContext): void;
  /** Every rendered frame (also while paused, with frame.paused = true). */
  update(frame: ModeFrame): void;
  /** The session restarted (R / Race again). */
  onRestart?(): void;
  /** The race finished; the returned extras are shown on the results card. */
  onFinish?(r: RaceSummary): ResultsExtra | null | void;
  dispose(): void;
}
