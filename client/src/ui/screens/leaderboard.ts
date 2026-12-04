import type { LeaderboardRow } from '../../net/protocol';
import { btn, h, type Screen } from './dom';
import { formatMs, prefs } from './prefs';
import { MENU_TRACKS, type MenuTrack } from './tracks-data';
import { minimap } from './tracks';
import { dot, httpUrl, ordinal, savedName } from './online-util';

// All-time online leaderboards: one tab per track, top 20 validated online finishes, your rank (even outside the
// top 20) and your local solo best, which never goes on the board.

const TOP_N = 20;
const FETCH_TIMEOUT_MS = 6000;
const CACHE_MS = 30_000;
const SKELETON_ROWS = 8;

type RankInfo = { rank: number; totalMs: number; bestLapMs: number; total: number; name?: string };
type TrackBoard = { entries: LeaderboardRow[]; rank: RankInfo | null; at: number };

const MEDAL = ['#FFC43D', '#C9D3E2', '#E4A27A'];
const MEDAL_SHADOW = ['#C4911A', '#8E9AB0', '#B97650'];
const medalSvg = (place: number) => `<svg viewBox="0 0 32 36" width="30" height="34" aria-hidden="true">
  <path d="M8 1h7l4 12h-7zM24 1h-7l-4 12h7z" fill="${place === 1 ? '#F2543D' : place === 2 ? '#3DA5FF' : '#2E7D5B'}"/>
  <circle cx="16" cy="22" r="11" fill="${MEDAL_SHADOW[place - 1]}"/><circle cx="16" cy="20.5" r="11" fill="${MEDAL[place - 1]}"/>
  <text x="16" y="25.5" text-anchor="middle" font-family="Fredoka, sans-serif" font-weight="700" font-size="14" fill="${place === 1 ? '#8A5A00' : '#fff'}">${place}</text></svg>`;

async function getJson<T>(path: string, signal: AbortSignal): Promise<{ status: number; body: T | null }> {
  const res = await fetch(`${httpUrl()}${path}`, { signal });
  if (res.status === 404) return { status: 404, body: null };
  if (!res.ok) throw new Error(`leaderboard ${res.status}`);
  return { status: res.status, body: (await res.json()) as T };
}

async function loadBoard(trackId: string, name: string, parent: AbortSignal): Promise<TrackBoard> {
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  parent.addEventListener('abort', onAbort);
  const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
  try {
    const id = encodeURIComponent(trackId);
    const topP = getJson<{ entries?: LeaderboardRow[] }>(`/leaderboard/${id}?limit=${TOP_N}`, ac.signal);
    // The rank lookup is best-effort: a failure there must not hide the board.
    const rankP = name
      ? getJson<RankInfo>(`/leaderboard/${id}/rank?name=${encodeURIComponent(name)}`, ac.signal).then((r) => r.body, () => null)
      : Promise.resolve(null);
    const [top, rank] = await Promise.all([topP, rankP]);
    const entries = Array.isArray(top.body?.entries) ? top.body!.entries : [];
    return { entries, rank, at: Date.now() };
  } finally {
    clearTimeout(timer);
    parent.removeEventListener('abort', onAbort);
  }
}

