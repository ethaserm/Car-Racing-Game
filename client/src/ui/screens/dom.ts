import { audio } from '../../audio';

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, cls = '', attrs: Record<string, string> = {}, ...kids: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const c of kids) e.append(c);
  return e;
}

/** A real <button type="button"> with menu styling. `i` drives the stagger-in delay. */
export function btn(label: string, cls: string, onClick: (e: MouseEvent) => void, i = 0): HTMLButtonElement {
  const b = h('button', `mbtn ${cls}`.trim(), { type: 'button' });
  b.style.setProperty('--i', String(i));
  b.append(h('span', 'mbtn-label', {}, label));
  b.addEventListener('click', (e) => { audio.click(); onClick(e); });
  return b;
}

export function svg(markup: string, cls = ''): HTMLElement {
  const wrap = document.createElement('div');
  if (cls) wrap.className = cls;
  wrap.setAttribute('aria-hidden', 'true');
  wrap.innerHTML = markup;
  return wrap;
}

export type Screen = { el: HTMLElement; onShow?(): void };
