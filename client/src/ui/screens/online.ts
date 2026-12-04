import { NAME_MAX, PALETTE, ROOM_CODE_RE } from '../../net/protocol';
import { btn, h, type Screen } from './dom';
import { formatCodeInput, saveColor, savedColor, savedName, saveName } from './online-util';

export type OnlineAction = { kind: 'create' } | { kind: 'join'; code: string } | { kind: 'quick' };
export type OnlineChoice = OnlineAction & { name: string; color: string };

const COLOR_NAMES = ['Red', 'Green', 'Yellow', 'Blue', 'Orange', 'Purple', 'Cyan', 'Magenta'];

/** Online entry: name, colour, Create room / Join with code / Quick match, plus the "can't reach server" card. */
export function createOnline(a: { onBack(): void; onGo(c: OnlineChoice): void }): Screen & {
  setCode(code: string): void;
  busy(label: string | null): void;
  fail(title: string, msg: string, retry: (() => void) | null): void;
  isBusy(): boolean;
} {
  const el = h('section', 'mscreen monline', { 'aria-label': 'Race online' });
  const back = btn('Back', 'mbtn-sm mbtn-back', () => a.onBack(), 0);
  back.prepend(h('span', 'mbtn-ico', { 'aria-hidden': 'true' }, '‹'));
  const head = h('header', 'mtracks-head', {}, back, h('h2', 'mh2', {}, 'Race online'));

  // ---- form card ----
  const nameIn = h('input', 'mfield', {
    id: 'mon-name', type: 'text', maxlength: String(NAME_MAX), autocomplete: 'nickname', spellcheck: 'false', placeholder: 'Racer',
  });
  nameIn.value = savedName();
  nameIn.addEventListener('input', () => saveName(nameIn.value.trim()));

  let color = savedColor();
  const swatches = h('div', 'mswatches', { role: 'radiogroup', 'aria-labelledby': 'mon-color-l' });
  const swBtns = PALETTE.map((c, i) => {
    const b = h('button', 'mswatch', { type: 'button', role: 'radio', 'aria-label': COLOR_NAMES[i] ?? c, 'data-c': c });
    b.style.setProperty('--c', c);
    b.addEventListener('click', () => { color = c; saveColor(c); syncSw(); });
    swatches.append(b);
    return b;
  });
  const syncSw = () => swBtns.forEach((b) => {
    const on = b.dataset.c === color;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  syncSw();

  const codeIn = h('input', 'mfield mfield-code', {
    id: 'mon-code', type: 'text', inputmode: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false',
    placeholder: 'FOX-482', maxlength: '7', 'aria-label': 'Room code',
  });
  const choice = (act: OnlineAction): OnlineChoice => ({ ...act, name: nameIn.value.trim() || 'Racer', color });
  const go = (act: OnlineAction) => { if (!busyLabel) a.onGo(choice(act)); };

  const create = btn('Create room', 'mbtn-primary', () => go({ kind: 'create' }), 1);
  const join = btn('Join', 'mbtn-join', () => tryJoin(), 2);
  const quick = btn('Quick match', '', () => go({ kind: 'quick' }), 3);
  const codeErr = h('p', 'mfield-err', { 'aria-live': 'polite' });
  const syncJoin = () => { join.disabled = !ROOM_CODE_RE.test(codeIn.value); };
  codeIn.addEventListener('input', () => {
    const v = formatCodeInput(codeIn.value);
    if (v !== codeIn.value) codeIn.value = v;
    codeErr.textContent = '';
    syncJoin();
  });
  codeIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); tryJoin(); } });
  function tryJoin() {
    if (!ROOM_CODE_RE.test(codeIn.value)) { codeErr.textContent = 'Codes look like FOX-482'; codeIn.focus(); return; }
    go({ kind: 'join', code: codeIn.value });
  }
  syncJoin();

  const status = h('p', 'monline-status', { 'aria-live': 'polite' });
  const dots = h('div', 'mdots', { 'aria-hidden': 'true' }, h('span'), h('span'), h('span'));
  dots.hidden = true;

  const form = h('div', 'mpanel monline-card', {},
    h('label', 'mfield-label', { for: 'mon-name' }, 'Your name'),
    nameIn,
    h('span', 'mfield-label', { id: 'mon-color-l' }, 'Car colour'),
    swatches,
    h('div', 'monline-actions', {},
      create,
      h('div', 'monline-or', { 'aria-hidden': 'true' }, h('span', '', {}, 'or join a friend')),
      h('div', 'mjoin', {}, codeIn, join),
      codeErr,
      quick),
    dots, status);

  // ---- error card ----
  const errTitle = h('h2', 'mh2 merr-title', { id: 'mon-err-t' }, "Can't reach the race server");
  const errMsg = h('p', 'merr-msg');
  const retryBtn = btn('Retry', 'mbtn-primary', () => { const r = retry; if (r) r(); }, 0);
  const errBack = btn('Back', '', () => showForm(), 1);
  const errIcon = h('div', 'merr-icon', { 'aria-hidden': 'true' });
  errIcon.innerHTML = `<svg viewBox="0 0 64 64" width="72" height="72"><circle cx="32" cy="32" r="30" fill="#F2543D"/><path d="M18 26c8-7 20-7 28 0M23 33c5-4 13-4 18 0" fill="none" stroke="#FFF6E3" stroke-width="4.5" stroke-linecap="round"/><circle cx="32" cy="41" r="3.6" fill="#FFF6E3"/><path d="M16 48 48 16" stroke="#FFF6E3" stroke-width="4.5" stroke-linecap="round"/></svg>`;
  const errCard = h('div', 'mpanel mpanel-narrow merr-card', { role: 'alertdialog', 'aria-labelledby': 'mon-err-t' },
    errIcon, errTitle, errMsg, h('div', 'mbtn-col', {}, retryBtn, errBack));
  errCard.hidden = true;

  el.append(head, h('div', 'monline-body', {}, form, errCard));

  let busyLabel: string | null = null;
  let retry: (() => void) | null = null;
  function showForm() {
    errCard.hidden = true; form.hidden = false;
    (codeIn.value ? codeIn : create).focus({ preventScroll: true });
  }
  const all = [create, join, quick, nameIn, codeIn, ...swBtns];
  return {
    el,
    onShow() {
      if (!errCard.hidden) { retryBtn.focus({ preventScroll: true }); return; }
      (ROOM_CODE_RE.test(codeIn.value) ? join : create).focus({ preventScroll: true });
    },
    setCode(code) { codeIn.value = formatCodeInput(code); syncJoin(); errCard.hidden = true; form.hidden = false; },
    isBusy: () => busyLabel !== null,
    busy(label) {
      busyLabel = label;
      for (const x of all) x.disabled = label !== null;
      if (label === null) syncJoin();
      status.textContent = label ?? '';
      dots.hidden = label === null;
      if (label === null) { errCard.hidden = true; form.hidden = false; }
    },
    fail(title, msg, r) {
      busyLabel = null;
      for (const x of all) x.disabled = false;
      syncJoin();
      status.textContent = ''; dots.hidden = true;
      retry = r;
      retryBtn.hidden = !r;
      errTitle.textContent = title; errMsg.textContent = msg;
      form.hidden = true; errCard.hidden = false;
      (r ? retryBtn : errBack).focus({ preventScroll: true });
    },
  };
}
