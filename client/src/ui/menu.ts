// @ts-ignore -- CSS side-effect import is resolved by Vite (no ambient types needed)
import './menu.css';
import { startGame } from '../game/game';
import { createBackground } from './screens/background';
import { createTitle } from './screens/title';
import { createTracks } from './screens/tracks';
import { createSettings } from './screens/settings';
import { createPause } from './screens/pause';
import { createCountdown, createLoading } from './screens/overlays';
import { MENU_TRACKS } from './screens/tracks-data';
import type { Screen } from './screens/dom';

/** Session contract implemented by game/game.ts startGame(). */
type GameSession = {
  pause(): void; resume(): void; restart(): void; isPaused(): boolean; dispose(): void;
  setQuality(q: 'low' | 'high'): void; setGhostEnabled(on: boolean): void;
};
export type ScreenId = 'title' | 'tracks' | 'settings' | 'loading' | 'countdown' | 'race' | 'pause';

declare global {
  interface Window { __ui?: { goto(screen: ScreenId | string): void; readonly screen: ScreenId; readonly hasSession: boolean } }
}

const LAST_TRACK_KEY = 'racer.lastTrack';
/** Screens that draw the golden-hour backdrop (i.e. no game canvas visible). */
const BG_SCREENS: ReadonlySet<ScreenId> = new Set(['title', 'tracks', 'loading']);
/** Screens where the menu owns the keyboard (keys never reach the game). */
const MENU_KEY_SCREENS: ReadonlySet<ScreenId> = new Set(['title', 'tracks', 'settings', 'loading', 'pause']);

export function createMenu(root: HTMLElement): void {
  const layer = document.createElement('div');
  layer.className = 'menu';
  document.body.appendChild(layer);
  const bg = createBackground();
  layer.appendChild(bg);

  let screen: ScreenId = 'title';
  let session: GameSession | null = null;
  let host: HTMLElement | null = null;
  let settingsReturn: 'title' | 'pause' = 'title';
  let raceStarted = false; // countdown reached GO at least once for this session
  let loadToken = 0;

  let lastTrack = MENU_TRACKS[0].id;
  try { lastTrack = localStorage.getItem(LAST_TRACK_KEY) ?? lastTrack; } catch { /* ignore */ }

  const title = createTitle({
    onPlay: () => goto('tracks'),
    onSettings: () => { settingsReturn = 'title'; goto('settings'); },
  });
  const tracks = createTracks({ initial: lastTrack, onBack: () => goto('title'), onStart: (id) => void startRace(id) });
  const settings = createSettings({
    onBack: () => goto(settingsReturn),
    onQuality: (q) => session?.setQuality(q),
    onGhost: (on) => session?.setGhostEnabled(on),
    onVolume: (v) => window.dispatchEvent(new CustomEvent('racer:volume', { detail: v })),
  });
  const pause = createPause({
    onResume: () => resume(),
    onRestart: () => restart(),
    onSettings: () => { settingsReturn = 'pause'; goto('settings'); },
    onExit: () => exitToTracks(),
  });
  const loading = createLoading({ onBack: () => goto('tracks') });
  const countdown = createCountdown();
  layer.appendChild(countdown.el);

  const screens: Partial<Record<ScreenId, Screen>> = { title, tracks, settings, pause, loading };
  for (const s of Object.values(screens)) { s.el.inert = true; layer.appendChild(s.el); }

  function show(next: ScreenId): void {
    screen = next;
    layer.dataset.screen = next;
    layer.classList.toggle('menu-bg-on', BG_SCREENS.has(next) || (next === 'settings' && settingsReturn === 'title'));
    layer.classList.toggle('menu-scrim', next === 'pause' || (next === 'settings' && settingsReturn === 'pause'));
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
      case 'title': case 'tracks': case 'loading':
        if (session && next !== 'loading') { exitToTracks(); if (next === 'tracks') return; }
        show(next); return;
      case 'settings':
        if (session && screen !== 'settings') { openPause(); settingsReturn = 'pause'; }
        else if (!session) settingsReturn = 'title';
        show('settings'); return;
      case 'pause':
        if (!session) return;
        if (screen === 'settings') show('pause'); // back from in-race settings (already paused)
        else openPause();
        return;
      case 'race': case 'countdown':
        if (!session) void startRace(tracks.selected());
        else if (next === 'countdown') { session.pause(); runCountdown(); }
        else resume();
        return;
      default: console.warn('[ui] unknown screen', next);
    }
  }

  async function startRace(trackId: string): Promise<void> {
    if (session || screen === 'loading') return;
    try { localStorage.setItem(LAST_TRACK_KEY, trackId); } catch { /* ignore */ }
    const name = MENU_TRACKS.find((t) => t.id === trackId)?.name ?? trackId;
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
    if (screen === 'pause' || screen === 'settings') return;
    countdown.cancel();
    session.pause();
    show('pause');
  }

  function resume(): void {
    if (!session) return;
    if (!raceStarted) { runCountdown(); return; } // paused mid-countdown: count in again
    session.resume();
    show('race');
  }

  function restart(): void {
    if (!session) return;
    session.restart();
    session.pause();
    raceStarted = false;
    runCountdown();
  }

  function exitToTracks(): void {
    countdown.cancel();
    loadToken++;
    const s = session;
    session = null;
    raceStarted = false;
    try { s?.dispose(); } catch (err) { console.error('[ui] dispose failed', err); }
    host?.remove();
    host = null;
    show('tracks');
  }

  // Keyboard: Esc semantics per screen, arrow-key focus movement in menus.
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
      else if (screen === 'settings') goto(settingsReturn);
      else if (screen === 'tracks') goto('title');
      return;
    }
    const dir = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!dir) return;
    const active = document.activeElement as HTMLElement | null;
    if (active instanceof HTMLInputElement && active.type === 'range' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
    const scope = screens[screen]?.el;
    if (!scope) return;
    e.preventDefault();
    // Track cards behave as a radio row: Left/Right walk the cards, Up/Down jump between header, cards and Start.
    let list = focusables(scope);
    if (screen === 'tracks' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      const cardSel = scope.querySelector<HTMLElement>('.mcard.is-selected');
      list = list.filter((x) => !x.classList.contains('mcard') || x === cardSel);
      if (active?.classList.contains('mcard')) {
        const i = list.indexOf(cardSel!);
        list[(i + dir + list.length) % list.length]?.focus();
        return;
      }
    }
    const i = active ? list.indexOf(active) : -1;
    const next = i < 0 ? list[0] : list[(i + dir + list.length) % list.length];
    next?.focus();
  }, true);

  const autoPause = () => { if (screen === 'race' || screen === 'countdown') openPause(); };
  window.addEventListener('blur', autoPause);
  document.addEventListener('visibilitychange', () => { if (document.hidden) autoPause(); });

  window.__ui = {
    goto,
    get screen() { return screen; },
    get hasSession() { return session !== null; },
  };
  show('title');
}
