import type * as THREE from 'three';

/** F3 overlay: fps, frame time, draw calls, triangles. Cheap when hidden (one boolean test per frame). */
export class PerfOverlay {
  private el: HTMLDivElement;
  private shown = false;
  private acc = 0;
  private frames = 0;
  private worst = 0;

  constructor(root: HTMLElement, private renderer: THREE.WebGLRenderer, private label: () => string) {
    this.el = document.createElement('div');
    this.el.className = 'perf-overlay';
    this.el.style.cssText = 'position:absolute;left:8px;top:64px;z-index:50;padding:6px 10px;border-radius:8px;background:rgba(0,0,0,.65);'
      + 'color:#9dffb0;font:12px/1.4 ui-monospace,Menlo,Consolas,monospace;white-space:pre;pointer-events:none;display:none';
    root.appendChild(this.el);
  }

  get visible() { return this.shown; }
  toggle() { this.shown = !this.shown; this.el.style.display = this.shown ? 'block' : 'none'; this.acc = this.frames = this.worst = 0; }

  tick(dt: number) {
    if (!this.shown) return;
    this.acc += dt; this.frames++; this.worst = Math.max(this.worst, dt);
    if (this.acc < 0.5) return;
    const r = this.renderer.info.render;
    this.el.textContent = `${Math.round(this.frames / this.acc)} fps  (${(this.acc / this.frames * 1000).toFixed(1)} ms, worst ${(this.worst * 1000).toFixed(0)})\n`
      + `draw calls ${r.calls}  tris ${(r.triangles / 1000).toFixed(0)}k\n`
      + `geo ${this.renderer.info.memory.geometries}  tex ${this.renderer.info.memory.textures}\n`
      + `${this.label()}  [F3 hide, F4 quality]`;
    this.acc = this.frames = this.worst = 0;
  }

  dispose() { this.el.remove(); }
}
