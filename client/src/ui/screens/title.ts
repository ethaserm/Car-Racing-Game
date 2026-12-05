import { btn, h, svg, type Screen } from './dom';
import { TROPHY_SVG } from './tracks';
import { MENU_TRACKS } from './tracks-data';
import { todaysChallenge } from '../../game/modes/daily';

const GARAGE_SVG = `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path d="M5 11l1.6-4.2A2 2 0 0 1 8.5 5.5h7a2 2 0 0 1 1.9 1.3L19 11h.5a1.5 1.5 0 0 1 1.5 1.5V17h-2v1.5a1.5 1.5 0 0 1-3 0V17H8v1.5a1.5 1.5 0 0 1-3 0V17H3v-4.5A1.5 1.5 0 0 1 4.5 11z" fill="#F2543D" stroke="#B53521" stroke-width="1.2" stroke-linejoin="round"/><path d="M7.2 11l1.1-3h7.4l1.1 3z" fill="#2E3F55"/><circle cx="6.5" cy="14" r="1.2" fill="#FFF4CF"/><circle cx="17.5" cy="14" r="1.2" fill="#FFF4CF"/></svg>`;

export function createTitle(a: {
  onPlay(): void; onOnline(): void; onLeaderboards(): void; onSettings(): void; onDaily?(): void; onTutorial?(): void;
  onGarage?(): void;
}): Screen {
  const el = h('section', 'mscreen mtitle', { 'aria-label': 'Title' });
  const logo = h('h1', 'mlogo', {}, h('span', 'mlogo-a', {}, 'Drift'), h('span', 'mlogo-b', {}, 'Racer'));
  const tag = h('p', 'mtag', {}, 'Golden-hour arcade drifting');
  const col = h('div', 'mbtn-col');
  const play = btn('Play', 'mbtn-primary mbtn-xl', () => a.onPlay(), 0);
  const daily = btn('Daily challenge', 'mbtn-daily', () => a.onDaily?.(), 1);
  const dailyChip = h('span', 'mchip mchip-daily', { 'aria-hidden': 'true' });
  daily.append(dailyChip);
  daily.hidden = !a.onDaily;
  const online = btn('Race online', '', () => a.onOnline(), 2);
  online.append(h('span', 'mchip mchip-new', { 'aria-hidden': 'true' }, 'Up to 8'));
  const boards = btn('Leaderboards', 'mbtn-boards', () => a.onLeaderboards(), 3);
  boards.prepend(svg(TROPHY_SVG, 'mbtn-trophy'));
  const settings = btn('Settings', '', () => a.onSettings(), 4);
  const howTo = btn('How to play', 'mbtn-ghosty mbtn-howto', () => a.onTutorial?.(), 5);
  howTo.hidden = !a.onTutorial;
  // Garage: compact tile beside Play (keeps the column short)
  const garage = btn('Garage', 'mbtn-garage', () => a.onGarage?.(), 0);
  garage.prepend(svg(GARAGE_SVG, 'mbtn-garage-ico'));
  garage.title = 'Garage: pick your car';
  garage.hidden = !a.onGarage;
  col.append(h('div', 'mtitle-playrow', {}, play, garage), daily, online, boards, h('div', 'mbtn-pair', {}, settings, howTo));
  const hint = h('p', 'mhint', {}, 'Arrow keys to move · Enter to select');
  el.append(h('div', 'mtitle-inner', {}, logo, tag, col, hint));
  return {
    el,
    onShow: () => {
      const c = todaysChallenge();
      dailyChip.textContent = MENU_TRACKS.find((t) => t.id === c.trackId)?.name ?? 'Today';
      daily.setAttribute('aria-label', `Daily challenge: ${dailyChip.textContent}`);
      play.focus({ preventScroll: true });
    },
  };
}
