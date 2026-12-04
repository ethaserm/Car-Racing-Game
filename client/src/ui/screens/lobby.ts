import { MAX_PLAYERS, MIN_PLAYERS, type PlayerView, type RaceView } from '../../net/protocol';
import { btn, h, svg, type Screen } from './dom';
import { formatMs } from './prefs';
import { MENU_TRACKS } from './tracks-data';
import { minimap } from './tracks';
import { CROWN_SVG, dot, ordinal, twistLabel } from './online-util';

export const LOBBY_MAX_LAPS = 5;
export type BoardRow = { name: string; color: string | null; lapMs: number; totalMs: number | null; room: boolean };

const BOLT = `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M9.5 1 3 9h4l-1 6 6.5-8h-4z" fill="currentColor"/></svg>`;

/** Room lobby board: title row, players panel, room best times, host track picker + laps stepper. */
export function createLobby(a: {
  onLeave(): void; onReady(ready: boolean): void; onStart(): void; onTrack(trackId: string, laps: number): void;
  inviteLink(): string; toast(msg: string): void;
}): Screen & {
  render(v: RaceView, selfId: string, serverNow: number): void;
  tick(serverNow: number): void;
  setBoard(rows: BoardRow[] | null, note?: string): void;
} {
  const el = h('section', 'mscreen mlobby', { 'aria-label': 'Room lobby' });

  // ---- title row ----
  const leave = btn('Leave room', 'mbtn-sm mbtn-back', () => a.onLeave(), 0);
  leave.prepend(h('span', 'mbtn-ico', { 'aria-hidden': 'true' }, '‹'));
  const roomCode = h('b', 'mlobby-code', {}, '');
  const room = h('div', 'mlobby-room', {}, 'Room ', roomCode);
  const trackName = h('h2', 'mlobby-track', { 'aria-live': 'polite' }, '');
  const meta = h('div', 'mlobby-meta');
  const copy = btn('Copy invite link', 'mlobby-copy', () => void doCopy(), 1);
  const start = btn('Start race', 'mbtn-primary mlobby-start', () => a.onStart(), 2);
  const startHint = h('p', 'mlobby-hint', { 'aria-live': 'polite' });
  const linkIn = h('input', 'mfield mlobby-link', { type: 'text', readonly: '', 'aria-label': 'Invite link' });
  linkIn.addEventListener('focus', () => linkIn.select());
  const linkRow = h('div', 'mlobby-linkrow', {}, linkIn);
  linkRow.hidden = true;
  const actions = h('div', 'mlobby-actions', {}, h('div', 'mlobby-btns', {}, copy, start), startHint, linkRow);
  const head = h('header', 'mlobby-head', {},
    h('div', 'mlobby-titles', {}, h('div', 'mlobby-top', {}, leave, room), trackName, meta), actions);

  async function doCopy() {
    const link = a.inviteLink();
    linkIn.value = link;
    linkRow.hidden = false;
    try {
      await navigator.clipboard.writeText(link);
      a.toast('Copied! Send it to a friend');
    } catch {
      linkIn.focus(); linkIn.select();
      a.toast('Copy the link from the box');
    }
  }

  // ---- host controls: compact track row + laps stepper ----
  const picker = h('div', 'mlobby-picker', { role: 'radiogroup', 'aria-label': 'Track' });
  const pickCards = MENU_TRACKS.map((t) => {
    const b = h('button', 'mpick', { type: 'button', role: 'radio', 'data-id': t.id, 'aria-label': `${t.name}, ${t.difficulty}` });
    b.append(minimap(t), h('span', 'mpick-name', {}, t.name));
    b.addEventListener('click', () => { if (view) a.onTrack(t.id, view.laps); });
    picker.append(b);
    return b;
  });
  const lapsVal = h('output', 'mstep-val', { 'aria-live': 'polite' }, '3');
  const lapsMinus = btn('−', 'mstep-btn', () => setLaps(-1));
  const lapsPlus = btn('+', 'mstep-btn', () => setLaps(1));
  lapsMinus.setAttribute('aria-label', 'Fewer laps'); lapsPlus.setAttribute('aria-label', 'More laps');
  const stepper = h('div', 'mstep', { role: 'group', 'aria-label': 'Laps' }, lapsMinus, h('div', 'mstep-mid', {}, lapsVal, h('span', 'mstep-unit', {}, 'laps')), lapsPlus);
  const hostRow = h('div', 'mlobby-hostrow', {}, picker, stepper);
  function setLaps(d: number) {
    if (!view) return;
    const n = Math.max(1, Math.min(LOBBY_MAX_LAPS, view.laps + d));
    if (n !== view.laps) a.onTrack(view.trackId, n);
  }

  // ---- players panel ----
  const playersTitle = h('h3', 'mlpanel-title');
  const list = h('ul', 'mplayers');
  const ready = btn("I'm ready", 'mbtn-go mlobby-ready', () => { if (self) a.onReady(!self.ready); }, 3);
  const banner = h('p', 'mlobby-banner');
  const playersPanel = h('section', 'mlpanel', { 'aria-label': 'Players' }, playersTitle, list, banner, ready);

  // ---- best times panel ----
  const board = h('ol', 'mboard');
  const boardNote = h('p', 'mboard-note');
  const bestPanel = h('section', 'mlpanel', { 'aria-label': 'Room best times' },
    h('h3', 'mlpanel-title', {}, 'Room best times'), board, boardNote);

  el.append(h('div', 'mlobby-wrap', {}, head, hostRow, h('div', 'mlobby-grid', {}, playersPanel, bestPanel)));

  let view: RaceView | null = null;
  let selfId = '';
  let self: PlayerView | null = null;
  let rowsSig = '';
  let now = Date.now();

  function playerRows(v: RaceView): PlayerView[] {
    return Object.values(v.players).sort((p, q) =>
      Number(p.spectator) - Number(q.spectator) || (p.id === v.hostId ? -1 : q.id === v.hostId ? 1 : 0) || p.grid - q.grid);
  }

  function renderRows(v: RaceView) {
    const ps = playerRows(v);
    const sig = JSON.stringify([v.phase, v.hostId, selfId, ps.map((p) => [p.id, p.name, p.color, p.ready, p.connected, p.spectator, p.twist])]);
    if (sig === rowsSig) return;
    rowsSig = sig;
    list.replaceChildren(...ps.map((p) => {
      const isHost = p.id === v.hostId, you = p.id === selfId;
      const name = h('span', 'mplayer-name', {}, p.name);
      const tags = h('span', 'mplayer-tags');
      if (isHost) tags.append(svg(CROWN_SVG, 'mplayer-crown'));
      if (you) tags.append(h('span', 'mchip mchip-you', {}, 'You'));
      const twist = h('span', 'mplayer-twist');
      twist.innerHTML = `${BOLT}<span></span>`;
      twist.lastElementChild!.textContent = twistLabel(p.twist);
      let pill: HTMLElement;
      if (!p.connected) pill = h('span', 'mpill mpill-off', {}, 'Away');
      else if (p.spectator) pill = h('span', 'mpill mpill-off', {}, 'Watching');
      else if (v.phase !== 'lobby') pill = h('span', 'mpill mpill-ready', {}, 'Racing');
      else pill = h('span', `mpill ${p.ready ? 'mpill-ready' : 'mpill-pick'}`, {}, p.ready ? 'Ready' : 'Picking');
      const li = h('li', `mplayer${you ? ' is-you' : ''}${p.spectator || !p.connected ? ' is-dim' : ''}`, {},
        dot(p.color, 'mdot-lg'), h('span', 'mplayer-main', {}, h('span', 'mplayer-line', {}, name, tags), twist), pill);
      li.setAttribute('aria-label', `${p.name}${you ? ' (you)' : ''}${isHost ? ', host' : ''}, ${pill.textContent}`);
      return li;
    }));
    const n = ps.length;
    if (n < MAX_PLAYERS && v.phase === 'lobby') {
      list.append(h('li', 'mplayer mplayer-empty', {}, h('span', 'mdot mdot-lg mdot-empty'),
        h('span', 'mplayer-main', {}, h('span', 'mplayer-name', {}, n < MIN_PLAYERS ? 'Waiting for a rival…' : 'Room for more'),
          h('span', 'mplayer-twist', {}, 'Share the invite link'))));
    }
  }

  function renderStatus() {
    const v = view; if (!v) return;
    const isHost = v.hostId === selfId;
    const active = Object.values(v.players).filter((p) => p.connected && !p.spectator);
    const nReady = active.filter((p) => p.ready).length;
    const allReady = active.length >= MIN_PLAYERS && nReady === active.length;
    const forceIn = v.forceStartAt > 0 ? v.forceStartAt - now : Infinity;
    const canForce = active.length >= MIN_PLAYERS && nReady > 0 && forceIn <= 0;
    start.hidden = !isHost;
    start.disabled = v.phase !== 'lobby' || !(allReady || canForce);
    let hint = '';
    if (v.phase === 'countdown' || v.phase === 'racing') hint = 'Race in progress';
    else if (v.phase === 'results') hint = isHost ? 'Results are in' : 'Waiting for the host';
    else if (active.length < MIN_PLAYERS) hint = `Need ${MIN_PLAYERS} racers to start`;
    else if (allReady) hint = 'Everyone is ready!';
    else if (nReady === 0) hint = isHost ? 'Waiting for racers to ready up' : 'Race starts when everyone is ready';
    else if (isHost && Number.isFinite(forceIn) && forceIn > 0) hint = `${nReady} of ${active.length} ready · start anyway in ${Math.ceil(forceIn / 1000)}s`;
    else if (isHost && canForce) hint = `${nReady} of ${active.length} ready · you can start now`;
    else hint = `${nReady} of ${active.length} ready`;
    if (startHint.textContent !== hint) startHint.textContent = hint;
  }

  function render(v: RaceView, sid: string, serverNow: number) {
    view = v; selfId = sid; now = serverNow;
    self = v.players[sid] ?? null;
    const isHost = v.hostId === sid;
    const t = MENU_TRACKS.find((x) => x.id === v.trackId);
    roomCode.textContent = v.code;
    const tn = t?.name ?? v.trackId;
    if (trackName.textContent !== tn) {
      trackName.textContent = tn;
      trackName.classList.remove('is-pop'); void trackName.offsetWidth; trackName.classList.add('is-pop');
    }
    meta.replaceChildren(
      ...(t ? [h('span', `mchip mchip-${t.difficulty.toLowerCase()}`, {}, t.difficulty)] : []),
      h('span', 'mchip mchip-glass', {}, `${v.laps} ${v.laps === 1 ? 'lap' : 'laps'}`),
      ...(t?.lengthM ? [h('span', 'mchip mchip-glass', {}, `${(t.lengthM / 1000).toFixed(1)} km`)] : []),
      ...(isHost ? [] : [h('span', 'mchip mchip-glass', {}, 'Host picks the track')]));

    hostRow.hidden = !isHost;
    const editable = isHost && (v.phase === 'lobby' || v.phase === 'results');
    for (const b of pickCards) {
      const on = b.dataset.id === v.trackId;
      b.classList.toggle('is-selected', on);
      b.setAttribute('aria-checked', String(on));
      b.disabled = !editable;
    }
    lapsVal.textContent = String(v.laps);
    lapsMinus.disabled = !editable || v.laps <= 1;
    lapsPlus.disabled = !editable || v.laps >= LOBBY_MAX_LAPS;

    const all = Object.values(v.players);
    playersTitle.textContent = `Players · ${all.length} of ${MAX_PLAYERS}`;
    renderRows(v);

    const inLobby = v.phase === 'lobby';
    ready.hidden = !inLobby || !self || self.spectator;
    if (self) {
      ready.querySelector('.mbtn-label')!.textContent = self.ready ? "You're ready · tap to undo" : "I'm ready";
      ready.classList.toggle('mbtn-go', !self.ready);
      ready.setAttribute('aria-pressed', String(self.ready));
    }
    banner.hidden = inLobby;
    banner.textContent = v.phase === 'results' ? 'Results are in. Waiting for the host to start the next race.'
      : "Race in progress. You'll join the next one.";
    renderStatus();
  }

  return {
    el,
    onShow() { linkRow.hidden = true; ((!ready.hidden && ready) || (!start.hidden && !start.disabled && start) || copy).focus({ preventScroll: true }); },
    render,
    tick(serverNow) { now = serverNow; renderStatus(); },
    setBoard(rows, note) {
      if (!rows) { board.replaceChildren(); boardNote.textContent = note ?? 'Loading times…'; return; }
      board.replaceChildren(...rows.map((r, i) => h('li', `mboard-row${i === 0 ? ' is-first' : ''}`, {},
        h('span', 'mboard-rank', {}, ordinal(i + 1)),
        r.color ? dot(r.color) : h('span', 'mdot mdot-empty'),
        h('span', 'mboard-who', {}, h('span', 'mboard-name', {}, r.name),
          h('span', 'mboard-sub', {}, `${r.room ? 'This room' : 'All-time'}${r.totalMs ? ` · race ${formatMs(r.totalMs)}` : ''}`)),
        h('span', 'mboard-time', {}, formatMs(r.lapMs)))));
      boardNote.textContent = note ?? (rows.length ? 'Best lap on this track' : 'No times yet. Be the first!');
    },
  };
}
