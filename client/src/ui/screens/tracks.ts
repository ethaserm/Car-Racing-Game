import { btn, h, svg, type Screen } from './dom';
import { MENU_TRACKS, trackPath, type MenuTrack } from './tracks-data';
import { formatMs, prefs } from './prefs';
import { medalTargets } from './modes';
import { loadMedal, medalTimes, MEDAL_LABEL } from '../../game/modes/medals';

const GHOST_ICON = `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 2a8 8 0 0 0-8 8v12l3-2 2.5 2 2.5-2 2.5 2 2.5-2 3 2V10a8 8 0 0 0-8-8z" fill="currentColor"/><circle cx="9" cy="10" r="1.6" fill="#7B4DFF"/><circle cx="15" cy="10" r="1.6" fill="#7B4DFF"/></svg>`;

export const TROPHY_SVG = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M7 3h10v2h3v3a4 4 0 0 1-4 4h-.3A5 5 0 0 1 13 14.9V18h3v3H8v-3h3v-3.1A5 5 0 0 1 8.3 12H8a4 4 0 0 1-4-4V5h3zm0 4H6v1a2 2 0 0 0 1.2 1.8A5 5 0 0 1 7 8.5zm10 0v1.5a5 5 0 0 1-.2 1.3A2 2 0 0 0 18 8V7z" fill="#FFC43D" stroke="#C4911A" stroke-width="1.2" stroke-linejoin="round"/></svg>`;

export function minimap(t: MenuTrack): HTMLElement {
  const W = 220, H = 130;
  const p = trackPath(t, W, H, 18);
  const [sx, sy] = p.start;
  const ang = (Math.atan2(p.dir[1], p.dir[0]) * 180) / Math.PI + 90;
  return svg(`<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img">
    <path d="${p.d}" fill="none" stroke="#000" stroke-opacity=".14" stroke-width="16" stroke-linejoin="round" transform="translate(0 4)"/>
    <path d="${p.d}" fill="none" stroke="#3A3A44" stroke-width="13" stroke-linejoin="round"/>
    <path d="${p.d}" fill="none" stroke="#FFF6E3" stroke-width="1.8" stroke-dasharray="5 6" stroke-linejoin="round" opacity=".9"/>
    <g transform="translate(${sx.toFixed(1)} ${sy.toFixed(1)}) rotate(${ang.toFixed(1)})">
      <rect x="-8" y="-3" width="16" height="6" fill="#fff"/>
      <rect x="-8" y="-3" width="4" height="3" fill="#2B2B2B"/><rect x="0" y="-3" width="4" height="3" fill="#2B2B2B"/>
      <rect x="-4" y="0" width="4" height="3" fill="#2B2B2B"/><rect x="4" y="0" width="4" height="3" fill="#2B2B2B"/>
    </g>
  </svg>`, 'mcard-map');
}

export function createTracks(a: { onBack(): void; onStart(id: string): void; onLeaderboard?(id: string): void; initial: string }): Screen & {
  selected(): string; select(id: string): void;
} {
  const el = h('section', 'mscreen mtracks', { 'aria-label': 'Track select' });
  const back = btn('Back', 'mbtn-sm mbtn-back', () => a.onBack(), 0);
  back.prepend(h('span', 'mbtn-ico', { 'aria-hidden': 'true' }, '‹'));
  const head = h('header', 'mtracks-head', {}, back, h('h2', 'mh2', {}, 'Pick a track'));
  const grid = h('div', 'mcards', { role: 'radiogroup', 'aria-label': 'Tracks' });
  let sel = MENU_TRACKS.some((t) => t.id === a.initial) ? a.initial : MENU_TRACKS[0].id;
  const start = btn('Start race', 'mbtn-primary mbtn-xl mstart', () => a.onStart(sel), 9);
  const startName = h('span', 'mstart-name');
  start.append(startName);

  const cards = MENU_TRACKS.map((t, i) => {
    const card = h('button', 'mcard', { type: 'button', role: 'radio', 'data-id': t.id });
    card.style.setProperty('--i', String(i + 1));
    const best = h('span', 'mcard-best-val');
    const medals = h('span', 'mcard-medals');
    const ghost = h('span', 'mchip mchip-ghost');
    ghost.innerHTML = `${GHOST_ICON}<span>Ghost ready</span>`;
    const chips = h('div', 'mcard-chips', {},
      h('span', `mchip mchip-${t.difficulty.toLowerCase()}`, {}, t.difficulty),
      h('span', 'mchip mchip-plain', {}, `${t.laps} laps`),
      ...(t.lengthM ? [h('span', 'mchip mchip-plain', {}, `${(t.lengthM / 1000).toFixed(1)} km`)] : []));
    card.append(
      h('span', 'mcard-check', { 'aria-hidden': 'true' }, '✓'),
      minimap(t),
      h('span', 'mcard-name', {}, t.name),
      chips,
      h('span', 'mcard-best', {}, h('span', 'mcard-best-label', {}, 'Your best'), best),
      medals,
      ghost,
    );
    card.addEventListener('click', (e) => {
      select(t.id);
      // Keyboard activation (Enter/Space) jumps to the start button; double-click starts straight away.
      if (e.detail === 0) start.focus();
      else if (e.detail >= 2) a.onStart(t.id);
    });
    card.addEventListener('focus', () => select(t.id));
    // Trophy -> that track's leaderboard. A sibling of the card (buttons cannot nest), laid over its map corner.
    const lb = h('button', 'mcard-lb', { type: 'button', 'aria-label': `${t.name} leaderboard`, title: 'Leaderboard' });
    lb.innerHTML = TROPHY_SVG;
    lb.addEventListener('click', () => { select(t.id); a.onLeaderboard?.(t.id); });
    lb.hidden = !a.onLeaderboard;
    const wrap = h('div', 'mcard-wrap', {}, card, lb);
    wrap.style.setProperty('--i', String(i + 1));
    grid.append(wrap);
    return { t, card, best, ghost, lb, medals };
  });

  function select(id: string) {
    sel = id;
    for (const c of cards) {
      const on = c.t.id === id;
      c.card.classList.toggle('is-selected', on);
      c.card.setAttribute('aria-checked', String(on));
      c.card.tabIndex = on ? 0 : -1;
      c.lb.tabIndex = on ? 0 : -1;
      if (on) startName.textContent = c.t.name;
    }
  }
  function refresh() {
    for (const c of cards) {
      const ms = prefs.bestMs(c.t.id);
      c.best.textContent = formatMs(ms);
      c.best.classList.toggle('is-none', ms === null);
      c.ghost.hidden = !prefs.hasGhost(c.t.id);
      const times = medalTimes(c.t.id);
      const held = loadMedal(c.t.id).medal;
      c.medals.replaceChildren(...(times ? [medalTargets(times, held, 'is-compact')] : []));
      const label = `${c.t.name}, ${c.t.difficulty}, ${c.t.laps} laps, best ${ms === null ? 'none' : formatMs(ms)}${held ? `, ${MEDAL_LABEL[held]} medal` : ''}${c.ghost.hidden ? '' : ', ghost available'}`;
      c.card.setAttribute('aria-label', label);
    }
  }
  select(sel);
  el.append(head, grid, h('div', 'mtracks-foot', {}, start));
  return {
    el,
    onShow() { refresh(); cards.find((c) => c.t.id === sel)?.card.focus({ preventScroll: true }); },
    selected: () => sel,
    select,
  };
}
