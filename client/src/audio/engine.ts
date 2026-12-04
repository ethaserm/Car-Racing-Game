// The audio graph. Context-agnostic (works on an OfflineAudioContext for level tests); index.ts wraps it in the
// lazily-unlocked singleton the game uses.
//
//   loops (engine, tyres, grass, wind) -> loopBus --+
//   sfx one-shots ------------------> sfxBus ------+--> mix -> limiter (compressor) -> soft clip -> volume -> out
//   ui clicks -----------------------> uiBus ------+
//   music (menu/race songs) -> musicBus(0.5) -> duck +

import type { AudioEvent, AudioFrame } from './index';
import { Music, type MusicMode } from './music';
import { DUCK, playEvent, uiClick, uiHover } from './sfx';
import { type Ctx, filter, gainNode, glide, noise, softClipCurve } from './util';

/** Upper bounds of each fake gear in km/h (normal top speed is 190, drift boost reaches ~280). */
const GEARS = [0, 32, 64, 98, 135, 175, 220, 400];
const MUSIC_LEVEL = 0.5;
/** Loops fade out if the game stops calling update() (e.g. it exited without saying so). */
const UPDATE_WATCHDOG_S = 0.35;

export class AudioEngine {
  readonly out: GainNode; // master volume (last node)
  private mix: GainNode;
  private loopBus: GainNode;
  private sfxBus: GainNode;
  private uiBus: GainNode;
  private musicBus: GainNode;
  private duck: GainNode;
  private music: Music;

  // engine
  private oscA: OscillatorNode;
  private oscB: OscillatorNode;
  private sub: OscillatorNode;
  private am: OscillatorNode;
  private amDepth: GainNode;
  private engLp: BiquadFilterNode;
  private engGain: GainNode;
  private boostOsc: OscillatorNode;
  private boostGain: GainNode;
  // tyres / surfaces
  private screechBp1: BiquadFilterNode;
  private screechBp2: BiquadFilterNode;
  private screechGain: GainNode;
  private grassGain: GainNode;
  private windGain: GainNode;
  private sources: AudioScheduledSourceNode[] = [];

  private gear = 0;
  private lastUpdate = -1;
  private loopsLive = false;
  private disposed = false;

