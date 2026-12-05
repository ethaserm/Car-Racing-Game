// Daily challenge screen: today's seeded track + twist, medal targets, your best today, and the day's online board
// (or a friendly offline state), with a countdown to the next challenge.
import { btn, h, type Screen } from './dom';
import { minimap } from './tracks';
import { MENU_TRACKS } from './tracks-data';
import { formatMs } from './prefs';
import { twistLabel } from './online-util';
import { medalBadge, medalTargets } from './modes';
import { medalFor, medalTimes } from '../../game/modes/medals';
import { fetchDailyBoard, loadDailyLocal, msUntilNextDaily, todaysChallenge, type DailyChallenge } from '../../game/modes/daily';
import type { LeaderboardRow } from '@racer/shared';

const CAL_SVG = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="4" fill="#fff" stroke="#C4911A" stroke-width="1.6"/><rect x="3" y="5" width="18" height="6" rx="3" fill="#F2543D"/><rect x="7" y="2.5" width="2.4" height="5" rx="1.2" fill="#2B2B2B"/><rect x="14.6" y="2.5" width="2.4" height="5" rx="1.2" fill="#2B2B2B"/><path d="m8.5 15.5 2.3 2.2 4.7-4.7" fill="none" stroke="#2E7D5B" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const prettyDate = (iso: string) => {
  try { return new Date(`${iso}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }); } catch { return iso; }
};
const countdown = (ms: number) => {
  const m = Math.max(0, Math.floor(ms / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`;
};

export function createDaily(a: {
  onBack(): void; onStart(c: DailyChallenge): void;
  /** Injectable for screenshots / tests. */
  now?: () => number; board?: (key: string, signal: AbortSignal) => Promise<LeaderboardRow[]>;
}): Screen & { challenge(): DailyChallenge } {
  const now = a.now ?? Date.now;
  const loadBoard = a.board ?? ((key, signal) => fetchDailyBoard(key, signal));
  const el = h('section', 'mscreen mdaily', { 'aria-label': 'Daily challenge' });
  const back = btn('Back', 'mbtn-sm mbtn-back', () => a.onBack(), 0);
  back.prepend(h('span', 'mbtn-ico', { 'aria-hidden': 'true' }, '‹'));
  const dateEl = h('span', 'mdaily-date');
  const head = h('header', 'mtracks-head', {}, back, h('h2', 'mh2', {}, 'Daily challenge'), h('div', 'mdaily-cal', {}, dateEl));
  dateEl.insertAdjacentHTML('beforebegin', CAL_SVG);

  // left: the challenge card
  const mapSlot = h('div', 'mdaily-map');
  const name = h('div', 'mcard-name');
  const chips = h('div', 'mcard-chips');
  const medalsSlot = h('div', 'mdaily-medals');
  const bestVal = h('span', 'mcard-best-val');
  const bestMedal = h('span', 'mdaily-bestmedal');
  const tries = h('span', 'mdaily-tries');
  const card = h('div', 'mdaily-card mpanel', {},
    mapSlot, name, chips,
    h('div', 'mdaily-sub', {}, 'Beat the medal times'), medalsSlot,
    h('div', 'mcard-best', {}, h('span', 'mcard-best-label', {}, 'Your best today'), h('span', 'mdaily-bestwrap', {}, bestMedal, bestVal)),
    tries);

  // right: today's board
  const rows = h('ol', 'mdaily-rows');
  const status = h('p', 'mdaily-status', { role: 'status', 'aria-live': 'polite' });
  const next = h('p', 'mdaily-next');
  const board = h('div', 'mdaily-board mpanel', {}, h('h3', 'mdaily-h3', {}, "Today's board"), rows, status, next);

  const start = btn("Race today's challenge", 'mbtn-primary mbtn-xl mstart', () => a.onStart(cur), 9);
  el.append(head, h('div', 'mdaily-body', {}, card, board), h('div', 'mtracks-foot', {}, start));

  let cur = todaysChallenge(now());
  let ac: AbortController | null = null;
  let tick = 0;

  function render() {
    cur = todaysChallenge(now());
    const t = MENU_TRACKS.find((x) => x.id === cur.trackId) ?? MENU_TRACKS[0];
    dateEl.textContent = prettyDate(cur.date);
    mapSlot.replaceChildren(minimap(t));
    name.textContent = t.name;
    chips.replaceChildren(
      h('span', `mchip mchip-${t.difficulty.toLowerCase()}`, {}, t.difficulty),
      h('span', 'mchip mchip-plain', {}, `${t.laps} laps`),
      h('span', 'mchip mchip-twist', {}, `Twist: ${twistLabel(cur.twist)}`),
      h('span', 'mchip mchip-plain mchip-seed', { title: 'Daily seed' }, `#${cur.seed.toString(36).toUpperCase()}`));
    const times = medalTimes(cur.trackId);
    const local = loadDailyLocal(cur.key);
    const held = local.bestTotalMs === null ? null : medalFor(cur.trackId, local.bestTotalMs);
    medalsSlot.replaceChildren(...(times ? [medalTargets(times, held)] : []));
    bestVal.textContent = formatMs(local.bestTotalMs);
    bestVal.classList.toggle('is-none', local.bestTotalMs === null);
    bestMedal.replaceChildren(...(held ? [medalBadge(held, '', 24)] : []));
    tries.textContent = local.attempts ? `${local.attempts} ${local.attempts === 1 ? 'run' : 'runs'} finished today` : 'No runs yet today. One seed for everyone, all day.';
    start.setAttribute('aria-label', `Race today's challenge: ${t.name}`);
    next.textContent = `New challenge in ${countdown(msUntilNextDaily(now()))}`;
    refreshBoard(local.bestTotalMs);
  }

  function rowEl(rank: number, nm: string, ms: number, you = false) {
    return h('li', `mdaily-row${you ? ' is-you' : ''}`, {}, h('span', 'mdaily-rank', {}, String(rank)), h('span', 'mdaily-name', {}, nm), h('span', 'mdaily-time', {}, formatMs(ms)));
  }

  function refreshBoard(localBest: number | null) {
    ac?.abort();
    const ctl = new AbortController();
    ac = ctl;
    rows.replaceChildren();
    status.textContent = 'Checking the board…';
    status.dataset.kind = 'busy';
    loadBoard(cur.key, ctl.signal).then((entries) => {
      if (ctl.signal.aborted) return;
      // Your local best sits in the list at its rank (solo dailies stay on this device until the server accepts them).
      const list: Array<{ name: string; ms: number; you: boolean }> = entries.map((e) => ({ name: e.name, ms: e.totalMs, you: false }));
      if (localBest !== null && !entries.some((e) => Math.abs(e.totalMs - localBest) < 1)) list.push({ name: 'You (this device)', ms: localBest, you: true });
      list.sort((x, y) => x.ms - y.ms);
      const youAt = list.findIndex((x) => x.you);
      const shown = list.slice(0, 8);
      if (youAt >= 8) shown[7] = list[youAt];
      rows.replaceChildren(...shown.map((e) => rowEl(list.indexOf(e) + 1, e.name, e.ms, e.you)));
      status.dataset.kind = 'ok';
      status.textContent = entries.length ? '' : 'No times yet today. Set the first one!';
    }, () => {
      if (ctl.signal.aborted) return;
      status.dataset.kind = 'offline';
      rows.replaceChildren(...(localBest !== null ? [rowEl(1, 'You (this device)', localBest, true)] : []));
      status.textContent = "Can't reach the board right now. Your daily best is saved on this device.";
    });
  }

  return {
    el,
    challenge: () => cur,
    onShow() {
      render();
      clearInterval(tick);
      tick = window.setInterval(() => {
        if (!el.classList.contains('is-active')) { clearInterval(tick); ac?.abort(); return; }
        if (todaysChallenge(now()).key !== cur.key) render(); // UTC midnight rolled over
        else next.textContent = `New challenge in ${countdown(msUntilNextDaily(now()))}`;
      }, 30_000);
      start.focus({ preventScroll: true });
    },
  };
}
