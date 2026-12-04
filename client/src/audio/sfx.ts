// One-shot synthesised sound effects. Each function schedules a short burst of nodes at ctx.currentTime and lets
// them clean themselves up. Levels are tuned so a single event peaks around 0.3-0.5 before the master limiter.

import type { AudioEvent } from './index';
import { type Ctx, filter, gainNode, midiHz, noiseHit, tone, cleanup, noise } from './util';

type Opts = { intensity?: number };

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export function playEvent(ctx: Ctx, out: AudioNode, e: AudioEvent, opts: Opts = {}): void {
  const t = ctx.currentTime + 0.005;
  switch (e) {
    case 'tierUp1': return tierUp(ctx, out, t, 1);
    case 'tierUp2': return tierUp(ctx, out, t, 2);
    case 'tierUp3': return tierUp(ctx, out, t, 3);
    case 'boost': return boost(ctx, out, t);
    case 'jump': return jump(ctx, out, t);
    case 'land': return land(ctx, out, t, clamp01(opts.intensity ?? 0.6));
    case 'wallHit': return wallHit(ctx, out, t, clamp01(opts.intensity ?? 0.7));
    case 'checkpoint': return checkpoint(ctx, out, t);
    case 'lap': return lap(ctx, out, t);
    case 'finish': return finish(ctx, out, t);
    case 'countdownTick': return countdownTick(ctx, out, t);
    case 'countdownGo': return countdownGo(ctx, out, t);
    case 'respawn': return respawn(ctx, out, t);
  }
}

/** Duck amount (0..1) and duration (s) the music should dip for each event. */
export const DUCK: Record<AudioEvent, [number, number]> = {
  tierUp1: [0.15, 0.2], tierUp2: [0.2, 0.25], tierUp3: [0.3, 0.35], boost: [0.3, 0.5], jump: [0.1, 0.2],
  land: [0.2, 0.2], wallHit: [0.35, 0.3], checkpoint: [0.2, 0.25], lap: [0.5, 0.9], finish: [0.6, 1.8],
  countdownTick: [0.3, 0.25], countdownGo: [0.5, 0.7], respawn: [0.3, 0.5],
};

// Tier chimes: blue = soft sine triad, orange = brighter triangle 4-note arpeggio, purple = sparkly bell run.
function tierUp(ctx: Ctx, out: AudioNode, t: number, tier: 1 | 2 | 3): void {
  if (tier === 1) {
    [72, 76, 79].forEach((m, i) => tone(ctx, out, { t: t + i * 0.055, freq: midiHz(m), peak: 0.16, decay: 0.25 }));
  } else if (tier === 2) {
    [74, 78, 81, 86].forEach((m, i) => {
      tone(ctx, out, { t: t + i * 0.05, freq: midiHz(m), type: 'triangle', peak: 0.2, decay: 0.28 });
      tone(ctx, out, { t: t + i * 0.05, freq: midiHz(m + 12), peak: 0.05, decay: 0.18 });
    });
  } else {
    [76, 80, 83, 88, 92].forEach((m, i) => {
      const ti = t + i * 0.045;
      tone(ctx, out, { t: ti, freq: midiHz(m), type: 'triangle', peak: 0.18, decay: 0.35 });
      // bell partials (inharmonic) for sparkle
      tone(ctx, out, { t: ti, freq: midiHz(m) * 2.76, peak: 0.045, decay: 0.3 });
      tone(ctx, out, { t: ti, freq: midiHz(m) * 5.4, peak: 0.02, decay: 0.2 });
    });
    noiseHit(ctx, out, { t: t + 0.1, peak: 0.05, decay: 0.5, type: 'highpass', freq: 7000, q: 0.5 });
  }
}

function boost(ctx: Ctx, out: AudioNode, t: number): void {
  noiseHit(ctx, out, { t, peak: 0.3, attack: 0.04, decay: 0.7, freq: 350, toFreq: 4200, sweep: 0.45, q: 1.6 });
  tone(ctx, out, { t, freq: 160, toFreq: 640, glideTime: 0.45, type: 'sawtooth', peak: 0.12, attack: 0.03, decay: 0.55, cutoff: 1800 });
  tone(ctx, out, { t, freq: 80, toFreq: 160, glideTime: 0.4, peak: 0.18, attack: 0.02, decay: 0.4 });
}

