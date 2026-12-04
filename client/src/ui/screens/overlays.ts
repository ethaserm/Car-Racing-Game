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
  const show = (txt: string, cls: string) => {
    el.replaceChildren(h('span', `mcount-n ${cls}`, {}, txt));
  };
  const cancel = () => { timers.forEach(clearTimeout); timers = []; el.replaceChildren(); };
  return {
    el,
    cancel,
    run(onGo, done) {
      cancel();
      const step = 800;
      const seq: Array<[string, string]> = [['3', 'n3'], ['2', 'n2'], ['1', 'n1'], ['GO!', 'ngo']];
      seq.forEach(([t, c], i) => timers.push(window.setTimeout(() => {
        show(t, c);
        if (i === seq.length - 1) onGo();
      }, i * step)));
      timers.push(window.setTimeout(() => { el.replaceChildren(); timers = []; done(); }, seq.length * step + 200));
    },
  };
}
