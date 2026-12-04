import type { Input } from '@racer/shared';

export class KeyInput {
  private down = new Set<string>();
  private jumpQueued = false;
  restartQueued = false;
  /** T: put the car back on the track (online respawn). */
  respawnQueued = false;

  private onDown = (e: KeyboardEvent) => {
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
    if (!e.repeat) {
      if (e.code === 'Space') this.jumpQueued = true;
      if (e.code === 'KeyR') this.restartQueued = true;
      if (e.code === 'KeyT') this.respawnQueued = true;
    }
    this.down.add(e.code);
  };
  private onUp = (e: KeyboardEvent) => { this.down.delete(e.code); };
  private onBlur = () => { this.down.clear(); };

  constructor() {
    addEventListener('keydown', this.onDown);
    addEventListener('keyup', this.onUp);
    addEventListener('blur', this.onBlur);
  }

  /** Forget held keys and queued presses (used when pausing / restarting). */
  clear() { this.down.clear(); this.jumpQueued = false; this.restartQueued = false; this.respawnQueued = false; }

  dispose() {
    removeEventListener('keydown', this.onDown);
    removeEventListener('keyup', this.onUp);
    removeEventListener('blur', this.onBlur);
    this.clear();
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
