// @ts-ignore -- CSS side-effect import is resolved by Vite (no ambient types needed)
import './loadout.css';
import { TWISTS, type TwistId, type TwistInfo } from '@racer/shared';
import { btn, h, type Screen } from './dom';
import { ABILITY_ICONS } from '../hud';
import { savedTwist, saveTwist } from '../../game/abilityFx';
import { audio } from '../../audio';

/** Card stats: what each twist costs / gives, in plain words. */
function stats(t: TwistInfo): string[] {
  switch (t.id) {
    case 'drift-charge': return ['3 boost tiers', 'Up to +55%'];
    case 'grapple': return [`${t.cooldown} s cooldown`, 'Pull + sling'];
    case 'ghost-trail': return [`${t.cooldown} s cooldown`, 'Spins rivals'];
    case 'paint': return [`${t.cooldown} s cooldown`, 'Lasts 60 s'];
  }
}
const KEY_HINT: Record<TwistId, string> = { 'drift-charge': 'Shift', grapple: 'E', 'ghost-trail': 'E', paint: 'E' };

function icon(id: TwistId, cls: string): HTMLElement {
  const d = h('span', cls, { 'aria-hidden': 'true' });
  d.innerHTML = ABILITY_ICONS[id] ?? '';
  return d;
}

/**
 * Twist loadout picker: four chunky cards (radio group), stored in localStorage `racer.twist`. Shown before a
 * single-player race (confirm = start) and from the online lobby (confirm = lock in). Keyboard: arrows walk the
 * cards (menu.ts), Enter / Space picks and jumps to the confirm button, 1-4 pick directly, Esc goes back.
 */
export function createLoadout(a: { onBack(): void; onConfirm(t: TwistId): void }): Screen & {
  open(o: { confirm: string; sub?: string }): void;
  selected(): TwistId;
  back(): void;
} {
  const el = h('section', 'mscreen mloadout', { 'aria-label': 'Twist loadout' });
  const back = btn('Back', 'mbtn-sm mbtn-back', () => a.onBack(), 0);
  back.prepend(h('span', 'mbtn-ico', { 'aria-hidden': 'true' }, '‹'));
  const sub = h('p', 'mloadout-sub');
  const head = h('header', 'mtracks-head mloadout-head', {}, back, h('div', 'mloadout-titles', {}, h('h2', 'mh2', {}, 'Pick your twist'), sub));
  const grid = h('div', 'mcards mloadout-cards', { role: 'radiogroup', 'aria-label': 'Twist' });
  let sel: TwistId = savedTwist();
  const go = btn('Start race', 'mbtn-primary mbtn-xl mstart mloadout-go', () => confirm(), 9);
  const goName = h('span', 'mstart-name');
  go.append(goName);

  const cards = TWISTS.map((t, i) => {
    const card = h('button', 'mcard mtwist', { type: 'button', role: 'radio', 'data-id': t.id, 'aria-label': `${t.name}. ${t.blurb}` });
    card.style.setProperty('--i', String(i + 1));
    card.style.setProperty('--tw', t.color);
    const art = h('span', 'mtwist-art', { 'aria-hidden': 'true' }, icon(t.id, 'mtwist-icon'), h('span', 'mtwist-num', {}, String(i + 1)));
    card.append(
      h('span', 'mcard-check', { 'aria-hidden': 'true' }, '✓'),
      art,
      h('span', 'mcard-name', {}, t.name),
      h('span', 'mtwist-blurb', {}, t.blurb),
      h('span', 'mcard-chips', {}, ...stats(t).map((s) => h('span', 'mchip mchip-plain', {}, s))),
      h('span', 'mtwist-how', {}, h('kbd', 'mtwist-key', {}, KEY_HINT[t.id]), h('span', '', {}, t.how)),
    );
    card.addEventListener('click', (e) => {
      select(t.id);
      if (e.detail === 0) go.focus(); // keyboard activation: jump to confirm
    });
    card.addEventListener('dblclick', () => confirm());
    card.addEventListener('focus', () => select(t.id)); // radio group: arrow focus = selection
    grid.append(card);
    return card;
  });

  function select(id: TwistId) {
    if (id !== sel) audio.click();
    sel = id;
    for (const c of cards) {
      const on = c.dataset.id === id;
      c.classList.toggle('is-selected', on);
      c.setAttribute('aria-checked', String(on));
      c.tabIndex = on ? 0 : -1;
    }
    goName.textContent = TWISTS.find((t) => t.id === id)?.name ?? '';
  }
  function confirm() { saveTwist(sel); a.onConfirm(sel); }

  // Window capture (registered before menu.ts's handler, which stops menu keys from reaching anything else).
  window.addEventListener('keydown', (e) => {
    if (!el.classList.contains('is-active')) return;
    const n = Number(e.key);
    if (Number.isInteger(n) && n >= 1 && n <= TWISTS.length && !e.repeat) {
      e.preventDefault();
      select(TWISTS[n - 1].id);
      cards[n - 1].focus();
    }
  }, true);

  el.append(h('div', 'mloadout-wrap', {}, head, grid, h('div', 'mtracks-foot', {}, go),
    h('p', 'mhint', {}, 'Arrows to browse · Enter to pick · 1-4 quick pick · Esc back')));
  select(sel);

  return {
    el,
    onShow() { (cards.find((c) => c.dataset.id === sel) ?? cards[0]).focus({ preventScroll: true }); },
    open(o) {
      sel = savedTwist();
      select(sel);
      go.querySelector('.mbtn-label')!.textContent = o.confirm;
      sub.textContent = o.sub ?? '';
      sub.hidden = !o.sub;
    },
    selected: () => sel,
    back: () => a.onBack(),
  };
}

/** Lobby button showing your twist; opens the loadout picker. */
export function createTwistButton(onClick: () => void): { el: HTMLButtonElement; set(t: TwistId): void } {
  const b = btn('', 'mbtn-sm mtwist-btn', () => onClick(), 3);
  const ico = h('span', 'mtwist-btn-ico');
  const label = b.querySelector<HTMLElement>('.mbtn-label')!;
  b.prepend(ico);
  let cur: TwistId | null = null;
  const set = (t: TwistId) => {
    if (t === cur) return;
    cur = t;
    const info = TWISTS.find((x) => x.id === t)!;
    ico.innerHTML = ABILITY_ICONS[t] ?? '';
    b.style.setProperty('--tw', info.color);
    label.textContent = `Twist: ${info.name}`;
    b.setAttribute('aria-label', `Twist: ${info.name}. Change twist`);
  };
  set(savedTwist());
  return { el: b, set };
}
