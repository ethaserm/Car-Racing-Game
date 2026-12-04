// Tiny step sequencer + two arrangements of the same cheerful tune:
//  - menu: 112 BPM, C major (C G Am F), laid-back drums, the lead alternates with a soft arpeggio
//  - race: 126 BPM, A minor flavour (Am F C G), four-on-the-floor, driving octave bass, lead always on
// Scheduling uses the usual lookahead pattern: pump() is called often (timer + game frames) and schedules every step
// that starts before currentTime + LOOKAHEAD, so timing is sample-accurate even if the main thread stutters.

import { type Ctx, cleanup, filter, gainNode, midiHz, noise, tone } from './util';

export type MusicMode = 'menu' | 'race' | 'off';

const LOOKAHEAD = 0.15;
const FADE = 1.2;

type Note = [bar: number, step: number, midi: number, len: number];

// Melody in 8 bars over C G Am F | C G Am F (menu order). The race version re-orders bars so the same phrases sit
// over Am F C G. Pentatonic-leaning so nothing clashes.
const MELODY: Note[] = [
  [0, 0, 76, 2], [0, 2, 79, 2], [0, 4, 84, 4], [0, 8, 81, 2], [0, 10, 79, 2], [0, 12, 76, 4],
  [1, 0, 74, 2], [1, 2, 79, 2], [1, 4, 83, 4], [1, 8, 81, 2], [1, 10, 79, 6],
  [2, 0, 76, 2], [2, 2, 81, 2], [2, 4, 84, 3], [2, 7, 83, 1], [2, 8, 81, 4], [2, 12, 76, 4],
  [3, 0, 77, 2], [3, 2, 81, 2], [3, 4, 84, 4], [3, 8, 81, 2], [3, 10, 79, 2], [3, 12, 77, 2], [3, 14, 74, 2],
  [4, 0, 84, 3], [4, 3, 83, 1], [4, 4, 84, 2], [4, 6, 79, 2], [4, 8, 76, 4], [4, 12, 79, 4],
  [5, 0, 79, 2], [5, 2, 83, 2], [5, 4, 86, 4], [5, 8, 83, 4], [5, 12, 79, 4],
  [6, 0, 81, 4], [6, 4, 84, 4], [6, 8, 88, 4], [6, 12, 86, 2], [6, 14, 84, 2],
  [7, 0, 81, 4], [7, 4, 77, 4], [7, 8, 76, 4], [7, 12, 74, 2], [7, 14, 79, 2],
];

// Chord tones (root in bass octave) for C, G, Am, F.
const CH = { C: [48, 52, 55], G: [43, 47, 50], Am: [45, 48, 52], F: [41, 45, 48] } as const;
type ChordName = keyof typeof CH;

interface SongDef {
  bpm: number;
  chords: ChordName[]; // one per bar, 8 bars
  melodyBars: number[]; // which MELODY bar plays in each of the 8 bars
  kick: string; snare: string; hat: string; open: string; // 16-char patterns, 'x' = hit
  bass: (step: number, root: number) => number | null;
  playLead: (loop: number) => boolean;
  lead: (ctx: Ctx, out: AudioNode, t: number, hz: number, dur: number) => void;
  chord: (ctx: Ctx, out: AudioNode, t: number, notes: readonly number[], step: number, stepDur: number) => void;
  level: number;
}

