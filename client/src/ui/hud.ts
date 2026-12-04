// @ts-ignore -- CSS side-effect import is resolved by Vite (no ambient types needed)
import './hud.css';

export type HudState = {
  speedKmh: number;
  driftTier: 0 | 1 | 2 | 3;
  driftTime: number;
  boostLeft: number;
  timeMs: number;
  lap: number;
  laps: number;
  position: number;
  players: number;
  bestMs: number | null;
  distanceToNextM: number | null;
  seed: string;
  /** Live split delta vs the ghost at the last checkpoint (ms, + = slower). null hides it. */
  ghostDeltaMs?: number | null;
};

export function formatDelta(ms: number): string {
  const r = Math.round(ms);
  return `${r < 0 ? '-' : '+'}${(Math.abs(r) / 1000).toFixed(3)}`;
}

const TIER_LABELS = [
  'Hold Shift in a turn',
  'Tier 1 · Blue',
  'Tier 2 · Orange',
  'Tier 3 · Purple, release!',
] as const;

export function formatTime(ms: number): string {
  const t = Math.max(0, Math.floor(ms));
  const m = Math.floor(t / 60000);
  const s = Math.floor((t % 60000) / 1000);
  const r = t % 1000;
  return `${m}:${String(s).padStart(2, '0')}.${String(r).padStart(3, '0')}`;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls: string,
  text?: string,
  parent?: HTMLElement,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}

function press(key: string, code: string, type: 'keydown' | 'keyup'): void {
  window.dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true }));
}

export type ResultsData = { totalMs: number; lapTimes: number[]; bestMs: number | null };