  constructor(readonly ctx: Ctx, destination: AudioNode = ctx.destination) {
    const c = ctx;
    this.out = gainNode(c, 0.7);
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.knee.value = 4;
    limiter.ratio.value = 16;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.2;
    const clip = c.createWaveShaper();
    clip.curve = softClipCurve(0.95);
    clip.oversample = '2x';
    this.mix = gainNode(c, 0.9);
    this.mix.connect(limiter).connect(clip).connect(this.out).connect(destination);

    this.loopBus = gainNode(c, 0); this.loopBus.connect(this.mix);
    this.sfxBus = gainNode(c, 1); this.sfxBus.connect(this.mix);
    this.uiBus = gainNode(c, 0.8); this.uiBus.connect(this.mix);
    this.duck = gainNode(c, 1); this.duck.connect(this.mix);
    this.musicBus = gainNode(c, MUSIC_LEVEL); this.musicBus.connect(this.duck);
    this.music = new Music(c, this.musicBus);

    // --- engine: two detuned oscillators + sub, amplitude-modulated at the "firing" rate, through a lowpass
    this.engLp = filter(c, 'lowpass', 400, 2.2);
    this.engGain = gainNode(c, 0);
    const amNode = gainNode(c, 0.75);
    this.amDepth = gainNode(c, 0.25);
    this.engLp.connect(amNode).connect(this.engGain).connect(this.loopBus);
    this.oscA = c.createOscillator(); this.oscA.type = 'sawtooth';
    this.oscB = c.createOscillator(); this.oscB.type = 'square'; this.oscB.detune.value = 9;
    this.sub = c.createOscillator(); this.sub.type = 'sine';
    const aG = gainNode(c, 0.5), bG = gainNode(c, 0.3), subG = gainNode(c, 0.7);
    this.oscA.connect(aG).connect(this.engLp);
    this.oscB.connect(bG).connect(this.engLp);
    this.sub.connect(subG).connect(this.engGain); // rumble bypasses the lowpass
    this.am = c.createOscillator(); this.am.type = 'triangle';
    this.am.connect(this.amDepth).connect(amNode.gain);
    // boost layer: bright saw an octave and a fifth up
    this.boostOsc = c.createOscillator(); this.boostOsc.type = 'sawtooth';
    const boostBp = filter(c, 'bandpass', 2200, 1.2);
    this.boostGain = gainNode(c, 0);
    this.boostOsc.connect(boostBp).connect(this.boostGain).connect(this.loopBus);
    const boostNoise = noise(c, true);
    const boostNoiseF = filter(c, 'bandpass', 3500, 0.9);
    const boostNoiseG = gainNode(c, 0.35);
    boostNoise.connect(boostNoiseF).connect(boostNoiseG).connect(this.boostGain);

    // --- tyre screech: noise through two resonant bandpasses
    const scr = noise(c, true);
    this.screechBp1 = filter(c, 'bandpass', 900, 9);
    this.screechBp2 = filter(c, 'bandpass', 1350, 7);
    this.screechGain = gainNode(c, 0);
    scr.connect(this.screechBp1).connect(this.screechGain);
    scr.connect(this.screechBp2).connect(this.screechGain);
    const scrOut = gainNode(c, 3); // resonant bandpass output is quiet; make it up here
    this.screechGain.connect(scrOut).connect(this.loopBus);

    // --- grass rumble: low-passed noise
    const grass = noise(c, true);
    const grassLp = filter(c, 'lowpass', 240, 1.5);
    const grassBp = filter(c, 'bandpass', 1100, 0.7);
    const grassBpG = gainNode(c, 0.12);
    this.grassGain = gainNode(c, 0);
    grass.connect(grassLp).connect(this.grassGain);
    grass.connect(grassBp).connect(grassBpG).connect(this.grassGain);
    this.grassGain.connect(this.loopBus);

    // --- wind: speed sensation
    const wind = noise(c, true);
    const windF = filter(c, 'bandpass', 600, 0.5);
    this.windGain = gainNode(c, 0);
    wind.connect(windF).connect(this.windGain).connect(this.loopBus);

    this.sources = [this.oscA, this.oscB, this.sub, this.am, this.boostOsc, boostNoise, scr, grass, wind];
    const t = c.currentTime;
    // different buffer offsets so the noise loops are decorrelated
    this.oscA.start(t); this.oscB.start(t); this.sub.start(t); this.am.start(t); this.boostOsc.start(t);
    boostNoise.start(t, 0.2); scr.start(t, 0.7); grass.start(t, 1.1); wind.start(t, 1.6);
    this.applyRpm(0, 0, true, 0);
  }

  setVolume(v: number): void {
    const vol = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.7;
    glide(this.ctx, this.out.gain, vol, 0.03);
  }

  setMusic(mode: MusicMode): void {
    this.music.setMode(mode);
    this.music.pump();
  }

  /** Schedule music ahead and fade loops if the game went quiet. Called from a timer and from update(). */
  pump(): void {
    if (this.disposed) return;
    this.music.pump();
    if (this.loopsLive && this.ctx.currentTime - this.lastUpdate > UPDATE_WATCHDOG_S) this.setLoopsLive(false);
  }

