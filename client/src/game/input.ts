import type { Input } from '@racer/shared';

export class KeyInput {
  private down = new Set<string>();
  private jumpQueued = false;
  restartQueued = false;

  constructor() {
    addEventListener('keydown', (e) => {
      if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      if (!e.repeat) {
        if (e.code === 'Space') this.jumpQueued = true;
        if (e.code === 'KeyR') this.restartQueued = true;
      }
      this.down.add(e.code);
    });
    addEventListener('keyup', (e) => this.down.delete(e.code));
    addEventListener('blur', () => this.down.clear());
  }

  private k(...c: string[]) { return c.some((x) => this.down.has(x)); }

  read(): Input {
    const throttle = (this.k('KeyW', 'ArrowUp') ? 1 : 0) - (this.k('KeyS', 'ArrowDown') ? 1 : 0);
    // sim: heading 0=+z and +steer raises heading => turns toward +x, which is LEFT seen from behind. So A/Left = +1.
    const steer = (this.k('KeyA', 'ArrowLeft') ? 1 : 0) - (this.k('KeyD', 'ArrowRight') ? 1 : 0);
    const jump = this.jumpQueued || this.k('Space');
    this.jumpQueued = false;
    return { throttle, steer, drift: this.k('ShiftLeft', 'ShiftRight'), jump };
  }
}
