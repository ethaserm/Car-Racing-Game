/**
 * Twist abilities: one per car, chosen in the loadout. Everything here is deterministic fixed-step code shared by
 * the client (prediction of the local car), the server (validation) and tests.
 */
import type { CarState, Input } from '../types';

export const TWIST_IDS = ['drift-charge', 'grapple', 'ghost-trail', 'paint'] as const;
export type TwistId = (typeof TWIST_IDS)[number];
export const DEFAULT_TWIST: TwistId = 'drift-charge';

export function isTwist(v: unknown): v is TwistId {
  return typeof v === 'string' && (TWIST_IDS as readonly string[]).includes(v);
}
/** Unknown / missing values fall back to the default twist. */
export function parseTwist(v: unknown): TwistId {
  return isTwist(v) ? v : DEFAULT_TWIST;
}

/**
 * Per-car ability state. Plain numbers so it copies, serialises and compares cheaply. The sim replaces the object
 * every step (copy-on-write), so a CarState is never mutated through a shared reference.
 */
export interface AbilityState {
  /** Cooldown left (s). The ability can fire when cd <= 0 and t <= 0. */
  cd: number;
  /** Active time left (s); 0 = idle. */
  t: number;
  /** Activation counter (rising edge => fx / net event). */
  uses: number;
  /** Grapple: target id ('' = none), last known target position, rope length (m). */
  tid: string; tx: number; tz: number; rope: number;
  /** Trail / paint: position of the last dropped hazard. */
  lx: number; lz: number;
  /** Status from rivals' traps: spin-out time left (s), spin direction (+-1), immunity left (s). */
  spin: number; spinDir: number; immune: number;
  /** Surface under the car last step: 1 = own paint, -1 = rival paint, 0 = plain. */
  surf: number;
  /** Top-speed bonus the ability grants for this step only (reset by the sim every step; not a boost). */
  bonus: number;
}

export function createAbilityState(): AbilityState {
  return { cd: 0, t: 0, uses: 0, tid: '', tx: 0, tz: 0, rope: 0, lx: 0, lz: 0, spin: 0, spinDir: 1, immune: 0, surf: 0, bonus: 0 };
}

/** Something a grapple can hook onto. Rival ids are prefixed 'r:', static anchors 'a:'. */
export interface GrappleTarget { id: string; x: number; z: number; rival?: boolean }

/** Surface modifiers from paint under the car. */
export interface SurfaceFx {
  /** Top-speed / acceleration bonus (+) or drag (-), as a fraction (0.1 = +10%). */
  bonus: number;
  /** Lateral grip multiplier. */
  grip: number;
  /** 1 own paint, -1 rival paint, 0 none. */
  tag: number;
}
export const NO_SURFACE: SurfaceFx = { bonus: 0, grip: 1, tag: 0 };

export type HazardDrop =
  | { kind: 'trail'; x: number; y: number; z: number }
  | { kind: 'paint'; x: number; y: number; z: number; heading: number };

/**
 * The world as one car sees it during a step. Supplied by the caller (client game loop, tests); omitted = no world
 * (no targets, no hazards), which is how plain time-trial physics and old tests run.
 */
export interface AbilityEnv {
  /** Grapple candidates (anchors + rivals). */
  targets(): readonly GrappleTarget[];
  /** Current position of a grapple target (null = gone). */
  targetPos(id: string): { x: number; z: number } | null;
  /** Drop a hazard owned by this car. */
  emit(h: HazardDrop): void;
  /** Paint under (x, z) from this car's point of view. */
  surface(x: number, z: number): SurfaceFx;
  /** A rival trail drop touching (x, z), or null. */
  trapAt(x: number, z: number): { x: number; z: number } | null;
}

/** Drift state machine events from the core sim, so Drift Charge can live behind the Ability interface. */
export interface DriftEvents {
  /** Drift began this step. */
  started: boolean;
  /** Drift ended this step: released by the player, or lost because the car got too slow. */
  ended: 'release' | 'slow' | null;
}

export interface TwistInfo {
  id: TwistId;
  name: string;
  /** One-line pitch for the loadout card. */
  blurb: string;
  /** How to use it. */
  how: string;
  /** Brand colour (HUD ring, particles). */
  color: string;
  /** Cooldown after use (s); 0 = always available. */
  cooldown: number;
  /** Active time (s); 0 = instant / continuous. */
  activeTime: number;
  /**
   * Minimum time between two activations (s), used by the server to reject spam. 0 = no network event
   * (Drift Charge is purely local).
   */
  minInterval: number;
}

export interface AbilityHud {
  /** 0..1 ring fill. */
  fill: number;
  state: 'ready' | 'active' | 'cooldown' | 'charging';
  /** Short status line, e.g. "Ready", "2.4 s". */
  label: string;
}

export interface Ability {
  readonly info: TwistInfo;
  /**
   * Called every fixed step after timers, jump and the core drift state machine, before planar dynamics.
   * `c` and `c.ab` are fresh copies owned by this step: mutate freely.
   */
  step(c: CarState, input: Input, dt: number, ev: DriftEvents, env: AbilityEnv | null): void;
  /** Optional: after positions were integrated (rope constraints). */
  post?(c: CarState, dt: number, env: AbilityEnv | null): void;
  /** HUD ring for this car. */
  hud(c: CarState): AbilityHud;
}
