// Tutorial coach marks: a chunky cream card over the race with the current lesson, its keys, a progress bar,
// step dots, and a glow ring on the HUD element the lesson is about.
import { h } from './dom';
import './modes';

export interface TutorialView {
  step: string;
  /** Lessons cleared so far (0..total). */
  index: number;
  total: number;
  title: string;
  body: string;
  keys: string[][];
  progress: number;
  hint: string | null;
  /** CSS selector (inside the game root) of the HUD element to ring, e.g. '.hud-drift'. */
  focus: string | null;
  /** Title of the lesson just cleared while its "Nice!" is showing. */
  cleared: string | null;
}

export function createTutorialOverlay(root: HTMLElement): { render(v: TutorialView, paused: boolean): void; destroy(): void } {
  const el = h('div', 'mtut', { role: 'region', 'aria-label': 'Tutorial' });
  const card = h('div', 'mtut-card');
  const dots = h('div', 'mtut-dots', { 'aria-hidden': 'true' });
  const step = h('div', 'mtut-step');
  const title = h('div', 'mtut-title');
  const body = h('p', 'mtut-body');
  const keys = h('div', 'mtut-keys', { 'aria-hidden': 'true' });
  const bar = h('div', 'mtut-bar', { 'aria-hidden': 'true' }, h('span', 'mtut-bar-fill'));
  const hint = h('div', 'mtut-hint', { 'aria-live': 'polite' });
  const foot = h('div', 'mtut-foot', {}, h('kbd', '', {}, 'Enter'), ' skip step · ', h('kbd', '', {}, 'Esc'), ' pause');
  const nice = h('div', 'mtut-nice', { role: 'status', 'aria-live': 'assertive' });
  card.append(h('div', 'mtut-top', {}, step, dots), title, body, keys, bar, hint, foot);
  el.append(card, nice);
  root.appendChild(el);

  let last = '';
  let ringed: HTMLElement | null = null;
  const fill = bar.firstElementChild as HTMLElement;

  return {
    render(v, paused) {
      el.classList.toggle('is-paused', paused);
      fill.style.transform = `scaleX(${Math.max(0, Math.min(1, v.progress)).toFixed(3)})`;
      if (hint.textContent !== (v.hint ?? '')) hint.textContent = v.hint ?? '';
      hint.hidden = !v.hint;
      const sig = `${v.step}|${v.index}|${v.cleared ?? ''}`;
      if (sig === last) return;
      last = sig;
      const done = v.step === 'done';
      card.classList.toggle('is-done', done);
      card.dataset.step = v.step;
      step.textContent = done ? 'Tutorial' : `Lesson ${Math.min(v.total, v.index + 1)} of ${v.total}`;
      title.textContent = v.title;
      body.textContent = v.body;
      // each group is a set of keys shown side by side; groups are alternatives ("or")
      keys.replaceChildren(...v.keys.flatMap((group, i) => [
        ...(i ? [h('span', 'mtut-or', {}, 'or')] : []),
        h('span', 'mtut-combo', {}, ...group.map((k) => h('kbd', k.length > 2 ? 'is-wide' : '', {}, k))),
      ]));
      dots.replaceChildren(...Array.from({ length: v.total }, (_, i) =>
        h('span', `mtut-dot${i < v.index ? ' is-done' : i === v.index && !done ? ' is-now' : ''}`)));
      bar.hidden = done;
      foot.hidden = done;
      // card swap animation
      card.classList.toggle('is-away', !!v.cleared);
      if (!v.cleared) { card.classList.remove('is-in'); void card.offsetWidth; card.classList.add('is-in'); }
      nice.textContent = v.cleared ? `${v.cleared} ✓ Nice!` : '';
      nice.classList.toggle('is-on', !!v.cleared);
      ringed?.classList.remove('mtut-ring');
      ringed = v.focus && !done ? root.querySelector<HTMLElement>(v.focus) : null;
      ringed?.classList.add('mtut-ring');
    },
    destroy() {
      ringed?.classList.remove('mtut-ring');
      el.remove();
    },
  };
}
