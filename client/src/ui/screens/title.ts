import { btn, h, type Screen } from './dom';

export function createTitle(a: { onPlay(): void; onSettings(): void }): Screen {
  const el = h('section', 'mscreen mtitle', { 'aria-label': 'Title' });
  const logo = h('h1', 'mlogo', {}, h('span', 'mlogo-a', {}, 'Drift'), h('span', 'mlogo-b', {}, 'Racer'));
  const tag = h('p', 'mtag', {}, 'Golden-hour arcade drifting');
  const col = h('div', 'mbtn-col');
  const play = btn('Play', 'mbtn-primary mbtn-xl', () => a.onPlay(), 0);
  const online = btn('Race online', '', () => undefined, 1);
  online.disabled = true;
  online.setAttribute('aria-describedby', 'mchip-soon');
  online.append(h('span', 'mchip mchip-soon', { id: 'mchip-soon' }, 'Coming soon'));
  const settings = btn('Settings', '', () => a.onSettings(), 2);
  col.append(play, online, settings);
  const hint = h('p', 'mhint', {}, 'Arrow keys to move · Enter to select');
  el.append(h('div', 'mtitle-inner', {}, logo, tag, col, hint));
  return { el, onShow: () => play.focus({ preventScroll: true }) };
}