export function createLeaderboard(a: { onBack(): void }): Screen & {
  /** Select a track tab (and refetch). */
  open(trackId: string): void;
  /** Move the selected tab by +-1 (arrow keys). */
  step(dir: number): void;
} {
  const el = h('section', 'mscreen mlb', { 'aria-label': 'Leaderboards' });
  const back = btn('Back', 'mbtn-sm mbtn-back', () => a.onBack(), 0);
  back.prepend(h('span', 'mbtn-ico', { 'aria-hidden': 'true' }, '‹'));
  const head = h('header', 'mtracks-head mlb-head', {}, back, h('h2', 'mh2', { id: 'mlb-t' }, 'Leaderboards'));

  // ---- tabs ----
  const tablist = h('div', 'mlb-tabs', { role: 'tablist', 'aria-labelledby': 'mlb-t' });
  const tabs = MENU_TRACKS.map((t, i) => {
    const tab = h('button', 'mlb-tab', { type: 'button', role: 'tab', id: `mlb-tab-${t.id}`, 'aria-controls': 'mlb-panel', 'data-id': t.id });
    tab.style.setProperty('--i', String(i + 1));
    tab.append(minimap(t), h('span', 'mlb-tab-text', {},
      h('span', 'mlb-tab-name', {}, t.name),
      h('span', `mchip mchip-${t.difficulty.toLowerCase()}`, {}, t.difficulty)));
    tab.addEventListener('click', () => select(t.id, true));
    tablist.append(tab);
    return { t, tab };
  });

  // ---- side: track + you ----
  const sideMap = h('div', 'mlb-sidemap');
  const sideName = h('h3', 'mlb-side-name');
  const sideChips = h('div', 'mcard-chips');
  const rankVal = h('span', 'mlb-stat-val');
  const rankSub = h('span', 'mlb-stat-sub');
  const rankBox = h('div', 'mlb-stat mlb-stat-rank', {}, h('span', 'mlb-stat-label', {}, 'Your online rank'), rankVal, rankSub);
  const soloVal = h('span', 'mlb-stat-val');
  const soloSub = h('span', 'mlb-stat-sub');
  const soloBox = h('div', 'mlb-stat mlb-stat-solo', {},
    h('span', 'mlb-stat-label', {}, 'Your solo best ', h('span', 'mlb-stat-nr', {}, '(not ranked)')), soloVal, soloSub);
  const side = h('aside', 'mlb-side', {}, sideMap, sideName, sideChips, h('div', 'mlb-stats', {}, rankBox, soloBox));

  // ---- board ----
  const boardTitle = h('h3', 'mlb-board-title', {}, 'All-time top 20');
  const boardNote = h('span', 'mlb-board-note', {}, 'Online races only');
  const list = h('ol', 'mlb-list', { 'aria-label': 'Top times' });
  const status = h('p', 'mlb-status', { role: 'status', 'aria-live': 'polite' });
  const offIcon = h('div', 'merr-icon mlb-off-icon', { 'aria-hidden': 'true' });
  offIcon.innerHTML = `<svg viewBox="0 0 64 64" width="64" height="64"><circle cx="32" cy="32" r="30" fill="#3DA5FF"/><path d="M15 38a9 9 0 0 1 4-17 12 12 0 0 1 23-2 9.5 9.5 0 0 1 8 19z" fill="#FFF6E3"/><path d="M26 30h12M26 30l3-3M26 30l3 3" stroke="#3DA5FF" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M14 50 50 14" stroke="#FFF6E3" stroke-width="4.5" stroke-linecap="round"/></svg>`;
  const retry = btn('Try again', 'mbtn-sm mbtn-primary', () => load(true), 0);
  const offline = h('div', 'mlb-offline', {},
    offIcon,
    h('p', 'mlb-off-title', {}, "Leaderboards need the race server — they'll appear when you're online"),
    h('p', 'mlb-off-sub', {}, 'Your solo bests are still saved on this device.'),
    retry);
  offline.hidden = true;
  const board = h('div', 'mlb-board', { role: 'tabpanel', id: 'mlb-panel', 'aria-labelledby': `mlb-tab-${MENU_TRACKS[0].id}` },
    h('div', 'mlb-board-head', {}, boardTitle, boardNote), list, offline, status);

  el.append(head, tablist, h('div', 'mlb-body', {}, side, board));

  let sel = MENU_TRACKS[0].id;
  const cache = new Map<string, TrackBoard>();
  let ac: AbortController | null = null;

  const track = (): MenuTrack => MENU_TRACKS.find((t) => t.id === sel) ?? MENU_TRACKS[0];
  const myName = () => savedName().normalize('NFKC').replace(/\s+/g, ' ').trim();

  function select(id: string, focus = false) {
    if (!MENU_TRACKS.some((t) => t.id === id)) id = MENU_TRACKS[0].id;
    const changed = id !== sel;
    sel = id;
    for (const { t, tab } of tabs) {
      const on = t.id === id;
      tab.setAttribute('aria-selected', String(on));
      tab.classList.toggle('is-selected', on);
      tab.tabIndex = on ? 0 : -1;
      if (on && focus) tab.focus({ preventScroll: true });
      if (on) tab.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
    board.setAttribute('aria-labelledby', `mlb-tab-${id}`);
    renderSide();
    if (changed || !cache.has(id)) load(false);
  }

  function renderSide() {
    const t = track();
    sideMap.replaceChildren(minimap(t));
    sideName.textContent = t.name;
    sideChips.replaceChildren(
      h('span', `mchip mchip-${t.difficulty.toLowerCase()}`, {}, t.difficulty),
      h('span', 'mchip mchip-plain', {}, `${t.laps} laps`),
      ...(t.lengthM ? [h('span', 'mchip mchip-plain', {}, `${(t.lengthM / 1000).toFixed(1)} km`)] : []));
    const solo = prefs.bestMs(t.id);
    soloVal.textContent = solo === null ? '--' : formatMs(solo);
    soloVal.classList.toggle('is-none', solo === null);
    soloSub.textContent = solo === null ? 'Finish a solo race to set one' : 'Single-player, on this device';
  }

  function setRank(state: 'loading' | 'offline' | 'noname' | 'none' | RankInfo) {
    rankBox.classList.toggle('is-skel', state === 'loading');
    rankVal.classList.toggle('is-none', typeof state === 'string');
    if (state === 'loading') { rankVal.textContent = ''; rankSub.textContent = ''; return; }
    if (state === 'offline') { rankVal.textContent = '--'; rankSub.textContent = 'Offline'; return; }
    if (state === 'noname') { rankVal.textContent = '--'; rankSub.textContent = 'Race online to get ranked'; return; }
    if (state === 'none') { rankVal.textContent = '--'; rankSub.textContent = 'No online finish here yet'; return; }
    rankVal.textContent = `#${state.rank}`;
    rankSub.textContent = `of ${state.total} · ${formatMs(state.totalMs)}`;
  }

  function skeleton() {
    list.replaceChildren(head_(), ...Array.from({ length: SKELETON_ROWS }, (_, i) => {
      const r = h('li', 'mlb-row is-skel', { 'aria-hidden': 'true' },
        h('span', 'mlb-rank', {}, h('i', 'mlb-bone mlb-bone-dot')), h('i', 'mlb-bone mlb-bone-dot'),
        h('span', 'mlb-name', {}, h('i', 'mlb-bone')), h('span', 'mlb-t', {}, h('i', 'mlb-bone')), h('span', 'mlb-t mlb-lap', {}, h('i', 'mlb-bone')));
      r.style.setProperty('--w', `${46 + ((i * 37) % 40)}%`);
      r.style.setProperty('--d', `${i * 70}ms`);
      return r;
    }));
  }

  function head_() {
    return h('li', 'mlb-row mlb-row-head', { 'aria-hidden': 'true' },
      h('span', 'mlb-rank', {}, '#'), h('span', ''), h('span', 'mlb-name', {}, 'Racer'),
      h('span', 'mlb-t', {}, 'Total'), h('span', 'mlb-t mlb-lap', {}, 'Best lap'));
  }

  function row(r: { name: string; totalMs: number; bestLapMs: number }, rank: number, you: boolean, cls = '') {
    const medal = rank >= 1 && rank <= 3;
    const rk = h('span', 'mlb-rank', { 'aria-label': ordinal(rank) });
    if (medal) rk.innerHTML = medalSvg(rank); else rk.textContent = String(rank);
    const lap = r.bestLapMs > 0 ? formatMs(r.bestLapMs) : '--';
    const name = h('span', 'mlb-name', {}, h('span', 'mlb-name-txt', {}, r.name));
    if (you) name.append(h('span', 'mchip mchip-you', {}, 'You'));
    return h('li', `mlb-row${medal ? ` is-medal is-p${rank}` : ''}${you ? ' is-you' : ''} ${cls}`.trim(), {},
      rk,
      dot('#CFC4AE', 'mlb-dot'),
      h('span', 'mlb-who', {}, name, h('span', 'mlb-sub', {}, `Best lap ${lap}`)),
      h('span', 'mlb-t', {}, formatMs(r.totalMs)),
      h('span', 'mlb-t mlb-lap', {}, lap));
  }

  function render(b: TrackBoard) {
    offline.hidden = true;
    list.hidden = false;
    const me = b.rank?.name ?? myName();
    let youShown = false;
    const rows = b.entries.map((e, i) => {
      // The board keeps every finish, so a name can appear more than once: highlight the best (first) one.
      const you = !!me && !youShown && e.name === me;
      if (you) youShown = true;
      return row(e, i + 1, you);
    });
    if (b.rank && !youShown && b.rank.rank > b.entries.length) {
      rows.push(h('li', 'mlb-gap', { 'aria-hidden': 'true' }, h('span', '', {}, '•••')));
      rows.push(row({ name: me, totalMs: b.rank.totalMs, bestLapMs: b.rank.bestLapMs }, b.rank.rank, true, 'is-outside'));
    }
    if (!b.entries.length) {
      list.replaceChildren(h('li', 'mlb-empty', {},
        h('span', 'mlb-empty-big', {}, 'No times yet'),
        h('span', 'mlb-empty-sub', {}, `Finish an online race on ${track().name} to claim the top spot.`)));
    } else list.replaceChildren(head_(), ...rows);
    setRank(!myName() && !b.rank ? 'noname' : b.rank ?? 'none');
    status.textContent = b.entries.length ? `${track().name}: ${b.entries.length} ${b.entries.length === 1 ? 'time' : 'times'} shown` : '';
  }

  function load(force: boolean) {
    const id = sel;
    const hit = cache.get(id);
    if (!force && hit && Date.now() - hit.at < CACHE_MS) { render(hit); return; }
    ac?.abort();
    const c = new AbortController();
    ac = c;
    el.classList.add('is-loading');
    offline.hidden = true; list.hidden = false;
    skeleton();
    setRank('loading');
    status.textContent = 'Loading times…';
    loadBoard(id, myName(), c.signal).then((b) => {
      cache.set(id, b);
      if (id !== sel || ac !== c) return;
      el.classList.remove('is-loading');
      render(b);
    }, (err) => {
      if (ac !== c || id !== sel) return;
      console.warn('[ui] leaderboard unavailable', err);
      el.classList.remove('is-loading');
      list.hidden = true; list.replaceChildren();
      offline.hidden = false;
      setRank('offline');
      status.textContent = '';
      if (el.contains(document.activeElement) && document.activeElement !== back
        && !(document.activeElement as HTMLElement)?.classList.contains('mlb-tab')) retry.focus({ preventScroll: true });
    });
  }

  select(sel);
  return {
    el,
    onShow() {
      renderSide();
      tabs.find((x) => x.t.id === sel)?.tab.focus({ preventScroll: true });
    },
    open(trackId) {
      cache.clear();
      select(trackId);
      load(true);
    },
    step(dir) {
      const i = tabs.findIndex((x) => x.t.id === sel);
      const n = tabs[(i + dir + tabs.length) % tabs.length];
      const onTab = (document.activeElement as HTMLElement | null)?.classList.contains('mlb-tab') ?? false;
      select(n.t.id, onTab);
    },
  };
}
