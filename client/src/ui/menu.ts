// @ts-ignore -- CSS side-effect import is resolved by Vite (no ambient types needed)
import './menu.css';
// @ts-ignore -- CSS side-effect import is resolved by Vite (no ambient types needed)
import './online.css';
// @ts-ignore -- CSS side-effect import is resolved by Vite (no ambient types needed)
import './leaderboard.css';
import { startGame } from '../game/game';
import { connect, type RaceConnection, type RaceView, type ResultsMsg } from '../net/net';
import { createBackground } from './screens/background';
import { createTitle } from './screens/title';
import { createTracks } from './screens/tracks';
import { createSettings } from './screens/settings';
import { createOnlinePause, createPause } from './screens/pause';
import { createCountdown, createLoading } from './screens/overlays';
import { createOnline, type OnlineChoice } from './screens/online';
import { createLobby, type BoardRow } from './screens/lobby';
import { createOnlineResults } from './screens/online-results';
import { createLeaderboard } from './screens/leaderboard';
import { createToast, fetchLeaderboard, inviteLink, parseRoomHash, serverUrl } from './screens/online-util';
import { MOCK_RESULTS, MOCK_SELF, MOCK_VIEW } from './screens/online-mock';
import { MENU_TRACKS } from './screens/tracks-data';
import { createDaily } from './screens/daily';
import { createGarage, garageCarForOnline, recordOnlineFinish } from './screens/garage';
import { createTimeTrialMode } from '../game/modes/timeTrial';
import { createTutorialMode, tutorialDone, TUTORIAL_TRACK_ID } from '../game/modes/tutorial';
import { createDailyMode } from '../game/modes/daily';
import type { ModeController } from '../game/modes/types';
import type { Screen } from './screens/dom';
import { createLoadout, createTwistButton } from './screens/loadout';
import { savedTwist } from '../game/abilityFx';
import { audio } from '../audio';

/** Session contract implemented by game/game.ts startGame(). */
type GameSession = {
  pause(): void; resume(): void; restart(): void; isPaused(): boolean; dispose(): void;
  setQuality(q: 'low' | 'high'): void; setGhostEnabled(on: boolean): void;
};
export type ScreenId = 'title' | 'tracks' | 'settings' | 'loading' | 'countdown' | 'race' | 'pause'
  | 'online' | 'lobby' | 'onlineResults' | 'onlinePause' | 'leaderboard' | 'daily' | 'loadout' | 'garage';

declare global {
  interface Window {
    __ui?: {
      goto(screen: ScreenId | string): void; readonly screen: ScreenId; readonly hasSession: boolean;
      readonly room: string | null; readonly online: boolean;
    };
  }
}

const LAST_TRACK_KEY = 'racer.lastTrack';
const CONNECT_TIMEOUT_MS = 10_000;
/** Screens that draw the golden-hour backdrop (i.e. no game canvas visible). */
const BG_SCREENS: ReadonlySet<ScreenId> = new Set(['title', 'tracks', 'loading', 'online', 'lobby', 'daily', 'loadout', 'garage']);
/** Where Back from the leaderboard goes. */
type BoardReturn = 'title' | 'tracks' | 'onlineResults' | 'lobby';
/** Screens where the menu owns the keyboard (keys never reach the game). */
const MENU_KEY_SCREENS: ReadonlySet<ScreenId> = new Set(['title', 'tracks', 'settings', 'loading', 'pause', 'online', 'lobby', 'onlineResults', 'onlinePause', 'leaderboard', 'daily', 'loadout', 'garage']);

