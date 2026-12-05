import type { CarState } from '../types';

/**
 * Grant a boost through the car's single boost channel: the stronger boost wins, the longer time wins.
 * The sim caps speed at MAX_SPEED * (1 + boostStrength), so the channel never stacks above its strongest source.
 */
export function grantBoost(c: CarState, strength: number, duration: number): void {
  if (c.boostLeft <= 0 || strength >= c.boostStrength) c.boostStrength = strength;
  c.boostLeft = Math.max(c.boostLeft, duration);
}

/** Point `dist` metres behind the car (the rear bumper area). */
export function behind(c: CarState, dist: number): { x: number; z: number } {
  return { x: c.x - Math.sin(c.heading) * dist, z: c.z - Math.cos(c.heading) * dist };
}

/** Standard cooldown/active ring for abilities that fire on E. */
export function cooldownHud(t: number, cd: number, activeTime: number, cooldown: number) {
  if (t > 0) return { fill: activeTime > 0 ? t / activeTime : 1, state: 'active' as const, label: 'Active' };
  if (cd > 0) return { fill: 1 - cd / cooldown, state: 'cooldown' as const, label: `${cd.toFixed(1)} s` };
  return { fill: 1, state: 'ready' as const, label: 'Ready' };
}
