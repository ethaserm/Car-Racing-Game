import { driftCharge } from './driftCharge';
import { grapple } from './grapple';
import { ghostTrail } from './ghostTrail';
import { paint } from './paint';
import { DEFAULT_TWIST, TWIST_IDS, isTwist, type Ability, type TwistId, type TwistInfo } from './types';

export * from './types';
export { tierFor } from './driftCharge';
export { GRAPPLE, pickGrappleTarget, anchorsAlong } from './grapple';
export { TRAIL } from './ghostTrail';
export { PAINT } from './paint';
export { HazardField, type TrailDrop, type PaintCell } from './field';
export { grantBoost } from './util';

export const ABILITIES: Readonly<Record<TwistId, Ability>> = {
  'drift-charge': driftCharge,
  grapple,
  'ghost-trail': ghostTrail,
  paint,
};

export function getAbility(id: TwistId | string | undefined): Ability {
  return isTwist(id) ? ABILITIES[id] : ABILITIES[DEFAULT_TWIST];
}

export const TWISTS: readonly TwistInfo[] = TWIST_IDS.map((id) => ABILITIES[id].info);

/**
 * Server-side spam gate: may a player with `twist` announce an activation `sinceLastMs` after their previous one?
 * Uses the same balance numbers as the sim, minus `slackMs` for network jitter.
 */
export function abilityUseAllowed(twist: TwistId, sinceLastMs: number, slackMs = 400): boolean {
  const info = ABILITIES[twist].info;
  if (info.minInterval <= 0) return false; // no network events for this twist
  return sinceLastMs >= info.minInterval * 1000 - slackMs;
}
