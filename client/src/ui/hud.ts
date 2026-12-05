// @ts-ignore -- CSS side-effect import is resolved by Vite (no ambient types needed)
import './hud.css';
import type { AbilitySlot } from '../game/abilityFx';
import type { Medal, MedalTimes } from '../game/modes/medals';
import { MEDAL_LABEL } from '../game/modes/medals';
import { medalBadge, medalTargets } from './screens/modes';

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

/** Twist icons (inline SVG, currentColor). */
export const ABILITY_ICONS: Record<string, string> = {
  'drift-charge': '<svg viewBox="0 0 24 24"><path d="M13.5 2 5 13.5h5.5L9.5 22 19 9.5h-5.6z" fill="currentColor"/></svg>',
  grapple: '<svg viewBox="0 0 24 24"><path d="M6 3v8a6 6 0 0 0 12 0V3h-4v8a2 2 0 0 1-4 0V3z" fill="currentColor"/><rect x="5" y="3" width="6" height="3" rx="1" fill="#fff" opacity=".8"/><rect x="13" y="3" width="6" height="3" rx="1" fill="#fff" opacity=".8"/></svg>',
  'ghost-trail': '<svg viewBox="0 0 24 24"><path d="M12 2a8 8 0 0 0-8 8v12l3-2 2.5 2 2.5-2 2.5 2 2.5-2 3 2V10a8 8 0 0 0-8-8z" fill="currentColor"/><circle cx="9" cy="10" r="1.7" fill="#fff"/><circle cx="15" cy="10" r="1.7" fill="#fff"/></svg>',
  paint: '<svg viewBox="0 0 24 24"><path d="M4 3h13a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" fill="currentColor"/><path d="M18 6h2.5v6H12v3" fill="none" stroke="currentColor" stroke-width="2"/><rect x="10" y="15" width="4" height="7" rx="1.5" fill="currentColor"/></svg>',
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

/** Mode extras for the results card (time-trial medals, daily board, tutorial wrap-up). */
export type ResultsExtra = {
  /** Replaces "Race complete!". */
  title?: string;
  medal?: {
    /** Medal this run earned (null = none). */
    earned: Medal | null;
    /** Best medal held on this track after this run. */
    held: Medal | null;
    /** This run upgraded the held medal. */
    upgraded: boolean;
    times: MedalTimes;
    /** Gap to the next medal up (null when gold was earned). */
    chase: { medal: Medal; gapMs: number } | null;
  };
  /** Short lines under the times (e.g. "New daily best"). */
  notes?: string[];
  /** Lines that arrive later (e.g. a server rank); appended when the promise resolves. */
  later?: Promise<string[] | null>;
};

export function createHud(root: HTMLElement): {
  update(s: HudState): void;
  showResults(r: ResultsData, onAgain: () => void, onExit?: () => void, extra?: ResultsExtra | null): void;
  hideResults(): void;
  setGhost(g: { available: boolean; on: boolean }): void;
  onGhostToggle(cb: () => void): void;
  /** Twist ability slot (cooldown / charge ring); null hides it. */
  setAbility(a: AbilitySlot | null): void;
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

  // Twist ability slot: icon inside a cooldown / charge ring, key hint, name + status.
  const abSlot = el('div', 'hud-ab', undefined, hud);
  abSlot.hidden = true;
  abSlot.setAttribute('aria-label', 'Twist ability');
  const abRing = el('div', 'hud-ab-ring', undefined, abSlot);
  abRing.innerHTML = '<svg viewBox="0 0 64 64" aria-hidden="true"><circle class="hud-ab-track" cx="32" cy="32" r="27"/>'
    + '<circle class="hud-ab-fill" cx="32" cy="32" r="27" pathLength="100" transform="rotate(-90 32 32)"/></svg>';
  const abIcon = el('div', 'hud-ab-icon', undefined, abRing);
  const abKey = el('div', 'hud-ab-key', 'E', abRing);
  const abText = el('div', 'hud-ab-text', undefined, abSlot);
  const abName = el('div', 'hud-ab-name', '', abText);
  const abLabel = el('div', 'hud-ab-label', '', abText);
  abLabel.setAttribute('aria-live', 'polite');
  const abFill = abRing.querySelector<SVGCircleElement>('.hud-ab-fill')!;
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
    mk('hud-tbtn-ab', 'Twist', 'e', 'KeyE', rt);
    mk('hud-tbtn-drive', 'Drive', 'ArrowUp', 'ArrowUp', rt);
  }

  // Results overlay
  const results = el('div', 'hud-results', undefined, hud);
  results.hidden = true;
  const card = el('div', 'hud-results-card', undefined, results);
  const resTitle = el('div', 'hud-results-title', 'Race complete!', card);
  const resTotal = el('div', 'hud-results-total', '', card);
  const resMedal = el('div', 'hud-results-medal', undefined, card);
  resMedal.hidden = true;
  const resLaps = el('div', 'hud-results-laps', '', card);
  const resNotes = el('div', 'hud-results-notes', undefined, card);
  resNotes.setAttribute('aria-live', 'polite');
  let resultsGen = 0;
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
    showResults(r: ResultsData, onAgain: () => void, onExit?: () => void, extra?: ResultsExtra | null): void {
      onAgainCb = onAgain;
      onExitCb = onExit ?? null;
      exitBtn.hidden = !onExit;
      const gen = ++resultsGen;
      resTitle.textContent = extra?.title ?? 'Race complete!';
      resTotal.textContent = `Total ${formatTime(r.totalMs)}`;
      const md = extra?.medal;
      resMedal.hidden = !md;
      resMedal.replaceChildren();
      card.classList.toggle('has-medal', !!md?.earned);
      if (md) {
        const head = el('div', 'hud-medal-head', undefined, resMedal);
        head.append(medalBadge(md.earned, `hud-medal-big${md.upgraded ? ' is-new' : ''}`, 64));
        const txt = el('div', 'hud-medal-text', undefined, head);
        el('div', 'hud-medal-name', md.earned ? `${MEDAL_LABEL[md.earned]} medal${md.upgraded ? '!' : ''}` : 'No medal yet', txt);
        if (md.upgraded) el('div', 'hud-medal-new', 'New medal', txt);
        else if (md.chase) el('div', 'hud-medal-chase', `${MEDAL_LABEL[md.chase.medal]} is ${(md.chase.gapMs / 1000).toFixed(2)} s away`, txt);
        else if (md.earned === 'gold') el('div', 'hud-medal-chase', 'Top of the podium', txt);
        resMedal.append(medalTargets(md.times, md.held));
      }
      resNotes.replaceChildren();
      for (const n of extra?.notes ?? []) el('div', 'hud-results-note', n, resNotes);
      void extra?.later?.then((lines) => {
        if (gen !== resultsGen || !lines) return;
        for (const n of lines) el('div', 'hud-results-note', n, resNotes);
      }, () => undefined);
      resLaps.replaceChildren();
      r.lapTimes.forEach((t, i) => {
        const row = el('div', 'hud-results-row' + (r.bestMs === t ? ' best' : ''), undefined, resLaps);
        el('span', '', `Lap ${i + 1}`, row);
        el('span', '', formatTime(t) + (r.bestMs === t ? ' ★' : ''), row);
      });
      results.hidden = false;
    },
    hideResults(): void {
      resultsGen++;
      results.hidden = true;
    },
    setGhost(g: { available: boolean; on: boolean }): void {
      ghostBtn.textContent = !g.available ? 'No ghost' : g.on ? 'Ghost: best run' : 'Ghost: off';
      ghostBtn.classList.toggle('off', !g.available || !g.on);
      ghostBtn.setAttribute('aria-pressed', String(g.available && g.on));
    },
    setAbility(a: AbilitySlot | null): void {
      abSlot.hidden = !a;
      hud.dataset.twist = a?.twist ?? '';
      if (!a) return;
      if (last.abTwist !== a.twist) {
        last.abTwist = a.twist;
        abSlot.style.setProperty('--ab', a.color);
        abIcon.innerHTML = ABILITY_ICONS[a.twist] ?? '';
        abName.textContent = a.name;
      }
      set('abKey', abKey, a.key);
      set('abLabel', abLabel, a.label);
      const pct = String(Math.round(Math.max(0, Math.min(1, a.fill)) * 1000) / 10);
      if (last.abFill !== pct) { last.abFill = pct; abFill.style.strokeDasharray = `${pct} 100`; }
      if (abSlot.dataset.state !== a.state) abSlot.dataset.state = a.state;
      abSlot.classList.toggle('is-locked', !!a.locked);
      abSlot.classList.toggle('is-spun', !!a.spun);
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

// ============================================================================ route maps: waypoint arrow + minimap
/** Static description of an A-to-B route for the minimap (world metres; heading 0 = +z). */
export interface RouteHudMap {
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  road: readonly { x: number; z: number }[];
  gates: readonly { x: number; z: number; heading: number; halfWidth: number }[];
  lakes: readonly { x0: number; z0: number; x1: number; z1: number; r: number }[];
  chasms: readonly { x0: number; z0: number; x1: number; z1: number; r: number }[];
  ramps: readonly { x: number; z: number; heading: number }[];
}

export interface RouteHudState {
  /** Screen-relative direction to the next gate (radians, 0 = straight ahead, + = to the right); null hides the arrow. */
  arrowAngle: number | null;
  metres: number | null;
  /** e.g. "Gate 2/4" or "Finish". */
  label: string;
  car: { x: number; z: number; heading: number };
  /** Index of the next gate (highlighted on the minimap). */
  next: number;
  others?: readonly { x: number; z: number; color: string }[];
}

const ROUTE_HUD_CSS = `
.rhud-way{position:absolute;left:50%;top:118px;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;pointer-events:none;z-index:5;font:700 15px/1.1 system-ui,sans-serif;color:#fff;text-shadow:0 1px 3px rgba(0,0,0,.55)}
.rhud-arrow{width:46px;height:46px;filter:drop-shadow(0 2px 3px rgba(0,0,0,.45));transition:transform 60ms linear}
.rhud-m{margin-top:2px;font-size:18px;letter-spacing:.02em}
.rhud-label{font-size:12px;font-weight:600;opacity:.9;text-transform:uppercase;letter-spacing:.08em}
.rhud-map{position:absolute;right:14px;top:84px;pointer-events:none;z-index:5;border-radius:12px;background:rgba(20,24,40,.28);backdrop-filter:blur(2px);box-shadow:0 2px 10px rgba(0,0,0,.18)}
.rhud-map[hidden]{display:none}
.rhud-hint{position:absolute;right:16px;font:600 11px system-ui,sans-serif;color:rgba(255,255,255,.85);text-shadow:0 1px 2px rgba(0,0,0,.5);pointer-events:none;z-index:5}
`;

/** Waypoint arrow with metres to the next gate, and a minimap (M toggles it, remembered in localStorage). */
export function createRouteHud(root: HTMLElement, map: RouteHudMap): { update(s: RouteHudState): void; destroy(): void } {
  if (!document.getElementById('rhud-css')) {
    const st = document.createElement('style');
    st.id = 'rhud-css'; st.textContent = ROUTE_HUD_CSS;
    document.head.appendChild(st);
  }
  const way = el('div', 'rhud-way', undefined, root);
  way.setAttribute('aria-label', 'Next gate');
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '-24 -24 48 48');
  svg.setAttribute('class', 'rhud-arrow');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', 'M0,-21 L17,12 L0,4 L-17,12 Z');
  path.setAttribute('fill', '#FFD23F');
  path.setAttribute('stroke', '#7A4A00');
  path.setAttribute('stroke-width', '2');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  way.appendChild(svg);
  const mEl = el('div', 'rhud-m', '', way);
  const labelEl = el('div', 'rhud-label', '', way);

  // minimap
  const b = map.bounds;
  const W = b.maxX - b.minX, H = b.maxZ - b.minZ;
  const maxW = 170, maxH = 250;
  const k = Math.min(maxW / W, maxH / H);
  const cw = Math.round(W * k) + 16, chh = Math.round(H * k) + 16;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cv = el('canvas', 'rhud-map', undefined, root);
  cv.width = cw * dpr; cv.height = chh * dpr;
  cv.style.width = `${cw}px`; cv.style.height = `${chh}px`;
  const hint = el('div', 'rhud-hint', 'M  map', root);
  hint.style.top = `${84 + chh + 4}px`;
  const KEY = 'racer.minimap';
  let shown = (() => { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } })();
  cv.hidden = !shown;
  const sx = (x: number) => 8 + (x - b.minX) * k, sy = (z: number) => 8 + (b.maxZ - z) * k;
  const base = document.createElement('canvas');
  base.width = cv.width; base.height = cv.height;
  {
    const g = base.getContext('2d')!;
    g.scale(dpr, dpr);
    const caps = (list: RouteHudMap['lakes'], color: string) => {
      g.strokeStyle = color; g.lineCap = 'round';
      for (const c of list) { g.lineWidth = Math.max(2, c.r * 2 * k); g.beginPath(); g.moveTo(sx(c.x0), sy(c.z0)); g.lineTo(sx(c.x1), sy(c.z1)); g.stroke(); }
    };
    caps(map.lakes, 'rgba(80,190,220,0.9)');
    caps(map.chasms, 'rgba(30,20,30,0.85)');
    g.strokeStyle = 'rgba(255,240,210,0.95)'; g.lineWidth = 2.2; g.lineJoin = 'round';
    g.beginPath();
    map.road.forEach((p, i) => { if (i === 0) g.moveTo(sx(p.x), sy(p.z)); else g.lineTo(sx(p.x), sy(p.z)); });
    g.stroke();
    g.fillStyle = '#FF7A1A';
    for (const r of map.ramps) { g.beginPath(); g.arc(sx(r.x), sy(r.z), 2.2, 0, Math.PI * 2); g.fill(); }
  }
  const ctx = cv.getContext('2d')!;
  const drawGate = (gt: RouteHudMap['gates'][number], color: string, w: number) => {
    const cs = Math.cos(gt.heading), sn = Math.sin(gt.heading);
    ctx.strokeStyle = color; ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(sx(gt.x - cs * gt.halfWidth), sy(gt.z + sn * gt.halfWidth));
    ctx.lineTo(sx(gt.x + cs * gt.halfWidth), sy(gt.z - sn * gt.halfWidth));
    ctx.stroke();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.code !== 'KeyM' || e.repeat) return;
    shown = !shown;
    cv.hidden = !shown;
    try { localStorage.setItem(KEY, shown ? '1' : '0'); } catch { /* private mode */ }
  };
  addEventListener('keydown', onKey);
  const last: Record<string, string> = {};
  const set = (key: string, node: HTMLElement, v: string) => { if (last[key] !== v) { last[key] = v; node.textContent = v; } };

  return {
    update(s) {
      way.hidden = s.arrowAngle === null;
      if (s.arrowAngle !== null) svg.style.transform = `rotate(${s.arrowAngle}rad)`;
      set('m', mEl, s.metres === null ? '' : `${Math.max(0, Math.round(s.metres))} m`);
      set('l', labelEl, s.label);
      if (!shown) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.drawImage(base, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      map.gates.forEach((gt, i) => {
        if (i < s.next && i !== 0) return; // passed
        const end = i === 0 || i === map.gates.length - 1;
        drawGate(gt, i === s.next ? '#FFD23F' : end ? '#FFFFFF' : 'rgba(255,255,255,0.55)', i === s.next ? 3 : 2);
      });
      for (const o of s.others ?? []) { ctx.fillStyle = o.color; ctx.beginPath(); ctx.arc(sx(o.x), sy(o.z), 3, 0, Math.PI * 2); ctx.fill(); }
      const { x, z, heading } = s.car;
      ctx.save();
      ctx.translate(sx(x), sy(z));
      ctx.rotate(heading);
      ctx.fillStyle = '#FF3B6B'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(0, -6); ctx.lineTo(4.5, 5); ctx.lineTo(-4.5, 5); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.restore();
    },
    destroy() {
      removeEventListener('keydown', onKey);
      way.remove(); cv.remove(); hint.remove();
    },
  };
}