function jump(ctx: Ctx, out: AudioNode, t: number): void {
  // boing: quick rise with a wobble
  const osc = ctx.createOscillator();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(170, t);
  osc.frequency.exponentialRampToValueAtTime(520, t + 0.12);
  osc.frequency.exponentialRampToValueAtTime(380, t + 0.3);
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 18;
  const depth = gainNode(ctx, 40);
  lfo.connect(depth).connect(osc.frequency);
  const g = gainNode(ctx);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(0.24, t + 0.01);
  g.gain.setTargetAtTime(0, t + 0.08, 0.08);
  osc.connect(g).connect(out);
  osc.start(t); lfo.start(t);
  osc.stop(t + 0.5); lfo.stop(t + 0.5);
  cleanup(osc, g, depth, lfo);
}

function land(ctx: Ctx, out: AudioNode, t: number, k: number): void {
  const p = 0.12 + 0.3 * k;
  tone(ctx, out, { t, freq: 130, toFreq: 42, glideTime: 0.15, peak: p, attack: 0.003, decay: 0.22 });
  noiseHit(ctx, out, { t, peak: p * 0.5, decay: 0.12, type: 'lowpass', freq: 600 + 900 * k, q: 0.8 });
}

function wallHit(ctx: Ctx, out: AudioNode, t: number, k: number): void {
  const p = 0.14 + 0.24 * k;
  noiseHit(ctx, out, { t, peak: p, decay: 0.25, freq: 1400, toFreq: 500, q: 1.2 });
  noiseHit(ctx, out, { t: t + 0.03, peak: p * 0.6, decay: 0.15, freq: 3200, q: 2 });
  // metallic crunch: two detuned squares through a lowpass
  tone(ctx, out, { t, freq: 95, toFreq: 55, type: 'square', peak: p * 0.5, decay: 0.2, cutoff: 900 });
  tone(ctx, out, { t, freq: 143, toFreq: 70, type: 'square', peak: p * 0.35, decay: 0.16, cutoff: 1200 });
}

function checkpoint(ctx: Ctx, out: AudioNode, t: number): void {
  tone(ctx, out, { t, freq: midiHz(81), type: 'square', peak: 0.09, decay: 0.08, cutoff: 3000 });
  tone(ctx, out, { t: t + 0.07, freq: midiHz(88), type: 'square', peak: 0.09, decay: 0.16, cutoff: 3500 });
  tone(ctx, out, { t: t + 0.07, freq: midiHz(88), peak: 0.1, decay: 0.2 });
}

function lap(ctx: Ctx, out: AudioNode, t: number): void {
  // G C E G' arpeggio, then a C major chord
  [67, 72, 76, 79].forEach((m, i) => {
    tone(ctx, out, { t: t + i * 0.09, freq: midiHz(m), type: 'sawtooth', peak: 0.08, decay: 0.2, cutoff: 2600 });
    tone(ctx, out, { t: t + i * 0.09, freq: midiHz(m), type: 'triangle', peak: 0.1, decay: 0.2 });
  });
  const tc = t + 0.36;
  for (const m of [60, 64, 67, 72, 76]) {
    tone(ctx, out, { t: tc, freq: midiHz(m), type: 'sawtooth', peak: 0.05, attack: 0.01, decay: 0.7, cutoff: 2200, detune: 6 });
    tone(ctx, out, { t: tc, freq: midiHz(m), type: 'triangle', peak: 0.06, attack: 0.01, decay: 0.8, detune: -6 });
  }
}

