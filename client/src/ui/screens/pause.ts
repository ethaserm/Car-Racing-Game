import { btn, h, type Screen } from './dom';

export function createPause(a: { onResume(): void; onRestart(): void; onSettings(): void; onExit(): void }): Screen {
  const el = h('section', 'mscreen mpause', { 'aria-label': 'Paused' });
  const resume = btn('Resume', 'mbtn-primary', () => a.onResume(), 0);
  const card = h('div', 'mpanel mpanel-narrow', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mpause-title' },
    h('h2', 'mh2 mpause-title', { id: 'mpause-title' }, 'Paused'),
    h('div', 'mbtn-col', {},
      resume,
      btn('Restart', '', () => a.onRestart(), 1),
      btn('Settings', '', () => a.onSettings(), 2),
      btn('Exit to menu', 'mbtn-ghosty', () => a.onExit(), 3)),
    h('p', 'mhint mhint-dark', {}, 'Esc to resume'));
  el.append(card);
  return { el, onShow: () => resume.focus({ preventScroll: true }) };
}
