import type { Input } from '@racer/shared';

export class KeyInput {
  private down = new Set<string>();
  private jumpQueued = false;
  /** E / gamepad X: fire the twist ability (edge-triggered, like jump). */
  private abilityQueued = false;
  restartQueued = false;
  /** T: put the car back on the track (online respawn). */
  respawnQueued = false;
  /** Gamepad Start pressed (host decides pause/resume). */
  pauseQueued = false;
  private padPrev: boolean[] = [];

  private onDown = (e: KeyboardEvent) => {
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
    if (!e.repeat) {
      if (e.code === 'Space') this.jumpQueued = true;
      if (e.code === 'KeyR') this.restartQueued = true;
      if (e.code === 'KeyT') this.respawnQueued = true;
      if (e.code === 'KeyE') this.abilityQueued = true;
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
  clear() { this.down.clear(); this.jumpQueued = false; this.abilityQueued = false; this.restartQueued = false; this.respawnQueued = false; this.pauseQueued = false; }

  dispose() {
    removeEventListener('keydown', this.onDown);
    removeEventListener('keyup', this.onUp);
    removeEventListener('blur', this.onBlur);
    this.clear();
  }

  private k(...c: string[]) { return c.some((x) => this.down.has(x)); }

  /**
   * First connected standard gamepad. Left stick / d-pad steer, RT throttle, LT brake,
   * A jump, B / bumpers drift, X twist ability, Back/View respawn, Y restart, Start pause.
   */
  private pad(): { throttle: number; steer: number; drift: boolean; jump: boolean } | null {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    let gp: Gamepad | null = null;
    for (const g of pads) if (g && g.connected) { gp = g; break; }
    if (!gp) { this.padPrev = []; return null; }
    const btn = (i: number) => !!gp!.buttons[i]?.pressed;
    const val = (i: number) => gp!.buttons[i]?.value ?? 0;
    const dz = (v: number) => (Math.abs(v) < 0.15 ? 0 : Math.sign(v) * ((Math.abs(v) - 0.15) / 0.85));
    // stick right = +x = steer right = negative sim steer (see read())
    let steer = -dz(gp.axes[0] ?? 0);
    if (btn(14)) steer = 1; else if (btn(15)) steer = -1;
    const throttle = Math.max(val(7), btn(12) ? 1 : 0) - Math.max(val(6), btn(13) ? 1 : 0);
    const now: boolean[] = [];
    for (const i of [0, 1, 2, 3, 4, 5, 8, 9]) now[i] = btn(i);
    const edge = (i: number) => now[i] && !this.padPrev[i];
    if (edge(0)) this.jumpQueued = true;
    if (edge(2)) this.abilityQueued = true;
    if (edge(8)) this.respawnQueued = true;
    if (edge(3)) this.restartQueued = true;
    if (edge(9)) this.pauseQueued = true;
    this.padPrev = now;
    return { throttle, steer, drift: now[1] || now[4] || now[5], jump: false };
  }

  read(): Input {
    const kt = (this.k('KeyW', 'ArrowUp') ? 1 : 0) - (this.k('KeyS', 'ArrowDown') ? 1 : 0);
    // sim: heading 0=+z and +steer raises heading => turns toward +x, which is LEFT seen from behind. So A/Left = +1.
    const ks = (this.k('KeyA', 'ArrowLeft') ? 1 : 0) - (this.k('KeyD', 'ArrowRight') ? 1 : 0);
    const pad = this.pad();
    const throttle = kt !== 0 ? kt : pad?.throttle ?? 0;
    const steer = ks !== 0 ? ks : pad?.steer ?? 0;
    const jump = this.jumpQueued || this.k('Space');
    this.jumpQueued = false;
    const ability = this.abilityQueued;
    this.abilityQueued = false;
    return { throttle, steer, drift: this.k('ShiftLeft', 'ShiftRight') || !!pad?.drift, jump, ability };
  }
}