  update(f: AudioFrame, _dt: number): void {
    if (this.disposed) return;
    const c = this.ctx;
    this.lastUpdate = c.currentTime;
    this.setLoopsLive(!f.paused);
    this.music.pump();
    if (f.paused) return;

    const speed = Math.abs(Number.isFinite(f.speedKmh) ? f.speedKmh : 0);
    const thr = Math.min(1, Math.max(0, Math.abs(f.throttle || 0)));
    let g = 0;
    while (g < GEARS.length - 2 && speed >= GEARS[g + 1]) g++;
    const shifted = g > this.gear;
    this.gear = g;
    const frac = Math.min(1, (speed - GEARS[g]) / (GEARS[g + 1] - GEARS[g]));
    let rpm = (g === 0 ? 0.12 + 0.88 * frac : 0.3 + 0.7 * frac) + 0.08 * thr;
    if (!f.grounded) rpm += 0.15 * thr; // wheels spin free in the air
    this.applyRpm(rpm, thr, false, g);

    const sn = Math.min(1, speed / 190);
    const idle = speed < 3 && thr < 0.05;
    let eg = idle ? 0.05 : 0.07 + 0.07 * thr + 0.05 * sn;
    const now = c.currentTime;
    if (shifted && speed > 5) {
      // gear change: short dip in level and brightness
      this.engGain.gain.cancelScheduledValues(now);
      this.engGain.gain.setValueAtTime(this.engGain.gain.value, now);
      this.engGain.gain.linearRampToValueAtTime(eg * 0.45, now + 0.04);
      this.engGain.gain.linearRampToValueAtTime(eg, now + 0.16);
    } else if (now > this.shiftUntil) glide(c, this.engGain.gain, eg, 0.06);
    if (shifted) this.shiftUntil = now + 0.17;

    glide(c, this.boostGain.gain, f.boostLeft > 0 ? 0.045 + 0.02 * thr : 0, 0.08);

    const tier = Math.max(0, Math.min(3, f.driftTier | 0));
    const scr = f.drifting && f.grounded ? (0.035 + 0.012 * tier) * Math.min(1, speed / 70) : 0;
    glide(c, this.screechGain.gain, scr, 0.05);
    const wob = (Math.random() - 0.5) * 80;
    glide(c, this.screechBp1.frequency, 780 + tier * 260 + sn * 120 + wob, 0.03);
    glide(c, this.screechBp2.frequency, (780 + tier * 260 + sn * 120) * 1.5 - wob, 0.03);

    glide(c, this.grassGain.gain, f.surface === 'grass' && f.grounded ? 0.12 + 0.5 * Math.min(1, speed / 120) : 0, 0.08);
    glide(c, this.windGain.gain, 0.06 * sn * sn + (f.grounded ? 0 : 0.03 * sn), 0.2);
  }
  private shiftUntil = 0;

  private applyRpm(rpm: number, thr: number, instant: boolean, gear: number): void {
    const c = this.ctx;
    const base = 36 + rpm * 92 + gear * 3;
    const load = 0.3 + 0.7 * thr;
    const cutoff = 200 + (500 + 2300 * Math.min(1.2, rpm)) * load;
    const tc = instant ? 0 : 0.05;
    const set = (p: AudioParam, v: number) => (instant ? p.setValueAtTime(v, c.currentTime) : glide(c, p, v, tc));
    set(this.oscA.frequency, base);
    set(this.oscB.frequency, base);
    set(this.sub.frequency, base / 2);
    set(this.am.frequency, base / 2);
    set(this.boostOsc.frequency, base * 3);
    set(this.engLp.frequency, cutoff);
    set(this.amDepth.gain, 0.15 + 0.15 * (1 - thr));
  }

  private setLoopsLive(on: boolean): void {
    if (on === this.loopsLive) return;
    this.loopsLive = on;
    glide(this.ctx, this.loopBus.gain, on ? 1 : 0, on ? 0.03 : 0.06);
  }

  event(e: AudioEvent, opts?: { intensity?: number }): void {
    if (this.disposed) return;
    playEvent(this.ctx, this.sfxBus, e, opts);
    const [amt, dur] = DUCK[e] ?? [0.2, 0.2];
    const now = this.ctx.currentTime;
    const g = this.duck.gain;
    const target = Math.min(g.value, 1 - amt);
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(target, now + 0.03);
    g.setValueAtTime(target, now + 0.03 + dur * 0.4);
    g.linearRampToValueAtTime(1, now + 0.03 + dur + 0.3);
  }

  uiClick(): void { if (!this.disposed) uiClick(this.ctx, this.uiBus); }
  uiHover(): void { if (!this.disposed) uiHover(this.ctx, this.uiBus); }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const s of this.sources) { try { s.stop(); } catch { /* already stopped */ } s.disconnect(); }
    this.out.disconnect();
  }
}