export function createHud(root: HTMLElement): {
  update(s: HudState): void;
  showResults(r: ResultsData, onAgain: () => void, onExit?: () => void): void;
  hideResults(): void;
  setGhost(g: { available: boolean; on: boolean }): void;
  onGhostToggle(cb: () => void): void;
  destroy(): void;
} {
  const cleanups: Array<() => void> = [];
  const hud = el('div', 'hud');
  hud.setAttribute('aria-label', 'Race HUD');

  // Top bar
  const top = el('div', 'hud-top', undefined, hud);
  const left = el('div', 'hud-top-left', undefined, top);
  const center = el('div', 'hud-top-center', undefined, top);
  const right = el('div', 'hud-top-right', undefined, top);

  const tap = (b: HTMLButtonElement, key: string, code: string) => {
    const fn = () => {
      press(key, code, 'keydown');
      press(key, code, 'keyup');
    };
    b.addEventListener('click', fn);
    cleanups.push(() => b.removeEventListener('click', fn));
  };

  const restartBtn = el('button', 'hud-btn', '↻', left);
  restartBtn.type = 'button';
  restartBtn.setAttribute('aria-label', 'Restart');
  tap(restartBtn, 'r', 'KeyR');
  const pauseBtn = el('button', 'hud-btn', '❚❚', left);
  pauseBtn.type = 'button';
  pauseBtn.setAttribute('aria-label', 'Pause');
  tap(pauseBtn, 'Escape', 'Escape');
  const seedBtn = el('button', 'hud-btn hud-seed', '', left);
  seedBtn.type = 'button';
  seedBtn.title = 'Copy seed';
  const seedLabel = el('span', 'hud-seed-label', 'Seed', seedBtn);
  const seedVal = el('span', 'hud-seed-val', '', seedBtn);
  void seedLabel;
  const copySeed = () => {
    void navigator.clipboard?.writeText(seedVal.textContent ?? '').catch(() => undefined);
  };
  seedBtn.addEventListener('click', copySeed);
  cleanups.push(() => seedBtn.removeEventListener('click', copySeed));

  const ghostBtn = el('button', 'hud-ghost', 'No ghost', left);
  ghostBtn.type = 'button';
  ghostBtn.title = 'Toggle ghost';
  ghostBtn.setAttribute('aria-pressed', 'true');
  let ghostCb: (() => void) | null = null;
  const toggleGhost = () => ghostCb?.();
  // keep keyboard focus off the pill so Space (jump) never re-clicks it
  const noFocus = (e: Event) => e.preventDefault();
  ghostBtn.addEventListener('click', toggleGhost);
  ghostBtn.addEventListener('mousedown', noFocus);
  cleanups.push(() => {
    ghostBtn.removeEventListener('click', toggleGhost);
    ghostBtn.removeEventListener('mousedown', noFocus);
  });

  const timer = el('div', 'hud-timer', '0:00.000', center);
  timer.setAttribute('role', 'timer');
  const sub = el('div', 'hud-sub', undefined, center);
  const lapEl = el('span', 'hud-lap', '', sub);
  const bestEl = el('span', 'hud-best', '', sub);
  const deltaEl = el('div', 'hud-delta', '', center);
  deltaEl.hidden = true;
  deltaEl.setAttribute('aria-label', 'Delta vs ghost');
  const distEl = el('div', 'hud-chip', '', center);

  const posPill = el('div', 'hud-pill', '', right);
  posPill.setAttribute('aria-label', 'Position');
  const posNum = el('span', 'hud-pos-num', '1', posPill);
  const posOf = el('span', 'hud-pos-of', '/1', posPill);

  // Bottom
  const bottom = el('div', 'hud-bottom', undefined, hud);
  const speedWrap = el('div', 'hud-speed', undefined, hud);
  const speedNum = el('span', 'hud-speed-num', '0', speedWrap);
  el('span', 'hud-speed-unit', 'km/h', speedWrap);
  const panel = el('div', 'hud-drift', undefined, bottom);
  const driftLabel = el('div', 'hud-drift-label', 'Drift charge', panel);
  void driftLabel;
  const segs = el('div', 'hud-segs', undefined, panel);
  const segEls = [1, 2, 3].map((i) => {
    const s = el('div', `hud-seg hud-seg-${i}`, undefined, segs);
    el('div', 'hud-seg-fill', undefined, s);
    return s;
  });
  const tierText = el('div', 'hud-drift-tier', TIER_LABELS[0], panel);
  tierText.setAttribute('aria-live', 'polite');

  // Touch controls
  const mq = typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)') : null;
  const noFine = typeof matchMedia === 'function' && !matchMedia('(any-pointer: fine)').matches;
  if ((mq && mq.matches) || (noFine && navigator.maxTouchPoints > 0)) {
    const touch = el('div', 'hud-touch', undefined, hud);
    const mk = (cls: string, label: string, key: string, code: string, parent: HTMLElement) => {
      const b = el('button', `hud-tbtn ${cls}`, label, parent);
      b.type = 'button';
      b.setAttribute('aria-label', label);
      let down = false;
      const dn = (e: Event) => {
        e.preventDefault();
        if (down) return;
        down = true;
        try { b.setPointerCapture((e as PointerEvent).pointerId); } catch { /* synthetic event */ }
        press(key, code, 'keydown');
      };
      const up = (e: Event) => {
        e.preventDefault();
        if (!down) return;
        down = false;
        press(key, code, 'keyup');
      };
      b.addEventListener('pointerdown', dn);
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      b.addEventListener('pointerleave', up);
      b.addEventListener('contextmenu', (e) => e.preventDefault());
      cleanups.push(() => {
        up(new Event('x'));
        b.removeEventListener('pointerdown', dn);
        b.removeEventListener('pointerup', up);
        b.removeEventListener('pointercancel', up);
        b.removeEventListener('pointerleave', up);
      });
    };
    const lt = el('div', 'hud-touch-left', undefined, touch);
    mk('hud-tbtn-jump', 'Jump', ' ', 'Space', lt);
    const steer = el('div', 'hud-touch-steer', undefined, touch);
    mk('', '◀', 'ArrowLeft', 'ArrowLeft', steer);
    mk('', '▶', 'ArrowRight', 'ArrowRight', steer);
    const rt = el('div', 'hud-touch-right', undefined, touch);
    mk('hud-tbtn-drift', 'Drift', 'Shift', 'ShiftLeft', rt);
    mk('hud-tbtn-drive', 'Drive', 'ArrowUp', 'ArrowUp', rt);
  }

  // Results overlay
  const results = el('div', 'hud-results', undefined, hud);
  results.hidden = true;
  const card = el('div', 'hud-results-card', undefined, results);
  el('div', 'hud-results-title', 'Race complete!', card);
  const resTotal = el('div', 'hud-results-total', '', card);
  const resLaps = el('div', 'hud-results-laps', '', card);
  const resActions = el('div', 'hud-results-actions', undefined, card);
  const againBtn = el('button', 'hud-btn hud-again', 'Race again (R)', resActions);
  againBtn.type = 'button';
  const exitBtn = el('button', 'hud-btn hud-exit', 'Track select', resActions);
  exitBtn.type = 'button';
  exitBtn.hidden = true;
  let onAgainCb: (() => void) | null = null;
  let onExitCb: (() => void) | null = null;
  const again = () => onAgainCb?.();
  const exit = () => onExitCb?.();
  againBtn.addEventListener('click', again);
  exitBtn.addEventListener('click', exit);
  cleanups.push(() => againBtn.removeEventListener('click', again));
  cleanups.push(() => exitBtn.removeEventListener('click', exit));

  root.appendChild(hud);

  // Cache last values to avoid needless DOM writes.
  const last: Record<string, string> = {};
  const set = (k: string, node: HTMLElement, v: string) => {
    if (last[k] !== v) {
      last[k] = v;
      node.textContent = v;
    }
  };

  return {
    update(s: HudState): void {
      set('time', timer, formatTime(s.timeMs));
      set('lap', lapEl, `Lap ${s.lap}/${s.laps}`);
      set('best', bestEl, s.bestMs === null ? 'Best --' : `Best ${formatTime(s.bestMs)}`);
      const d = s.ghostDeltaMs ?? null;
      if (d === null) {
        deltaEl.hidden = true;
      } else {
        deltaEl.hidden = false;
        set('delta', deltaEl, formatDelta(d));
        const ahead = Math.round(d) < 0;
        deltaEl.classList.toggle('ahead', ahead);
        deltaEl.classList.toggle('behind', !ahead);
      }
      if (s.distanceToNextM === null) {
        distEl.hidden = true;
      } else {
        distEl.hidden = false;
        set('dist', distEl, `${Math.max(0, Math.round(s.distanceToNextM))} m to next`);
      }
      set('pos', posNum, String(s.position));
      set('of', posOf, `/${s.players}`);
      set('seed', seedVal, s.seed);
      set('speed', speedNum, String(Math.max(0, Math.round(s.speedKmh))));
      const tier = s.driftTier;
      set('tier', tierText, TIER_LABELS[tier]);
      segEls.forEach((seg, i) => {
        seg.classList.toggle('on', tier > i);
      });
      hud.dataset.tier = String(tier);
      hud.classList.toggle('boosting', s.boostLeft > 0);
    },
    showResults(r: ResultsData, onAgain: () => void, onExit?: () => void): void {
      onAgainCb = onAgain;
      onExitCb = onExit ?? null;
      exitBtn.hidden = !onExit;
      resTotal.textContent = `Total ${formatTime(r.totalMs)}`;
      resLaps.replaceChildren();
      r.lapTimes.forEach((t, i) => {
        const row = el('div', 'hud-results-row' + (r.bestMs === t ? ' best' : ''), undefined, resLaps);
        el('span', '', `Lap ${i + 1}`, row);
        el('span', '', formatTime(t) + (r.bestMs === t ? ' ★' : ''), row);
      });
      results.hidden = false;
    },
    hideResults(): void {
      results.hidden = true;
    },
    setGhost(g: { available: boolean; on: boolean }): void {
      ghostBtn.textContent = !g.available ? 'No ghost' : g.on ? 'Ghost: best run' : 'Ghost: off';
      ghostBtn.classList.toggle('off', !g.available || !g.on);
      ghostBtn.setAttribute('aria-pressed', String(g.available && g.on));
    },
    onGhostToggle(cb: () => void): void {
      ghostCb = cb;
    },
    destroy(): void {
      cleanups.forEach((f) => f());
      cleanups.length = 0;
      hud.remove();
    },
  };
}
