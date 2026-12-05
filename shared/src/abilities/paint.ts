import type { Ability } from './types';
import { cooldownHud } from './util';

/** Paint-the-Track balance. */
export const PAINT = {
  /** Spraying time per activation (s) and cooldown after it ends (s). */
  activeTime: 3, cooldown: 9,
  /** Paint grid cell size (m); each drop paints `width` cells across the car's path. */
  cell: 3, width: 3,
  /** Drop every `spacing` m of travel. */
  spacing: 2,
  /** Paint lasts long enough to still be there next lap on the shorter tracks (s). */
  life: 60,
  /** Own paint: +10% top speed / acceleration and 30% more grip. */
  ownBonus: 0.10, ownGrip: 1.3,
  /** Rival paint: -6% top speed (a gentle drag, never a wall) and slightly less grip. */
  rivalDrag: -0.06, rivalGrip: 0.9,
} as const;

/**
 * Paint-the-Track: press E to spray your colour on the road for 3 s. Your paint gives you speed and grip every time
 * you drive over it again (it lasts a minute); rivals on it are slowed a little. Painting over a rival's colour
 * claims it.
 */
export const paint: Ability = {
  info: {
    id: 'paint', name: 'Paint the Track', color: '#FF9F1C',
    blurb: 'Spray your colour on the racing line. Yours is faster, theirs is sticky.',
    how: 'Press E on your favourite line. It is still there next lap.',
    cooldown: PAINT.cooldown, activeTime: PAINT.activeTime, minInterval: PAINT.activeTime + PAINT.cooldown,
  },
  step(c, input, dt, _ev, env) {
    const ab = c.ab;
    if (input.ability && ab.t <= 0 && ab.cd <= 0) {
      ab.t = PAINT.activeTime;
      ab.uses++;
      ab.lx = c.x; ab.lz = c.z;
      env?.emit({ kind: 'paint', x: c.x, y: c.y, z: c.z, heading: c.heading });
    }
    if (ab.t <= 0) return;
    ab.t = Math.max(0, ab.t - dt);
    if (c.grounded && Math.hypot(c.x - ab.lx, c.z - ab.lz) >= PAINT.spacing) {
      ab.lx = c.x; ab.lz = c.z;
      env?.emit({ kind: 'paint', x: c.x, y: c.y, z: c.z, heading: c.heading });
    }
    if (ab.t <= 0) ab.cd = PAINT.cooldown;
  },
  hud(c) {
    const h = cooldownHud(c.ab.t, c.ab.cd, PAINT.activeTime, PAINT.cooldown);
    return c.ab.surf > 0 && h.state !== 'active' ? { ...h, label: h.state === 'ready' ? 'Ready · on paint' : `${h.label} · on paint` } : h;
  },
};
