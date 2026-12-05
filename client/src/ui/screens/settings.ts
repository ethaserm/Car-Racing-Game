import { btn, h, type Screen } from './dom';
import { prefs, type Quality } from './prefs';

const CONTROLS: Array<[string, string[][]]> = [
  ['Drive', [['W'], ['↑']]],
  ['Brake / reverse', [['S'], ['↓']]],
  ['Steer', [['A', 'D'], ['←', '→']]],
  ['Drift (hold in a turn, release to boost)', [['Shift']]],
  ['Jump', [['Space']]],
  ['Restart', [['R']]],
  ['Pause', [['Esc']]],
];

export function createSettings(a: {
  onBack(): void; onQuality(q: Quality): void; onGhost(on: boolean): void; onVolume(v: number): void;
  /** Replay the first-run tutorial (hidden when absent or during a race). */
  onTutorial?(): void; canTutorial?(): boolean;
}): Screen {
  const el = h('section', 'mscreen msettings', { 'aria-label': 'Settings' });
  const card = h('div', 'mpanel', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mset-title' });
  const back = btn('Done', 'mbtn-sm mbtn-primary', () => a.onBack(), 0);
  card.append(h('header', 'mpanel-head', {}, h('h2', 'mh2', { id: 'mset-title' }, 'Settings'), back));

  // Graphics quality: segmented control
  const seg = h('div', 'mseg', { role: 'group', 'aria-labelledby': 'mset-q' });
  const qBtns = (['high', 'low'] as Quality[]).map((q) => {
    const b = btn(q === 'high' ? 'High' : 'Low', 'mseg-btn', () => { prefs.quality = q; sync(); a.onQuality(q); });
    b.dataset.q = q;
    seg.append(b);
    return b;
  });
  const row = (id: string, label: string, sub: string, ctl: HTMLElement) =>
    h('div', 'mrow', {}, h('div', 'mrow-text', {}, h('span', 'mrow-label', { id }, label), h('span', 'mrow-sub', {}, sub)), ctl);

  // Ghost: switch
  const sw = h('button', 'mswitch', { type: 'button', role: 'switch', 'aria-labelledby': 'mset-g' });
  sw.append(h('span', 'mswitch-knob'));
  sw.addEventListener('click', () => { prefs.ghostOn = !prefs.ghostOn; sync(); a.onGhost(prefs.ghostOn); });

  // Volume slider
  const vol = h('input', 'mrange', { type: 'range', min: '0', max: '100', step: '5', 'aria-labelledby': 'mset-v' });
  const volVal = h('output', 'mrange-val');
  vol.addEventListener('input', () => { prefs.volume = Number(vol.value) / 100; sync(); a.onVolume(prefs.volume); });
  const volWrap = h('div', 'mrange-wrap', {}, vol, volVal);

  const table = h('table', 'mkeys');
  table.append(h('caption', '', {}, 'Controls'));
  const tb = h('tbody');
  for (const [action, combos] of CONTROLS) {
    const keys = h('td');
    combos.forEach((combo, i) => {
      if (i) keys.append(h('span', 'mkeys-or', {}, 'or'));
      for (const k of combo) keys.append(h('kbd', '', {}, k));
    });
    tb.append(h('tr', '', {}, h('th', '', { scope: 'row' }, action), keys));
  }
  table.append(tb);

  const tut = btn('Play', 'mbtn-sm', () => a.onTutorial?.());
  const tutRow = row('mset-t', 'Tutorial', 'Drive, drift, boost, jump and shortcuts in a guided run', tut);
  card.append(
    row('mset-q', 'Graphics quality', 'Low turns off post effects for older devices', seg),
    row('mset-g', 'Ghost car', 'Race against your best lap', sw),
    row('mset-v', 'Master volume', '', volWrap),
    tutRow,
    table,
  );
  el.append(card);

  function sync() {
    const q = prefs.quality;
    for (const b of qBtns) b.setAttribute('aria-pressed', String(b.dataset.q === q));
    sw.setAttribute('aria-checked', String(prefs.ghostOn));
    const v = Math.round(prefs.volume * 100);
    vol.value = String(v);
    vol.style.setProperty('--v', `${v}%`);
    volVal.textContent = `${v}%`;
  }
  return { el, onShow() { tutRow.hidden = !a.onTutorial || (a.canTutorial ? !a.canTutorial() : false); sync(); qBtns.find((b) => b.dataset.q === prefs.quality)?.focus({ preventScroll: true }); } };
}
