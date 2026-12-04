// Public audio API. All sound is procedural WebAudio (no assets). The AudioContext is created lazily on the first
// user gesture (pointerdown/keydown/touchstart), so every call before that is a harmless no-op (state is remembered).
//
//   import { audio } from '../audio';          // or createAudio() for a private instance
//   audio.setEngine(speedKmh, boosting);        // call once per frame while racing (loops fade if it stops)
//   audio.drift(tier, active);                  // tier 0..3
//   audio.tierUp(1|2|3); audio.boost(); audio.jump(); audio.land(intensity?); audio.click();
//   audio.startMusic('race'|'menu'); audio.stopMusic(); audio.setVolume(0..1);
import { AudioEngine } from './engine';
import type { MusicMode } from './music';

export type AudioEvent =
  | 'tierUp1' | 'tierUp2' | 'tierUp3' | 'boost' | 'jump' | 'land' | 'wallHit' | 'checkpoint' | 'lap' | 'finish'
  | 'countdownTick' | 'countdownGo' | 'respawn';

/** Per-frame state consumed by the engine/tyre/wind loops. */
export interface AudioFrame {
  speedKmh: number;
  throttle: number; // 0..1
  grounded: boolean;
  drifting: boolean;
  driftTier: number; // 0..3
  boostLeft: number; // >0 while boosting
  surface: 'road' | 'grass' | string;
  paused: boolean;
}

export type { MusicMode };

export interface Audio {
  /** Call every frame while racing. */
  setEngine(speedKmh: number, boosting: boolean, opts?: Partial<Pick<AudioFrame, 'throttle' | 'grounded' | 'surface'>>): void;
  drift(tier: number, active: boolean): void;
  tierUp(tier: 1 | 2 | 3): void;
  boost(): void;
  jump(): void;
  land(intensity?: number): void;
  click(): void;
  hover(): void;
  /** Any other one-shot (wallHit, checkpoint, lap, finish, countdownTick, countdownGo, respawn, ...). */
  event(e: AudioEvent, intensity?: number): void;
  startMusic(mode?: 'menu' | 'race'): void;
  stopMusic(): void;
  /** Silence engine loops (e.g. race ended / pause); setEngine() resumes them. */
  silence(): void;
  setVolume(v: number): void;
  getVolume(): number;
  /** Try to start the context now (must be inside a user gesture). Normally automatic. */
  unlock(): void;
  readonly ready: boolean;
  dispose(): void;
}

const VOL_KEY = 'racer.volume';
const readVolume = (): number => {
  try {
    const v = parseFloat(localStorage.getItem(VOL_KEY) ?? '');
    if (Number.isFinite(v)) return Math.min(1, Math.max(0, v));
  } catch { /* storage unavailable */ }
  return 0.8;
};

export function createAudio(): Audio {
  let engine: AudioEngine | null = null;
  let ctx: AudioContext | null = null;
  let volume = readVolume();
  let musicMode: MusicMode = 'off';
  let timer = 0;
  let disposed = false;
  const frame: AudioFrame = {
    speedKmh: 0, throttle: 0, grounded: true, drifting: false, driftTier: 0, boostLeft: 0, surface: 'road', paused: true,
  };
  let engineCalled = false;

  const gestures = ['pointerdown', 'keydown', 'touchstart'] as const;
  const onGesture = (): void => unlock();

  function unlock(): void {
    if (disposed) return;
    if (!engine) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      try {
        ctx = new AC();
        engine = new AudioEngine(ctx);
      } catch { ctx = null; engine = null; return; }
      engine.setVolume(volume);
      engine.setMusic(musicMode);
      timer = window.setInterval(() => engine?.pump(), 120);
    }
    if (ctx && ctx.state !== 'running') void ctx.resume().catch(() => { /* needs another gesture */ });
    if (ctx?.state === 'running') for (const g of gestures) window.removeEventListener(g, onGesture, true);
  }
  if (typeof window !== 'undefined') {
    for (const g of gestures) window.addEventListener(g, onGesture, true);
    window.addEventListener('racer:volume', (e) => api.setVolume((e as CustomEvent<number>).detail));
    document.addEventListener('visibilitychange', () => {
      if (!ctx) return;
      if (document.hidden) void ctx.suspend().catch(() => {});
      else void ctx.resume().catch(() => {});
    });
  }

  const flush = (dt = 1 / 60): void => { if (engine && engineCalled) engine.update(frame, dt); };

  const api: Audio = {
    setEngine(speedKmh, boosting, opts) {
      engineCalled = true;
      frame.speedKmh = speedKmh;
      frame.boostLeft = boosting ? 1 : 0;
      frame.paused = false;
      if (opts?.throttle !== undefined) frame.throttle = opts.throttle;
      else frame.throttle = Math.min(1, Math.abs(speedKmh) / 120) * 0.7 + (boosting ? 0.3 : 0);
      if (opts?.grounded !== undefined) frame.grounded = opts.grounded;
      if (opts?.surface !== undefined) frame.surface = opts.surface;
      flush();
    },
    drift(tier, active) {
      frame.drifting = active;
      frame.driftTier = Math.max(0, Math.min(3, tier | 0));
    },
    tierUp(tier) { engine?.event(`tierUp${Math.max(1, Math.min(3, tier | 0))}` as AudioEvent); },
    boost() { engine?.event('boost'); },
    jump() { frame.grounded = false; engine?.event('jump'); },
    land(intensity = 0.6) { frame.grounded = true; engine?.event('land', { intensity }); },
    click() { engine?.uiClick(); },
    hover() { engine?.uiHover(); },
    event(e, intensity) { engine?.event(e, intensity === undefined ? undefined : { intensity }); },
    startMusic(mode = 'race') { musicMode = mode; engine?.setMusic(mode); },
    stopMusic() { musicMode = 'off'; engine?.setMusic('off'); },
    silence() { frame.paused = true; frame.drifting = false; frame.boostLeft = 0; flush(); },
    setVolume(v) {
      if (!Number.isFinite(v)) return;
      volume = Math.min(1, Math.max(0, v));
      try { localStorage.setItem(VOL_KEY, String(Math.round(volume * 100) / 100)); } catch { /* ignore */ }
      engine?.setVolume(volume);
    },
    getVolume: () => volume,
    unlock,
    get ready() { return !!ctx && ctx.state === 'running'; },
    dispose() {
      disposed = true;
      window.clearInterval(timer);
      for (const g of gestures) window.removeEventListener(g, onGesture, true);
      engine?.dispose();
      void ctx?.close().catch(() => {});
      engine = null; ctx = null;
    },
  };
  return api;
}

/** Shared singleton used by menus and the game. */
export const audio: Audio = createAudio();