const MENU: SongDef = {
  bpm: 112,
  chords: ['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F'],
  melodyBars: [0, 1, 2, 3, 4, 5, 6, 7],
  kick: 'x.........x.....', snare: '....x.......x...', hat: '..x...x...x...x.', open: '................',
  bass: (s, r) => ({ 0: r, 3: r, 6: r + 7, 8: r, 11: r, 14: r + 12 } as Record<number, number>)[s] ?? null,
  playLead: (loop) => loop % 2 === 1, // first pass is chords + arpeggio, second pass adds the tune
  lead: (ctx, out, t, hz, dur) => {
    tone(ctx, out, { t, freq: hz, type: 'triangle', peak: 0.11, attack: 0.01, decay: Math.max(0.12, dur * 1.1) });
    tone(ctx, out, { t, freq: hz * 2, peak: 0.02, attack: 0.01, decay: Math.max(0.1, dur * 0.8) });
  },
  chord: (ctx, out, t, notes, step, sd) => {
    if (step === 0 || step === 8) {
      for (const m of notes) {
        tone(ctx, out, { t, freq: midiHz(m + 12), type: 'triangle', peak: 0.04, attack: 0.03, decay: sd * 9 });
        tone(ctx, out, { t, freq: midiHz(m + 12), type: 'sawtooth', peak: 0.015, attack: 0.04, decay: sd * 8, cutoff: 1100, detune: 8 });
      }
    }
  },
  level: 1,
};

const RACE: SongDef = {
  bpm: 126,
  chords: ['Am', 'F', 'C', 'G', 'Am', 'F', 'C', 'G'],
  melodyBars: [2, 3, 0, 1, 6, 7, 4, 5],
  kick: 'x...x...x...x...', snare: '....x.......x...', hat: 'x.x.x.x.x.x.x.x.', open: '..x...x...x...x.',
  bass: (s, r) => (s % 2 === 0 ? (s % 4 === 2 ? r + 12 : r) : null),
  playLead: (loop) => loop > 0, // intro bars without lead, then the tune every time
  lead: (ctx, out, t, hz, dur) => {
    tone(ctx, out, { t, freq: hz, type: 'square', peak: 0.05, attack: 0.005, decay: Math.max(0.1, dur), cutoff: 2600 });
    tone(ctx, out, { t, freq: hz, type: 'triangle', peak: 0.07, attack: 0.005, decay: Math.max(0.1, dur * 1.1), detune: 7 });
  },
  chord: (ctx, out, t, notes, step, sd) => {
    // off-beat stabs
    if (step % 4 === 2) {
      for (const m of notes) tone(ctx, out, { t, freq: midiHz(m + 12), type: 'sawtooth', peak: 0.022, decay: sd * 1.5, cutoff: 1800 });
    }
  },
  level: 0.9,
};

class Song {
  readonly out: GainNode;
  private running = false;
  private stopAt = Infinity;
  private step = 0;
  private loop = 0;
  private nextT = 0;
  private readonly stepDur: number;

  constructor(private ctx: Ctx, dest: AudioNode, private def: SongDef) {
    this.out = gainNode(ctx, 0);
    this.out.connect(dest);
    this.stepDur = 60 / def.bpm / 4;
  }

  fadeIn(): void {
    const now = this.ctx.currentTime;
    if (!this.running) {
      this.running = true;
      this.step = 0; this.loop = 0;
      this.nextT = now + 0.05;
    }
    this.stopAt = Infinity;
    const g = this.out.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(this.def.level, now + FADE);
  }

  fadeOut(): void {
    if (!this.running) return;
    const now = this.ctx.currentTime;
    const g = this.out.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(0, now + FADE);
    this.stopAt = now + FADE + 0.05;
  }

  pump(): void {
    if (!this.running) return;
    const now = this.ctx.currentTime;
    if (now >= this.stopAt) { this.running = false; return; }
    if (this.nextT < now - 0.05) this.nextT = now + 0.02; // fell behind (tab suspended): resync, don't burst
    const horizon = Math.min(now + LOOKAHEAD, this.stopAt);
    while (this.nextT < horizon) {
      this.play(this.step, this.nextT);
      this.nextT += this.stepDur;
      this.step = (this.step + 1) % (16 * 8);
      if (this.step === 0) this.loop++;
    }
  }