export function createMenu(root: HTMLElement): void {
  const layer = document.createElement('div');
  layer.className = 'menu';
  document.body.appendChild(layer);
  const bg = createBackground();
  layer.appendChild(bg);

  let screen: ScreenId = 'title';
  let session: GameSession | null = null;
  let host: HTMLElement | null = null;
  let settingsReturn: 'title' | 'pause' | 'onlinePause' = 'title';
  let raceStarted = false; // countdown reached GO at least once for this session
  let loadToken = 0;
  let boardReturn: BoardReturn = 'title';
  let raceReturn: 'tracks' | 'daily' = 'tracks'; // where leaving a single-player race goes

  // ---- online state ----
  let conn: RaceConnection | null = null;
  let view: RaceView | null = null;
  let onlineSession = false;     // `session` is an online race
  let onlineLoading = false;     // startGame() in flight for an online race
  let leaving = false;           // we initiated the leave (suppress the disconnect toast)
  let connUnsubs: Array<() => void> = [];
  let lastResults: ResultsMsg | null = null;
  let lastAction: OnlineChoice | null = null;
  let boardTrack = '';
  let boardAbort: AbortController | null = null;
  const roomBests = new Map<string, Map<string, BoardRow>>(); // trackId -> racer name -> best

  let lastTrack = MENU_TRACKS[0].id;
  try { lastTrack = localStorage.getItem(LAST_TRACK_KEY) ?? lastTrack; } catch { /* ignore */ }

  const toast = createToast();
  const title = createTitle({
    onPlay: () => (tutorialDone() ? goto('tracks') : startTutorial()), // first run: guided tutorial
    onDaily: () => goto('daily'),
    onTutorial: () => startTutorial(),
    onOnline: () => goto('online'),
    onLeaderboards: () => openLeaderboard(tracks.selected(), 'title'),
    onSettings: () => { settingsReturn = 'title'; goto('settings'); },
    onGarage: () => goto('garage'),
  });
  const tracks = createTracks({
    initial: lastTrack, onBack: () => goto('title'), onStart: (id) => openLoadout({ kind: 'race', trackId: id }),
    onLeaderboard: (id) => openLeaderboard(id, 'tracks'),
  });
  const settings = createSettings({
    onBack: () => goto(settingsReturn),
    onQuality: (q) => session?.setQuality(q),
    onGhost: (on) => session?.setGhostEnabled(on),
    onVolume: (v) => window.dispatchEvent(new CustomEvent('racer:volume', { detail: v })),
    onTutorial: () => { if (!session) startTutorial(); },
    canTutorial: () => !session,
  });
  const daily = createDaily({
    onBack: () => goto('title'),
    onStart: (c) => void startRace(c.trackId, { mode: createDailyMode(c), returnTo: 'daily', label: 'Daily challenge' }),
  });
  const pause = createPause({
    onResume: () => resume(),
    onRestart: () => restart(),
    onSettings: () => { settingsReturn = 'pause'; goto('settings'); },
    onExit: () => exitToTracks(),
  });
  const onlinePause = createOnlinePause({
    onClose: () => closeOnlinePause(),
    onSettings: () => { settingsReturn = 'onlinePause'; show('settings'); },
    onLeave: () => void leaveRoom(),
  });
  const loading = createLoading({ onBack: () => (onlineLoading || conn ? show('lobby') : goto(raceReturn)) });
  const countdown = createCountdown();
  layer.appendChild(countdown.el);

  const online = createOnline({
    onBack: () => goto('title'),
    onGo: (c) => void joinOnline(c),
  });
  const lobby = createLobby({
    onLeave: () => void leaveRoom(),
    onReady: (r) => conn?.setReady(r),
    onStart: () => conn?.hostStart(),
    onTrack: (id, laps) => conn?.hostSetTrack(id, laps),
    inviteLink: () => inviteLink(view?.code ?? MOCK_VIEW.code),
    toast: (m) => toast.show(m),
  });
  const results = createOnlineResults({
    onAgain: () => conn?.again(),
    onLeave: () => void leaveRoom(),
    onLeaderboard: (id) => openLeaderboard(id, 'onlineResults'),
  });
  const leaderboard = createLeaderboard({ onBack: () => closeLeaderboard() });
  const garage = createGarage({ onBack: () => goto('title') });

  // ---- twist loadout: picked before a single-player race and from the online lobby ----
  type LoadoutFor = { kind: 'race'; trackId: string } | { kind: 'lobby' };
  let loadoutFor: LoadoutFor = { kind: 'lobby' };
  const loadout = createLoadout({
    onBack: () => (loadoutFor.kind === 'race' ? show('tracks') : goto('lobby')),
    onConfirm: (t) => {
      twistBtn.set(t);
      if (loadoutFor.kind === 'race') void startRace(loadoutFor.trackId);
      else { conn?.setTwist(t); goto('lobby'); }
    },
  });
  const twistBtn = createTwistButton(() => openLoadout({ kind: 'lobby' }));
  lobby.el.querySelector('.mlobby-ready')?.before(twistBtn.el);
  function openLoadout(f: LoadoutFor): void {
    loadoutFor = f;
    if (f.kind === 'race') loadout.open({ confirm: 'Start race', sub: MENU_TRACKS.find((t) => t.id === f.trackId)?.name ?? f.trackId });
    else loadout.open({ confirm: 'Lock in', sub: 'Everyone in the room sees your pick' });
    show('loadout');
  }

  const screens: Partial<Record<ScreenId, Screen>> = {
    title, tracks, settings, pause, loading, online, lobby, onlineResults: results, onlinePause, leaderboard, daily, loadout, garage,
  };
  for (const s of Object.values(screens)) { s.el.inert = true; layer.appendChild(s.el); }
  layer.appendChild(toast.el);

  function show(next: ScreenId): void {
    screen = next;
    layer.dataset.screen = next;
    const overGame = next === 'pause' || next === 'onlinePause' || (next === 'settings' && settingsReturn !== 'title')
      || ((next === 'onlineResults' || next === 'leaderboard') && !!session);
    layer.classList.toggle('menu-bg-on', BG_SCREENS.has(next) || (next === 'settings' && settingsReturn === 'title')
      || ((next === 'onlineResults' || next === 'leaderboard') && !session));
    layer.classList.toggle('menu-scrim', overGame);
    if (!overGame && BG_SCREENS.has(next)) audio.startMusic('menu');
    for (const [id, s] of Object.entries(screens) as Array<[ScreenId, Screen]>) {
      const on = id === next;
      s.el.classList.toggle('is-active', on);
      s.el.inert = !on;
    }
    const s = screens[next];
    if (s) s.onShow?.();
    else (document.activeElement as HTMLElement | null)?.blur?.(); // race/countdown: keep Space off menu buttons
  }

  /** Public navigation, also exposed as window.__ui.goto for tests. */
  function goto(next: ScreenId | string): void {
    switch (next) {
      case 'tutorial': // debug / tests: window.__ui.goto('tutorial')
        if (conn) return;
        if (session) disposeSession();
        startTutorial(); return;
      case 'title': case 'tracks': case 'loading': case 'daily': case 'garage':
        if (conn && next !== 'loading') void leaveRoom(next);
        else if (session && next !== 'loading') { exitToTracks(); if (next === 'tracks') return; }
        show(next); return;
      case 'settings':
        if (session && screen !== 'settings') {
          if (onlineSession) { settingsReturn = 'onlinePause'; }
          else { openPause(); settingsReturn = 'pause'; }
        } else if (!session) settingsReturn = 'title';
        show('settings'); return;
      case 'pause':
        if (!session) return;
        if (onlineSession) { openOnlinePause(); return; }
        if (screen === 'settings') show('pause'); // back from in-race settings (already paused)
        else openPause();
        return;
      case 'onlinePause':
        if (session && onlineSession) show('onlinePause');
        return;
      case 'race': case 'countdown':
        if (onlineSession) { closeOnlinePause(); return; }
        if (!session) void startRace(tracks.selected());
        else if (next === 'countdown') { session.pause(); runCountdown(); }
        else resume();
        return;
      case 'online':
        if (conn) { show('lobby'); return; }
        if (session) exitToTracks();
        show('online'); return;
      case 'loadout':
        if (session) return;
        openLoadout(conn ? { kind: 'lobby' } : { kind: 'race', trackId: tracks.selected() }); return;
      case 'lobby':
        if (!conn) { lobby.render(MOCK_VIEW, MOCK_SELF, Date.now()); lobby.setBoard(mockBoard()); }
        else if (view) lobby.render(view, conn.sessionId, conn.serverNow());
        show('lobby'); return;
      case 'onlineResults':
        if (!conn || !lastResults) { results.render(MOCK_RESULTS, MOCK_SELF); results.setHost(true); }
        show('onlineResults'); return;
      case 'leaderboard':
        if (session && !onlineSession) disposeSession();
        openLeaderboard(view?.trackId ?? tracks.selected(), conn ? (lastResults ? 'onlineResults' : 'lobby') : 'title');
        return;
      default: console.warn('[ui] unknown screen', next);
    }
  }

  // =====================================================================
  // Leaderboards (all-time online times; reachable from title, track cards and online results)
  // =====================================================================
  function openLeaderboard(trackId: string, from: BoardReturn): void {
    boardReturn = from;
    leaderboard.open(trackId);
    show('leaderboard');
  }
  function closeLeaderboard(): void {
    let to = boardReturn;
    if (to === 'onlineResults' && !(conn && lastResults)) to = conn ? 'lobby' : 'title';
    if (to === 'lobby' && !conn) to = 'title';
    if (to === 'lobby' && view) lobby.render(view, conn!.sessionId, conn!.serverNow());
    show(to);
  }

  // =====================================================================
  // Single-player race
  // =====================================================================
  function startTutorial(): void {
    void startRace(TUTORIAL_TRACK_ID, { mode: createTutorialMode(), returnTo: 'tracks', label: 'Tutorial', remember: false });
  }

  async function startRace(trackId: string, o: { mode?: ModeController; returnTo?: 'tracks' | 'daily'; label?: string; remember?: boolean } = {}): Promise<void> {
    if (session || screen === 'loading') return;
    if (o.remember !== false && !o.returnTo) { try { localStorage.setItem(LAST_TRACK_KEY, trackId); } catch { /* ignore */ } }
    raceReturn = o.returnTo ?? 'tracks';
    const mode = o.mode ?? createTimeTrialMode();
    const name = o.label ?? MENU_TRACKS.find((t) => t.id === trackId)?.name ?? trackId;
    loading.set(name);
    show('loading');
    const token = ++loadToken;
    const h = document.createElement('div');
    h.className = 'game-host';
    root.appendChild(h);
    host = h;
    let s: GameSession;
    try {
      s = await startGame(h, {
        trackId,
        mode,
        onPauseRequest: () => { if (session === s) openPause(); },
        onExit: () => { if (session === s) exitToTracks(); },
      });
    } catch (err) {
      console.error('[ui] startGame failed', err);
      h.remove(); if (host === h) host = null;
      if (token === loadToken) loading.fail(err instanceof Error ? err.message : String(err));
      return;
    }
    if (token !== loadToken) { s.dispose(); h.remove(); return; } // user left while loading
    s.pause();
    session = s;
    onlineSession = false;
    raceStarted = false;
    runCountdown();
  }

  function runCountdown(): void {
    show('countdown');
    const s = session;
    countdown.run(
      () => { if (session !== s || !s) return; raceStarted = true; s.resume(); show('race'); },
      () => undefined,
    );
  }

  function openPause(): void {
    if (!session) return;
    if (onlineSession) { openOnlinePause(); return; }
    if (screen === 'pause' || screen === 'settings') return;
    countdown.cancel();
    session.pause();
    show('pause');
  }

  function resume(): void {
    if (!session) return;
    if (onlineSession) { closeOnlinePause(); return; }
    if (!raceStarted) { runCountdown(); return; } // paused mid-countdown: count in again
    session.resume();
    show('race');
  }

  function restart(): void {
    if (!session || onlineSession) return;
    session.restart();
    session.pause();
    raceStarted = false;
    runCountdown();
  }

  /** Tear down the game session (no navigation). */
  function disposeSession(): void {
    countdown.cancel();
    loadToken++;
    const s = session;
    session = null;
    onlineSession = false;
    onlineLoading = false;
    raceStarted = false;
    try { s?.dispose(); } catch (err) { console.error('[ui] dispose failed', err); }
    host?.remove();
    host = null;
  }

  function exitToTracks(): void {
    if (onlineSession || conn) { void leaveRoom(); return; }
    disposeSession();
    show(raceReturn);
  }

  // =====================================================================
  // Online
  // =====================================================================
  const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> => new Promise<T>((res, rej) => {
    const t = setTimeout(() => rej(new Error('timeout')), ms);
    p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); });
  });

  async function joinOnline(c: OnlineChoice): Promise<void> {
    if (conn || online.isBusy()) return;
    lastAction = c;
    online.busy(c.kind === 'join' ? `Joining ${c.code}…` : c.kind === 'create' ? 'Creating a room…' : 'Finding a race…');
    let rc: RaceConnection;
    try {
      const net = connect(serverUrl());
      const tw = savedTwist();
      const p = c.kind === 'create' ? net.createRoom(c.name, tw) : c.kind === 'join' ? net.joinByCode(c.code, c.name, tw) : net.quickMatch(c.name, tw);
      rc = await withTimeout(p, CONNECT_TIMEOUT_MS);
    } catch (err) {
      console.warn('[ui] online connect failed', err);
      const msg = err instanceof Error ? err.message : String(err);
      const roomGone = c.kind === 'join' && /not found|locked|full|invalid|no rooms/i.test(msg) && !/fetch|network|timeout|refused/i.test(msg);
      if (roomGone) {
        online.fail(`Can't join ${c.code}`, 'That room is full, already gone, or the code is wrong. Check it with your friend.', () => retryOnline());
      } else {
        online.fail("Can't reach the race server", 'Check your connection, or the server may be napping. Try again in a moment.', () => retryOnline());
      }
      return;
    }
    if (screen !== 'online') { // user navigated away while connecting
      void rc.leave().catch(() => undefined);
      online.busy(null);
      return;
    }
    online.busy(null);
    attach(rc, c.color);
  }
  function retryOnline(): void { if (lastAction) void joinOnline(lastAction); }

  function attach(rc: RaceConnection, color: string): void {
    conn = rc;
    leaving = false;
    lastResults = null;
    view = null;
    boardTrack = '';
    try { history.replaceState(null, '', `#room-${rc.code}`); } catch { /* ignore */ }
    let colorSent = false;
    connUnsubs = [
      rc.onState((v) => {
        if (!colorSent && v.players[rc.sessionId]) {
          colorSent = true;
          if (v.players[rc.sessionId].color !== color) rc.setColor(color);
          // garage car (cosmetic): optional field on setReady, re-sending the current ready flag so nothing else changes
          const car = garageCarForOnline();
          if (v.players[rc.sessionId].car !== car) rc.room.send('setReady', { ready: v.players[rc.sessionId].ready, car });
        }
        onRoomState(v);
      }),
      rc.onResults((m) => onResults(m)),
      rc.onRejected((m) => {
        if (m.kind !== 'command') return;
        if (m.reason === 'color-taken') toast.show('That colour is taken, you got another one');
        else if (m.reason === 'force-start-too-early') toast.show('Give everyone a little longer to get ready');
        else if (m.reason === 'not-enough-players') toast.show('You need a rival to race');
      }),
      rc.onLeave(() => { if (!leaving) dropped('Lost connection to the room'); }),
      rc.onError((code, message) => { console.warn('[ui] room error', code, message); if (!leaving) dropped('Lost connection to the room'); }),
    ];
    show('lobby');
  }

  function detach(): void {
    for (const u of connUnsubs) { try { u(); } catch { /* ignore */ } }
    connUnsubs = [];
    boardAbort?.abort(); boardAbort = null;
    conn = null; view = null; lastResults = null;
    if (parseRoomHash(location.hash)) { try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignore */ } }
  }

  function dropped(msg: string): void {
    const c = conn;
    detach();
    disposeSession();
    void c?.leave().catch(() => undefined);
    toast.show(msg, 'warn');
    online.busy(null);
    show('online');
  }

  async function leaveRoom(to: ScreenId = 'online'): Promise<void> {
    const c = conn;
    leaving = true;
    detach();
    disposeSession();
    show(to);
    try { await c?.leave(); } catch { /* already gone */ }
  }

  function onRoomState(v: RaceView): void {
    const c = conn; if (!c) return;
    const prevPhase = view?.phase;
    view = v;
    const self = v.players[c.sessionId];
    const racing = v.phase === 'countdown' || v.phase === 'racing';
    if (racing && self && !self.spectator && !session && !onlineLoading) void startOnlineRace(v.trackId);
    const backToLobby = v.phase === 'lobby' && !!prevPhase && prevPhase !== 'lobby';
    if (backToLobby) { lastResults = null; disposeSession(); }
    if (v.phase === 'results') results.setHost(v.hostId === c.sessionId);
    if (screen === 'lobby' || !session) lobby.render(v, c.sessionId, c.serverNow());
    if (self) { twistBtn.set(self.twist); twistBtn.el.hidden = v.phase !== 'lobby' && v.phase !== 'results'; }
    if (backToLobby) { if (screen === 'leaderboard') boardReturn = 'lobby'; else show('lobby'); }
    if (v.trackId !== boardTrack) refreshBoard();
  }

  function onResults(m: ResultsMsg): void {
    const c = conn; if (!c) return;
    lastResults = m;
    if (m.results.some((r) => r.id === c.sessionId && r.place > 0)) recordOnlineFinish(); // garage unlock progress
    const bests = roomBests.get(m.trackId) ?? new Map<string, BoardRow>();
    for (const r of m.results) {
      if (r.bestLapMs <= 0) continue;
      const prev = bests.get(r.name);
      if (!prev || r.bestLapMs < prev.lapMs) {
        bests.set(r.name, { name: r.name, color: r.color, lapMs: r.bestLapMs, totalMs: r.place > 0 ? r.finishedMs : null, room: true });
      }
    }
    roomBests.set(m.trackId, bests);
    results.render(m, c.sessionId);
    results.setHost(view?.hostId === c.sessionId);
    countdown.cancel();
    show('onlineResults');
    refreshBoard();
  }

  async function startOnlineRace(trackId: string): Promise<void> {
    const c = conn; if (!c || session || onlineLoading) return;
    onlineLoading = true;
    const name = MENU_TRACKS.find((t) => t.id === trackId)?.name ?? trackId;
    loading.set(name);
    if (screen !== 'settings') show('loading');
    const token = ++loadToken;
    const h = document.createElement('div');
    h.className = 'game-host';
    root.appendChild(h);
    host = h;
    let s: GameSession;
    try {
      // `online` is the multiplayer extension of GameOptions (game.ts owns the type).
      const opts = {
        trackId,
        onPauseRequest: () => { if (session === s) openOnlinePause(); },
        onExit: () => { if (session === s) void leaveRoom(); },
        online: { conn: c, selfId: c.sessionId },
      };
      s = await startGame(h, opts as Parameters<typeof startGame>[1]);
    } catch (err) {
      console.error('[ui] online startGame failed', err);
      h.remove(); if (host === h) host = null;
      onlineLoading = false;
      if (token === loadToken) loading.fail(err instanceof Error ? err.message : String(err));
      return;
    }
    onlineLoading = false;
    if (token !== loadToken || conn !== c || !view || (view.phase !== 'countdown' && view.phase !== 'racing')) {
      s.dispose(); h.remove(); if (host === h) host = null; return;
    }
    s.pause();
    session = s;
    onlineSession = true;
    raceStarted = false;
    if (screen === 'loading') show('countdown');
    countdown.sync(() => (conn === c ? c.raceTimeMs() : 0), () => {
      if (session !== s) return;
      raceStarted = true;
      s.resume();
      if (screen === 'countdown') show('race');
    });
  }

  function openOnlinePause(): void {
    if (!session || !onlineSession) return;
    if (screen === 'race' || screen === 'countdown') show('onlinePause');
  }
  function closeOnlinePause(): void {
    if (!session || !onlineSession) return;
    show(raceStarted ? 'race' : 'countdown');
  }

  function roomRows(trackId: string): BoardRow[] {
    const rows = new Map(roomBests.get(trackId) ?? []);
    if (view && view.trackId === trackId) {
      for (const p of Object.values(view.players)) {
        if (p.bestLapMs > 0 && (!rows.has(p.name) || p.bestLapMs < rows.get(p.name)!.lapMs)) {
          rows.set(p.name, { name: p.name, color: p.color, lapMs: p.bestLapMs, totalMs: p.finishedMs > 0 ? p.finishedMs : null, room: true });
        }
      }
    }
    return [...rows.values()];
  }
  function mergeBoard(global: BoardRow[], room: BoardRow[]): BoardRow[] {
    const best = new Map<string, BoardRow>();
    for (const r of [...room, ...global]) { // room first: wins ties (it has a colour)
      const prev = best.get(r.name);
      if (!prev || r.lapMs < prev.lapMs) best.set(r.name, r);
    }
    return [...best.values()].sort((a, b) => a.lapMs - b.lapMs).slice(0, 6);
  }
  function refreshBoard(): void {
    const v = view; if (!v) return;
    const trackId = v.trackId;
    const changed = trackId !== boardTrack;
    boardTrack = trackId;
    boardAbort?.abort();
    const ac = new AbortController();
    boardAbort = ac;
    if (changed) lobby.setBoard(null);
    fetchLeaderboard(trackId, ac.signal).then((entries) => {
      if (ac.signal.aborted) return;
      const global: BoardRow[] = entries.filter((e) => e.bestLapMs > 0)
        .map((e) => ({ name: e.name, color: null, lapMs: e.bestLapMs, totalMs: e.totalMs > 0 ? e.totalMs : null, room: false }));
      lobby.setBoard(mergeBoard(global, roomRows(trackId)));
    }, (err) => {
      if (ac.signal.aborted) return;
      console.warn('[ui] leaderboard fetch failed', err);
      const room = mergeBoard([], roomRows(trackId));
      lobby.setBoard(room, room.length ? 'All-time times are offline' : 'All-time times are offline right now');
    });
  }

  function mockBoard(): BoardRow[] {
    return [
      { name: 'Maya', color: '#e6194b', lapMs: 41_832, totalMs: 128_440, room: true },
      { name: 'Drift King', color: null, lapMs: 42_105, totalMs: 129_871, room: false },
      { name: 'Tomás', color: '#4363d8', lapMs: 43_270, totalMs: 133_002, room: true },
      { name: 'Ana', color: null, lapMs: 44_918, totalMs: null, room: false },
    ];
  }

  // Force-start countdown in the lobby.
  setInterval(() => { if (screen === 'lobby' && conn) lobby.tick(conn.serverNow()); }, 500);

  // =====================================================================
  // Keyboard: Esc semantics per screen, arrow-key focus movement in menus.
  // =====================================================================
  const focusables = (scope: HTMLElement): HTMLElement[] =>
    Array.from(scope.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)'))
      .filter((e) => !e.hidden && e.offsetParent !== null);

  window.addEventListener('keydown', (e) => {
    if (screen === 'race' || screen === 'countdown') {
      if (e.code === 'Escape' && !e.repeat) openPause();
      return; // everything else belongs to the game
    }
    if (!MENU_KEY_SCREENS.has(screen)) return;
    // Menu owns the keyboard: stop the game's window listeners (they preventDefault Space/arrows, queue R, etc.).
    e.stopImmediatePropagation();
    if (e.code === 'Escape') {
      e.preventDefault();
      if (e.repeat) return;
      if (screen === 'pause') resume();
      else if (screen === 'onlinePause') closeOnlinePause();
      else if (screen === 'settings') goto(settingsReturn);
      else if (screen === 'tracks' || screen === 'daily' || screen === 'garage') goto('title');
      else if (screen === 'online' && !online.isBusy()) goto('title');
      else if (screen === 'leaderboard') closeLeaderboard();
      else if (screen === 'loadout') loadout.back();
      return;
    }
    const dir = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!dir) return;
    const active = document.activeElement as HTMLElement | null;
    if (active instanceof HTMLInputElement && active.type === 'range' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
    if (active instanceof HTMLInputElement && active.type === 'text' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return; // caret
    const scope = screens[screen]?.el;
    if (!scope) return;
    e.preventDefault();
    // Leaderboard: Left/Right switch track tabs from anywhere on the screen; Up/Down walk the buttons.
    if (screen === 'leaderboard' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { leaderboard.step(dir); return; }
    // Track cards behave as a radio row: Left/Right walk the cards, Up/Down jump between header, cards and Start.
    let list = focusables(scope);
    if (screen === 'tracks' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      const cardSel = scope.querySelector<HTMLElement>('.mcard.is-selected');
      const lbSel = cardSel?.parentElement?.querySelector<HTMLElement>('.mcard-lb') ?? null;
      list = list.filter((x) => (!x.classList.contains('mcard') || x === cardSel) && (!x.classList.contains('mcard-lb') || x === lbSel));
      if (active?.classList.contains('mcard')) {
        const i = list.indexOf(cardSel!);
        list[(i + dir + list.length) % list.length]?.focus();
        return;
      }
    }
    if (screen === 'tracks' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      list = list.filter((x) => !x.classList.contains('mcard-lb')); // Left/Right walk the cards, not their trophies
      if (active?.classList.contains('mcard-lb')) { (active.parentElement?.querySelector<HTMLElement>('.mcard') ?? list[0])?.focus(); return; }
    }
    if (screen === 'online' && active?.classList.contains('mswatch') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      const sw = Array.from(scope.querySelectorAll<HTMLButtonElement>('.mswatch'));
      const n = sw[(sw.indexOf(active as HTMLButtonElement) + dir + sw.length) % sw.length];
      n.focus(); n.click();
      return;
    }
    const i = active ? list.indexOf(active) : -1;
    const next = i < 0 ? list[0] : list[(i + dir + list.length) % list.length];
    next?.focus();
  }, true);

  // Single-player only: a shared online race cannot be paused.
  const autoPause = () => { if (!onlineSession && (screen === 'race' || screen === 'countdown')) openPause(); };
  window.addEventListener('blur', autoPause);
  document.addEventListener('visibilitychange', () => { if (document.hidden) autoPause(); });

  window.__ui = {
    goto,
    get screen() { return screen; },
    get hasSession() { return session !== null; },
    get room() { return conn?.code ?? null; },
    get online() { return conn !== null; },
  };

  // Invite links (#room-FOX-482) open the online entry with the code filled in.
  const fromHash = () => {
    const code = parseRoomHash(location.hash);
    if (!code || conn) return false;
    online.setCode(code);
    if (session) disposeSession();
    show('online');
    return true;
  };
  window.addEventListener('hashchange', () => { fromHash(); });
  if (!fromHash()) show('title');
}
