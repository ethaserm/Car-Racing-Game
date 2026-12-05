// Shared bits for the mode UIs: medal badges (track cards, results card, daily screen) and the modes stylesheet.
// @ts-ignore -- CSS side-effect import is resolved by Vite (no ambient types needed)
import './modes.css';
import type { Medal, MedalTimes } from '../../game/modes/medals';
import { MEDALS, MEDAL_LABEL } from '../../game/modes/medals';

const FILL: Record<Medal, [string, string, string]> = {
  // face, rim/shadow, ribbon
  gold: ['#FFC43D', '#C4911A', '#F2543D'],
  silver: ['#DDE3EE', '#8E99AE', '#3DA5FF'],
  bronze: ['#E59A5C', '#A2602D', '#2E7D5B'],
};

/** Chunky medal (ribbon + disc + star). `null` draws an empty dashed slot. */
export function medalSvg(m: Medal | null, size = 40): string {
  if (!m) {
    return `<svg viewBox="0 0 40 48" width="${size}" height="${Math.round(size * 1.2)}" aria-hidden="true"><circle cx="20" cy="28" r="15" fill="rgba(43,43,43,.06)" stroke="rgba(43,43,43,.25)" stroke-width="2.4" stroke-dasharray="4 4"/></svg>`;
  }
  const [face, rim, rib] = FILL[m];
  return `<svg viewBox="0 0 40 48" width="${size}" height="${Math.round(size * 1.2)}" aria-hidden="true">
    <path d="M11 0h8l4 14h-8zM29 0h-8l-4 14h8z" fill="${rib}"/><path d="M15 14h10l-1 3h-8z" fill="rgba(0,0,0,.18)"/>
    <circle cx="20" cy="30" r="15" fill="${rim}"/><circle cx="20" cy="28" r="15" fill="${face}"/>
    <circle cx="20" cy="28" r="10.5" fill="none" stroke="${rim}" stroke-width="1.6" opacity=".6"/>
    <path d="M20 20.5l2.3 4.7 5.2.8-3.8 3.7.9 5.2-4.6-2.4-4.6 2.4.9-5.2-3.8-3.7 5.2-.8z" fill="#fff" opacity=".92"/>
  </svg>`;
}

export function medalBadge(m: Medal | null, cls = '', size = 40): HTMLElement {
  const e = document.createElement('span');
  e.className = `mmedal ${m ? `mmedal-${m}` : 'mmedal-none'} ${cls}`.trim();
  e.innerHTML = medalSvg(m, size);
  e.setAttribute('aria-hidden', 'true');
  return e;
}

const fmt = (ms: number) => {
  const t = Math.max(0, Math.round(ms));
  const m = Math.floor(t / 60000), s = (t % 60000) / 1000;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
};
export const formatMedalTime = fmt;

/** Three medal targets in a row; the earned one (and better) is lit. */
export function medalTargets(times: MedalTimes, held: Medal | null, cls = ''): HTMLElement {
  const row = document.createElement('div');
  row.className = `mmedal-row ${cls}`.trim();
  const heldIdx = held ? MEDALS.indexOf(held) : MEDALS.length;
  for (const [i, m] of MEDALS.entries()) {
    const cell = document.createElement('div');
    cell.className = `mmedal-cell${i >= heldIdx ? ' is-held' : ''}`;
    cell.dataset.medal = m;
    cell.append(medalBadge(m, '', 26));
    const t = document.createElement('span');
    t.className = 'mmedal-time';
    t.textContent = fmt(times[m]);
    cell.append(t);
    cell.setAttribute('aria-label', `${MEDAL_LABEL[m]} ${fmt(times[m])}${i >= heldIdx ? ', earned' : ''}`);
    row.append(cell);
  }
  return row;
}
