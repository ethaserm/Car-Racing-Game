import type { ResultEntry, ResultsMsg } from '../../net/protocol';
import { btn, h, type Screen } from './dom';
import { formatMs } from './prefs';
import { MENU_TRACKS } from './tracks-data';
import { dot, ordinal } from './online-util';

/** Online results: podium for the top three, a full finish table, Race again (host) / Leave room. */
export function createOnlineResults(a: { onAgain(): void; onLeave(): void; onLeaderboard?(trackId: string): void }): Screen & {
  render(m: ResultsMsg, selfId: string): void;
  setHost(isHost: boolean): void;
} {
  const el = h('section', 'mscreen monres', { 'aria-label': 'Race results' });
  const title = h('h2', 'mh2 monres-title', { id: 'monres-t' }, 'Race results');
  const sub = h('p', 'monres-sub');
  const podium = h('div', 'mpodium', { 'aria-hidden': 'true' });
  const table = h('ol', 'mres', { 'aria-labelledby': 'monres-t' });
  const again = btn('Race again', 'mbtn-primary', () => a.onAgain(), 0);
  const leave = btn('Leave room', 'mbtn-ghosty', () => a.onLeave(), 1);
  let trackId = '';
  const board = btn('See leaderboard', 'mbtn-sm mbtn-ghosty monres-board', () => { if (trackId) a.onLeaderboard?.(trackId); }, 2);
  board.hidden = !a.onLeaderboard;
  const card = h('div', 'mpanel monres-card', { role: 'dialog', 'aria-labelledby': 'monres-t' },
    title, sub, podium, table, h('div', 'monres-actions', {}, again, leave), h('div', 'monres-more', {}, board));
  el.append(card);

  const time = (r: ResultEntry) => (r.place > 0 && r.finishedMs >= 0 ? formatMs(r.finishedMs) : 'DNF');
  const lap = (r: ResultEntry) => (r.bestLapMs > 0 ? formatMs(r.bestLapMs) : '--');

  function setHost(isHost: boolean) {
    again.disabled = !isHost;
    again.querySelector('.mbtn-label')!.textContent = isHost ? 'Race again' : 'Waiting for host…';
  }

  return {
    el,
    onShow() { (again.disabled ? leave : again).focus({ preventScroll: true }); },
    setHost,
    render(m, selfId) {
      trackId = m.trackId;
      const t = MENU_TRACKS.find((x) => x.id === m.trackId);
      const mine = m.results.find((r) => r.id === selfId);
      title.textContent = mine && mine.place > 0 ? `You finished ${ordinal(mine.place)}!` : mine ? 'Did not finish' : 'Race results';
      sub.textContent = `${t?.name ?? m.trackId} · ${m.laps} ${m.laps === 1 ? 'lap' : 'laps'}`;
      const finished = m.results.filter((r) => r.place > 0).sort((p, q) => p.place - q.place);
      // Podium order on screen: 2nd, 1st, 3rd.
      const slots = [finished[1], finished[0], finished[2]];
      podium.replaceChildren(...slots.map((r, i) => {
        const place = [2, 1, 3][i];
        if (!r) return h('div', `mpod mpod-${place} is-empty`, {}, h('div', 'mpod-block', {}, String(place)));
        const avatar = dot(r.color, 'mpod-car');
        return h('div', `mpod mpod-${place}${r.id === selfId ? ' is-you' : ''}`, {},
          place === 1 ? h('div', 'mpod-crown', {}, '★') : '',
          avatar,
          h('div', 'mpod-name', {}, r.name),
          h('div', 'mpod-time', {}, formatMs(r.finishedMs)),
          h('div', 'mpod-block', {}, String(place)));
      }));
      podium.hidden = finished.length === 0;
      const rows = [...m.results].sort((p, q) => (p.place || 99) - (q.place || 99));
      table.replaceChildren(
        h('li', 'mres-row mres-head', { 'aria-hidden': 'true' },
          h('span', 'mres-place', {}, '#'), h('span', ''), h('span', 'mres-name', {}, 'Racer'),
          h('span', 'mres-t', {}, 'Total'), h('span', 'mres-t', {}, 'Best lap')),
        ...rows.map((r) => h('li', `mres-row${r.id === selfId ? ' is-you' : ''}${r.place > 0 ? '' : ' is-dnf'}`, {},
          h('span', 'mres-place', {}, r.place > 0 ? ordinal(r.place) : '–'),
          dot(r.color),
          h('span', 'mres-name', {}, r.name),
          h('span', 'mres-t', {}, time(r)),
          h('span', 'mres-t mres-lap', {}, lap(r)))));
    },
  };
}
