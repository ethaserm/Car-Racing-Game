// Persisted menu preferences. Keys are shared with the game (racer.quality, racer.ghost.on).
export type Quality = 'low' | 'high';

const get = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k: string, v: string): void => { try { localStorage.setItem(k, v); } catch { /* private mode / quota */ } };

export const prefs = {
  get quality(): Quality { return get('racer.quality') === 'low' ? 'low' : 'high'; },
  set quality(q: Quality) { set('racer.quality', q); },
  get ghostOn(): boolean { return get('racer.ghost.on') !== '0'; },
  set ghostOn(on: boolean) { set('racer.ghost.on', on ? '1' : '0'); },
  /** Master volume 0..1 (stored for the future audio system). */
  get volume(): number {
    const v = parseFloat(get('racer.volume') ?? '');
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.8;
  },
  set volume(v: number) { set('racer.volume', String(Math.round(Math.min(1, Math.max(0, v)) * 100) / 100)); },
  bestMs(trackId: string): number | null {
    const v = parseFloat(get(`racer.best.${trackId}`) ?? '');
    return Number.isFinite(v) && v > 0 ? v : null;
  },
  hasGhost(trackId: string): boolean { return !!get(`racer.ghost.${trackId}`); },
};

export function formatMs(ms: number | null): string {
  if (ms === null) return '--';
  const t = Math.max(0, Math.floor(ms));
  const m = Math.floor(t / 60000);
  const s = Math.floor((t % 60000) / 1000);
  return `${m}:${String(s).padStart(2, '0')}.${String(t % 1000).padStart(3, '0')}`;
}
