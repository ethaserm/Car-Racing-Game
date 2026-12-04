import { btn, h, type Screen } from './dom';

export function createLoading(a: { onBack(): void }): Screen & { set(name: string): void; fail(msg: string): void } {
  const el = h('section', 'mscreen mloading', { 'aria-label': 'Loading', 'aria-live': 'polite' });
  const title = h('h2', 'mh2', {}, 'Loading');
  const msg = h('p', 'mloading-msg', {}, 'Warming up the tyres…');
  const back = btn('Back to tracks', 'mbtn-sm', () => a.onBack(), 0);
  back.hidden = true;
  const dots = h('div', 'mdots', { 'aria-hidden': 'true' }, h('span'), h('span'), h('span'));
  el.append(h('div', 'mpanel mpanel-narrow mloading-card', {}, title, dots, msg, back));
  return {
    el,
    onShow() { if (!back.hidden) back.focus(); },
    set(name) { title.textContent = `Loading ${name}`; msg.textContent = 'Warming up the tyres…'; dots.hidden = false; back.hidden = true; },
    fail(m) { title.textContent = 'Could not start the race'; msg.textContent = m; dots.hidden = true; back.hidden = false; back.focus(); },
  };
}

export type Countdown = { el: HTMLElement; run(onGo: () => void, done: () => void): void; cancel(): void };

/** 3-2-1-GO. Independent of the screen system so "GO" can animate out while the race is live. */
export function createCountdown(): Countdown {
  const el = h('div', 'mcount', { 'aria-live': 'assertive', role: 'status' });
  let timers: number[] = [];
  let runId = 0;
  const show = (txt: string, cls: string) => {
    el.replaceChildren(h('span', `mcount-n ${cls}`, {}, txt));
  };
  const cancel = () => { runId++; timers.forEach(clearTimeout); timers = []; el.replaceChildren(); };
  return {
    el,
    cancel,
    run(onGo, done) {
      cancel();
      const step = 800;
      const seq: Array<[string, string]> = [['3', 'n3'], ['2', 'n2'], ['1', 'n1'], ['GO!', 'ngo']];
      const gen = ++runId;
      // Chained timeouts (not pre-scheduled) so a long frame (shader compile) delays the count instead of collapsing it.
      const next = (i: number) => {
        if (gen !== runId) return;
        if (i >= seq.length) { el.replaceChildren(); done(); return; }
        show(seq[i][0], seq[i][1]);
        if (i === seq.length - 1) onGo();
        timers.push(window.setTimeout(() => next(i + 1), i === seq.length - 1 ? step + 200 : step));
      };
      // Wait for two rendered frames so the first scene frame is on screen before "3".
      requestAnimationFrame(() => requestAnimationFrame(() => next(0)));
    },
  };
}
