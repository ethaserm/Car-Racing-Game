import type { Ability } from './types';
import { behind, cooldownHud } from './util';

/** Ghost Trail Trap balance. */
export const TRAIL = {
  /** Laying time per activation (s) and cooldown after it ends (s). */
  activeTime: 2.5, cooldown: 8,
  /** A drop every `spacing` m of travel, `back` m behind the car's centre. */
  spacing: 1.5, back: 2.6,
  /** Drops live this long (s). */
  life: 7,
  /** A rival whose centre comes within this distance (m) of a drop spins out (only while on the ground). */
  radius: 1.7,
  /** Spin-out: a full 360 over `spinTime` s, keeping `hitKeep` of the speed, plus drag while spinning. */
  spinTime: 0.8, hitKeep: 0.7, spinDrag: 1.2,
  /** Immunity after a spin-out (s), so one trail costs at most one spin. */
  immune: 2.2,
  /** Small "ghosted" top-speed bonus while laying (keeps the twist useful in time trials). */
  layBonus: 0.08,
} as const;

/**
 * Ghost Trail Trap: press E to leave a ghostly ribbon behind the car for 2.5 s. Rivals that drive through it
 * (on the ground; jumping clears it) spin out: a quick 360 that costs 30% speed.
 */
export const ghostTrail: Ability = {
  info: {
    id: 'ghost-trail', name: 'Ghost Trail', color: '#7B4DFF',
    blurb: 'Leave a spooky ribbon that spins out anyone who drives through it.',
    how: 'Press E while leading. Rivals can jump over it.',
    cooldown: TRAIL.cooldown, activeTime: TRAIL.activeTime, minInterval: TRAIL.activeTime + TRAIL.cooldown,
  },
  step(c, input, dt, _ev, env) {
    const ab = c.ab;
    if (input.ability && ab.t <= 0 && ab.cd <= 0) {
      ab.t = TRAIL.activeTime;
      ab.uses++;
      const p = behind(c, TRAIL.back);
      ab.lx = p.x; ab.lz = p.z;
      env?.emit({ kind: 'trail', x: p.x, y: c.y, z: p.z });
    }
    if (ab.t <= 0) return;
    ab.t = Math.max(0, ab.t - dt);
    ab.bonus = Math.max(ab.bonus, TRAIL.layBonus);
    const p = behind(c, TRAIL.back);
    if (Math.hypot(p.x - ab.lx, p.z - ab.lz) >= TRAIL.spacing) {
      ab.lx = p.x; ab.lz = p.z;
      env?.emit({ kind: 'trail', x: p.x, y: c.y, z: p.z });
    }
    if (ab.t <= 0) ab.cd = TRAIL.cooldown;
  },
  hud(c) { return cooldownHud(c.ab.t, c.ab.cd, TRAIL.activeTime, TRAIL.cooldown); },
};
