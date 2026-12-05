import { DEFAULT_PORT, NAME_MAX, PALETTE, type LeaderboardRow, type Twist } from '../../net/protocol';
import { TWISTS } from '@racer/shared';
import { h } from './dom';

// Helpers shared by the online screens: server URLs, invite links, room-code formatting, saved name/colour.

const NAME_KEY = 'racer.name';
const COLOR_KEY = 'racer.color';
const get = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k: string, v: string): void => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

export function serverUrl(): string {
  const env = import.meta.env.VITE_SERVER_URL as string | undefined;
  if (env) return env.replace(/\/+$/, '');
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  // Production build served by the game server itself (Docker/Fly): same origin, no port juggling.
  if (import.meta.env.PROD) return `${proto}://${location.host}`;
  return `${proto}://${location.hostname}:${DEFAULT_PORT}`;
}

/** ws://host:port -> http://host:port (wss -> https). */
export function httpUrl(ws = serverUrl()): string {
  return ws.replace(/^ws(s?):\/\//i, (_m, s: string) => `http${s}://`).replace(/\/+$/, '');
}

export async function fetchLeaderboard(trackId: string, signal?: AbortSignal): Promise<LeaderboardRow[]> {
  const res = await fetch(`${httpUrl()}/leaderboard/${encodeURIComponent(trackId)}`, { signal });
  if (!res.ok) throw new Error(`leaderboard ${res.status}`);
  const body = (await res.json()) as { entries?: LeaderboardRow[] };
  return Array.isArray(body.entries) ? body.entries : [];
}

export const ROOM_HASH_RE = /^#room-([A-Za-z]{3}-\d{3})$/;
export function parseRoomHash(hash: string): string | null {
  const m = ROOM_HASH_RE.exec(hash);
  return m ? m[1].toUpperCase() : null;
}
export function inviteLink(code: string): string {
  const u = new URL(location.href);
  u.hash = `room-${code}`;
  return u.toString();
}

/** Live formatting for the join field: 3 letters, dash, 3 digits ('fox4' -> 'FOX-4'). */
export function formatCodeInput(raw: string): string {
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  let letters = '', digits = '';
  for (const ch of s) {
    if (letters.length < 3) { if (/[A-Z]/.test(ch)) letters += ch; }
    else if (digits.length < 3 && /\d/.test(ch)) digits += ch;
  }
  return digits ? `${letters}-${digits}` : letters;
}

export const savedName = (): string => (get(NAME_KEY) ?? '').slice(0, NAME_MAX);
export const saveName = (n: string): void => set(NAME_KEY, n.slice(0, NAME_MAX));
export const savedColor = (): string => {
  const c = (get(COLOR_KEY) ?? '').toLowerCase();
  return (PALETTE as readonly string[]).includes(c) ? c : PALETTE[3];
};
export const saveColor = (c: string): void => set(COLOR_KEY, c);

export function twistLabel(t: Twist | string): string {
  return TWISTS.find((x) => x.id === t)?.name ?? String(t).replace(/-/g, ' ');
}

export const CROWN_SVG = `<svg viewBox="0 0 24 18" width="22" height="17" aria-hidden="true"><path d="M2 15 1 4l6 5 5-8 5 8 6-5-1 11z" fill="#FFC43D" stroke="#C4911A" stroke-width="1.6" stroke-linejoin="round"/><rect x="2" y="14.5" width="20" height="3" rx="1" fill="#C4911A"/></svg>`;

/** Colour dot used in rows, podium and swatches. */
export function dot(color: string, cls = ''): HTMLElement {
  const d = h('span', `mdot ${cls}`.trim(), { 'aria-hidden': 'true' });
  d.style.setProperty('--c', color);
  return d;
}

export function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

export type Toast = { el: HTMLElement; show(msg: string, kind?: 'info' | 'warn'): void };
export function createToast(): Toast {
  const el = h('div', 'mtoast', { role: 'status', 'aria-live': 'polite' });
  let timer = 0;
  return {
    el,
    show(msg, kind = 'info') {
      el.textContent = msg;
      el.dataset.kind = kind;
      el.classList.remove('is-on');
      void el.offsetWidth; // restart the pop animation
      el.classList.add('is-on');
      clearTimeout(timer);
      timer = window.setTimeout(() => el.classList.remove('is-on'), kind === 'warn' ? 4200 : 2400);
    },
  };
}
