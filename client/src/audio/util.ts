// Small WebAudio helpers shared by the engine, SFX and music. Everything works on a BaseAudioContext so the same
// graph can be rendered offline (tests, level checks) or live.

export type Ctx = BaseAudioContext;

const noiseCache = new WeakMap<Ctx, AudioBuffer>();

/** 2 s of white noise, cached per context; loop it for continuous noise sources. */
export function noiseBuffer(ctx: Ctx): AudioBuffer {
  let b = noiseCache.get(ctx);
  if (b) return b;
  const len = Math.floor(ctx.sampleRate * 2);
  b = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = b.getChannelData(0);
  let seed = 0x2468ace;
  for (let i = 0; i < len; i++) {
    // xorshift: deterministic so offline renders are reproducible
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    d[i] = ((seed >>> 0) / 4294967296) * 2 - 1;
  }
  noiseCache.set(ctx, b);
  return b;
}

export function noise(ctx: Ctx, loop = false): AudioBufferSourceNode {
  const s = ctx.createBufferSource();
  s.buffer = noiseBuffer(ctx);
  s.loop = loop;
  return s;
}

export const midiHz = (m: number): number => 440 * Math.pow(2, (m - 69) / 12);

export function gainNode(ctx: Ctx, v = 0): GainNode {
  const g = ctx.createGain();
  g.gain.value = v;
  return g;
}

export function filter(ctx: Ctx, type: BiquadFilterType, freq: number, q = 0.7): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  return f;
}

/** Attack / exponential-ish decay envelope on a gain param. */
export function env(p: AudioParam, t: number, peak: number, attack: number, decay: number): void {
  p.cancelScheduledValues(t);
  p.setValueAtTime(0, t);
  p.linearRampToValueAtTime(peak, t + attack);
  p.setTargetAtTime(0, t + attack, decay / 4);
}

/** Smoothly move a param towards v (safe to call every frame). */
export function glide(ctx: Ctx, p: AudioParam, v: number, tc = 0.05): void {
  if (!Number.isFinite(v)) return;
  p.setTargetAtTime(v, ctx.currentTime, tc);
}

/** Disconnect a set of nodes once `src` ends, so one-shots never leak graph nodes. */
export function cleanup(src: AudioScheduledSourceNode, ...nodes: AudioNode[]): void {
  src.onended = () => {
    src.disconnect();
    for (const n of nodes) n.disconnect();
  };
}

/**
 * A pitched voice: oscillator -> optional lowpass -> envelope gain -> out. Stops itself after the tail.
 * Returns the oscillator so callers can automate frequency.
 */
export function tone(
  ctx: Ctx, out: AudioNode, o: {
    t: number; freq: number; type?: OscillatorType; peak: number; attack?: number; decay: number;
    cutoff?: number; detune?: number; toFreq?: number; glideTime?: number;
  },
): OscillatorNode {
  const osc = ctx.createOscillator();
  osc.type = o.type ?? 'sine';
  osc.frequency.setValueAtTime(o.freq, o.t);
  if (o.toFreq) osc.frequency.exponentialRampToValueAtTime(o.toFreq, o.t + (o.glideTime ?? o.decay));
  if (o.detune) osc.detune.value = o.detune;
  const g = gainNode(ctx);
  env(g.gain, o.t, o.peak, o.attack ?? 0.005, o.decay);
  const nodes: AudioNode[] = [g];
  if (o.cutoff) {
    const f = filter(ctx, 'lowpass', o.cutoff, 0.8);
    osc.connect(f).connect(g);
    nodes.push(f);
  } else osc.connect(g);
  g.connect(out);
  osc.start(o.t);
  osc.stop(o.t + (o.attack ?? 0.005) + o.decay * 1.6 + 0.05);
  cleanup(osc, ...nodes);
  return osc;
}

/** Filtered noise burst. `fromFreq`→`toFreq` sweeps the filter. */
export function noiseHit(
  ctx: Ctx, out: AudioNode, o: {
    t: number; peak: number; attack?: number; decay: number; type?: BiquadFilterType;
    freq: number; toFreq?: number; q?: number; sweep?: number;
  },
): void {
  const src = noise(ctx, true); // looped + explicit duration below, so long tails never run out of buffer
  const f = filter(ctx, o.type ?? 'bandpass', o.freq, o.q ?? 1);
  if (o.toFreq) {
    f.frequency.setValueAtTime(o.freq, o.t);
    f.frequency.exponentialRampToValueAtTime(o.toFreq, o.t + (o.sweep ?? o.decay));
  }
  const g = gainNode(ctx);
  env(g.gain, o.t, o.peak, o.attack ?? 0.003, o.decay);
  src.connect(f).connect(g).connect(out);
  const len = (o.attack ?? 0.003) + o.decay * 1.6 + 0.05;
  // random offset into the buffer so repeated hits don't sound identical
  src.start(o.t, Math.random() * 1.5, len);
  cleanup(src, f, g);
}

/** Soft-clip curve with an absolute ceiling (the curve's max), the very last stage before the volume gain. */
export function softClipCurve(ceiling = 0.95, n = 2048): Float32Array<ArrayBuffer> {
  const c = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = ceiling * Math.tanh(x * 1.4) / Math.tanh(1.4);
  }
  return c;
}