  private play(abs: number, t: number): void {
    const { ctx, def, out } = this;
    const bar = Math.floor(abs / 16), s = abs % 16, sd = this.stepDur;
    const notes = CH[def.chords[bar]];
    if (def.kick[s] === 'x') kick(ctx, out, t);
    if (def.snare[s] === 'x') snare(ctx, out, t);
    if (def.open[s] === 'x') hat(ctx, out, t, 0.16, 0.035);
    else if (def.hat[s] === 'x') hat(ctx, out, t, 0.035, s % 4 === 0 ? 0.03 : 0.045);
    const b = def.bass(s, notes[0] - 12 < 33 ? notes[0] : notes[0] - 12);
    if (b !== null) bass(ctx, out, t, midiHz(b), sd * 1.6);
    def.chord(ctx, out, t, notes, s, sd);
    if (def.playLead(this.loop)) {
      const mb = def.melodyBars[bar];
      for (const [nb, ns, m, len] of MELODY) if (nb === mb && ns === s) def.lead(ctx, out, t, midiHz(m), len * sd);
    } else if (s % 2 === 0) {
      // soft arpeggio while the lead rests
      const m = notes[(s / 2) % 3] + 24 + (s >= 8 ? 12 : 0);
      tone(ctx, out, { t, freq: midiHz(m), peak: 0.035, decay: sd * 2.5 });
    }
  }
}

function kick(ctx: Ctx, out: AudioNode, t: number): void {
  tone(ctx, out, { t, freq: 140, toFreq: 45, glideTime: 0.11, peak: 0.42, attack: 0.002, decay: 0.24 });
}

function snare(ctx: Ctx, out: AudioNode, t: number): void {
  const src = noise(ctx, true);
  const f = filter(ctx, 'bandpass', 1900, 0.8);
  const g = gainNode(ctx);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(0.15, t + 0.002);
  g.gain.setTargetAtTime(0, t + 0.002, 0.04);
  src.connect(f).connect(g).connect(out);
  src.start(t, (t * 7.3) % 1.5, 0.25);
  cleanup(src, f, g);
  tone(ctx, out, { t, freq: 190, toFreq: 150, peak: 0.08, decay: 0.08 });
}

function hat(ctx: Ctx, out: AudioNode, t: number, decay: number, peak: number): void {
  const src = noise(ctx, true);
  const f = filter(ctx, 'highpass', 7500, 0.7);
  const g = gainNode(ctx);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.001);
  g.gain.setTargetAtTime(0, t + 0.001, decay / 4);
  src.connect(f).connect(g).connect(out);
  src.start(t, (t * 3.1) % 1.5, decay * 1.6 + 0.02);
  cleanup(src, f, g);
}

function bass(ctx: Ctx, out: AudioNode, t: number, hz: number, dur: number): void {
  const osc = ctx.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.value = hz;
  const f = filter(ctx, 'lowpass', 900, 3);
  f.frequency.setValueAtTime(1100, t);
  f.frequency.setTargetAtTime(280, t, 0.06);
  const g = gainNode(ctx);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(0.13, t + 0.006);
  g.gain.setTargetAtTime(0, t + dur * 0.6, dur / 4);
  osc.connect(f).connect(g).connect(out);
  osc.start(t);
  osc.stop(t + dur * 1.6 + 0.05);
  cleanup(osc, f, g);
  tone(ctx, out, { t, freq: hz, peak: 0.12, attack: 0.006, decay: dur });
}

/** Both arrangements, crossfaded by setMode(). */
export class Music {
  private songs: Record<'menu' | 'race', Song>;
  mode: MusicMode = 'off';

  constructor(ctx: Ctx, dest: AudioNode) {
    this.songs = { menu: new Song(ctx, dest, MENU), race: new Song(ctx, dest, RACE) };
  }

  setMode(mode: MusicMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    for (const k of ['menu', 'race'] as const) {
      if (k === mode) this.songs[k].fadeIn(); else this.songs[k].fadeOut();
    }
  }

  pump(): void {
    this.songs.menu.pump();
    this.songs.race.pump();
  }
}