function finish(ctx: Ctx, out: AudioNode, t: number): void {
  // short victory jingle: melody over bass, ending on a sparkly major chord
  const mel: Array<[number, number, number]> = [ // [midi, beat, lenBeats]
    [72, 0, 0.5], [72, 0.5, 0.5], [72, 1, 0.5], [76, 1.5, 0.5], [79, 2, 1], [76, 3, 0.5], [79, 3.5, 0.5], [84, 4, 2],
  ];
  const beat = 60 / 150;
  for (const [m, b, l] of mel) {
    tone(ctx, out, { t: t + b * beat, freq: midiHz(m), type: 'square', peak: 0.07, decay: l * beat * 1.2, cutoff: 3000 });
    tone(ctx, out, { t: t + b * beat, freq: midiHz(m), type: 'triangle', peak: 0.1, decay: l * beat * 1.3 });
  }
  for (const [m, b] of [[48, 0], [55, 1], [52, 2], [55, 3], [48, 4]] as const) {
    tone(ctx, out, { t: t + b * beat, freq: midiHz(m), type: 'triangle', peak: 0.2, decay: beat * (b === 4 ? 2 : 0.9) });
  }
  const tc = t + 4 * beat;
  for (const m of [60, 64, 67, 72, 76, 79]) {
    tone(ctx, out, { t: tc, freq: midiHz(m), type: 'sawtooth', peak: 0.035, attack: 0.02, decay: 1.4, cutoff: 2400, detune: 7 });
  }
  for (let i = 0; i < 6; i++) {
    tone(ctx, out, { t: tc + i * 0.06, freq: midiHz(96 + [0, 4, 7, 12, 7, 4][i]), peak: 0.03, decay: 0.25 });
  }
  noiseHit(ctx, out, { t: tc, peak: 0.06, decay: 1.2, type: 'highpass', freq: 6000, q: 0.5 });
}

function countdownTick(ctx: Ctx, out: AudioNode, t: number): void {
  tone(ctx, out, { t, freq: midiHz(76), type: 'triangle', peak: 0.26, decay: 0.22 });
  tone(ctx, out, { t, freq: midiHz(88), peak: 0.06, decay: 0.12 });
}

function countdownGo(ctx: Ctx, out: AudioNode, t: number): void {
  for (const m of [72, 76, 79, 84]) {
    tone(ctx, out, { t, freq: midiHz(m), type: 'sawtooth', peak: 0.06, attack: 0.005, decay: 0.8, cutoff: 3200, detune: 5 });
    tone(ctx, out, { t, freq: midiHz(m), type: 'triangle', peak: 0.08, attack: 0.005, decay: 0.9, detune: -5 });
  }
  tone(ctx, out, { t, freq: midiHz(48), type: 'triangle', peak: 0.22, decay: 0.7 });
}

function respawn(ctx: Ctx, out: AudioNode, t: number): void {
  // reverse-ish swoosh: noise band sweeping down then up, with a rising sine
  const src = noise(ctx);
  const f = filter(ctx, 'bandpass', 3000, 2);
  f.frequency.setValueAtTime(3000, t);
  f.frequency.exponentialRampToValueAtTime(400, t + 0.25);
  f.frequency.exponentialRampToValueAtTime(2500, t + 0.55);
  const g = gainNode(ctx);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(0.25, t + 0.2);
  g.gain.linearRampToValueAtTime(0.1, t + 0.4);
  g.gain.linearRampToValueAtTime(0, t + 0.65);
  src.connect(f).connect(g).connect(out);
  src.start(t, 0.3, 0.7);
  cleanup(src, f, g);
  tone(ctx, out, { t: t + 0.25, freq: midiHz(67), toFreq: midiHz(79), glideTime: 0.25, type: 'triangle', peak: 0.12, attack: 0.02, decay: 0.35 });
}

export function uiClick(ctx: Ctx, out: AudioNode): void {
  const t = ctx.currentTime + 0.002;
  tone(ctx, out, { t, freq: 1400, toFreq: 900, glideTime: 0.04, type: 'triangle', peak: 0.14, decay: 0.07 });
  tone(ctx, out, { t, freq: 220, peak: 0.08, decay: 0.05 });
}

export function uiHover(ctx: Ctx, out: AudioNode): void {
  const t = ctx.currentTime + 0.002;
  tone(ctx, out, { t, freq: 1900, peak: 0.035, attack: 0.004, decay: 0.05 });
}
