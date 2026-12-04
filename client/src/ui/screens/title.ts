import { btn, h, svg, type Screen } from './dom';
import { TROPHY_SVG } from './tracks';

export function createTitle(a: { onPlay(): void; onOnline(): void; onLeaderboards(): void; onSettings(): void }): Screen {
  const el = h('section', 'mscreen mtitle', { 'aria-label': 'Title' });
  const logo = h('h1', 'mlogo', {}, h('span', 'mlogo-a', {}, 'Drift'), h('span', 'mlogo-b', {}, 'Racer'));
  const tag = h('p', 'mtag', {}, 'Golden-hour arcade drifting');
  const col = h('div', 'mbtn-col');
  const play = btn('Play', 'mbtn-primary mbtn-xl', () => a.onPlay(), 0);
  const online = btn('Race online', '', () => a.onOnline(), 1);
  online.append(h('span', 'mchip mchip-new', { 'aria-hidden': 'true' }, 'Up to 8'));
  const boards = btn('Leaderboards', 'mbtn-boards', () => a.onLeaderboards(), 2);
  boards.prepend(svg(TROPHY_SVG, 'mbtn-trophy'));
  const settings = btn('Settings', '', () => a.onSettings(), 3);
  col.append(play, online, boards, settings);
  const hint = h('p', 'mhint', {}, 'Arrow keys to move · Enter to select');
  el.append(h('div', 'mtitle-inner', {}, logo, tag, col, hint));
  return { el, onShow: () => play.focus({ preventScroll: true }) };
}
