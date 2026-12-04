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

/** Online "pause": a menu over the live race (the sim keeps running, nobody can pause a shared race). */
export function createOnlinePause(a: { onClose(): void; onSettings(): void; onLeave(): void }): Screen {
  const el = h('section', 'mscreen mpause', { 'aria-label': 'Race menu' });
  const back = btn('Back to race', 'mbtn-primary', () => a.onClose(), 0);
  el.append(h('div', 'mpanel mpanel-narrow', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'monp-title' },
    h('h2', 'mh2 mpause-title', { id: 'monp-title' }, 'Race menu'),
    h('p', 'mpause-live', {}, h('span', 'mlive-dot', { 'aria-hidden': 'true' }), 'Online race: the clock keeps running'),
    h('div', 'mbtn-col', {},
      back,
      btn('Settings', '', () => a.onSettings(), 1),
      btn('Leave race', 'mbtn-ghosty', () => a.onLeave(), 2)),
    h('p', 'mhint mhint-dark', {}, 'Esc to go back')));
  return { el, onShow: () => back.focus({ preventScroll: true }) };
}
