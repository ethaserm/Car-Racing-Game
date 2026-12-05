import { DRIFT_TIERS } from '../constants';
import type { Ability } from './types';

const EPS = 1e-9;

export function tierFor(time: number): 0 | 1 | 2 | 3 {
  let t: 0 | 1 | 2 | 3 = 0;
  for (let i = 0; i < DRIFT_TIERS.length; i++) {
    if (time + EPS >= DRIFT_TIERS[i].time) t = (i + 1) as 1 | 2 | 3;
  }
  return t;
}

/**
 * Drift Charge (the original twist, numbers unchanged): hold drift through a turn to charge blue / orange / purple
 * tiers (0.8 / 1.6 / 2.6 s), release for +30% / +40% / +55% top speed for 0.6 / 1.1 / 1.8 s. Losing speed below
 * 70 km/h or a hard wall hit drops the charge.
 */
export const driftCharge: Ability = {
  info: {
    id: 'drift-charge', name: 'Drift Charge', color: '#B65CFF',
    blurb: 'Hold a drift to charge three boost tiers, release to launch.',
    how: 'Hold Shift through a turn, let go at purple.',
    cooldown: 0, activeTime: 0, minInterval: 0,
  },
  step(c, _input, dt, ev) {
    if (ev.ended === 'release' && c.driftTier >= 1) {
      const tier = DRIFT_TIERS[c.driftTier - 1];
      c.boostLeft = tier.duration;
      c.boostStrength = tier.boost;
    }
    if (ev.ended || ev.started) { c.driftTime = 0; c.driftTier = 0; }
    if (c.drifting && c.grounded) {
      c.driftTime += dt;
      c.driftTier = tierFor(c.driftTime);
    }
  },
  hud(c) {
    const max = DRIFT_TIERS[DRIFT_TIERS.length - 1].time;
    if (!c.drifting) return { fill: 0, state: 'ready', label: 'Drift to charge' };
    return { fill: Math.min(1, c.driftTime / max), state: 'charging', label: c.driftTier ? `Tier ${c.driftTier}` : 'Charging' };
  },
};
