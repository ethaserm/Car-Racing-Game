import { btn, h, svg, type Screen } from './dom';
import { MENU_TRACKS, trackPath, type MenuTrack } from './tracks-data';
import { formatMs, prefs } from './prefs';

const GHOST_ICON = `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 2a8 8 0 0 0-8 8v12l3-2 2.5 2 2.5-2 2.5 2 2.5-2 3 2V10a8 8 0 0 0-8-8z" fill="currentColor"/><circle cx="9" cy="10" r="1.6" fill="#7B4DFF"/><circle cx="15" cy="10" r="1.6" fill="#7B4DFF"/></svg>`;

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

export function createTracks(a: { onBack(): void; onStart(id: string): void; initial: string }): Screen & {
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
      ghost,
    );
    card.addEventListener('click', (e) => {
      select(t.id);
      // Keyboard activation (Enter/Space) jumps to the start button; double-click starts straight away.
      if (e.detail === 0) start.focus();
      else if (e.detail >= 2) a.onStart(t.id);
    });
    card.addEventListener('focus', () => select(t.id));
    grid.append(card);
    return { t, card, best, ghost };
  });

  function select(id: string) {
    sel = id;
    for (const c of cards) {
      const on = c.t.id === id;
      c.card.classList.toggle('is-selected', on);
      c.card.setAttribute('aria-checked', String(on));
      c.card.tabIndex = on ? 0 : -1;
      if (on) startName.textContent = c.t.name;
    }
  }
  function refresh() {
    for (const c of cards) {
      const ms = prefs.bestMs(c.t.id);
      c.best.textContent = formatMs(ms);
      c.best.classList.toggle('is-none', ms === null);
      c.ghost.hidden = !prefs.hasGhost(c.t.id);
      const label = `${c.t.name}, ${c.t.difficulty}, ${c.t.laps} laps, best ${ms === null ? 'none' : formatMs(ms)}${c.ghost.hidden ? '' : ', ghost available'}`;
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
