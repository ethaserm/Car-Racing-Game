import { TRAIL } from './ghostTrail';
import { PAINT } from './paint';
import { NO_SURFACE, type AbilityEnv, type GrappleTarget, type HazardDrop, type SurfaceFx } from './types';

export interface TrailDrop { owner: string; x: number; y: number; z: number; born: number; until: number }
export interface PaintCell { owner: string; ix: number; iz: number; y: number; until: number }

const TRAIL_CAP = 800;
const PAINT_CAP = 4000;
const OFF = 32768;
const key = (ix: number, iz: number) => (ix + OFF) * 65536 + (iz + OFF);

/**
 * Shared world state of the hazard-type twists (Ghost Trail drops and painted road cells), advanced on the fixed
 * step. Every client keeps one; its own car's drops come from the shared ability code, rivals' drops are replayed
 * from their network events, so the same rules (radius, lifetime, bonuses) apply everywhere.
 */
export class HazardField {
  /** Field clock (s). */
  time = 0;
  readonly trail: TrailDrop[] = [];
  readonly paint = new Map<number, PaintCell>();
  /** Bumped on every change, so renderers can skip rebuilding. */
  trailVersion = 0;
  paintVersion = 0;
  private sweepIn = 0;

  step(dt: number): void {
    this.time += dt;
    let n = 0;
    while (n < this.trail.length && this.trail[n].until <= this.time) n++;
    if (n) { this.trail.splice(0, n); this.trailVersion++; }
    if (--this.sweepIn <= 0) {
      this.sweepIn = 30;
      let removed = false;
      for (const [k, c] of this.paint) if (c.until <= this.time) { this.paint.delete(k); removed = true; }
      if (removed) this.paintVersion++;
    }
  }

  clear(): void {
    this.trail.length = 0; this.paint.clear(); this.time = 0;
    this.trailVersion++; this.paintVersion++;
  }

  add(owner: string, h: HazardDrop): void {
    if (h.kind === 'trail') {
      this.trail.push({ owner, x: h.x, y: h.y, z: h.z, born: this.time, until: this.time + TRAIL.life });
      if (this.trail.length > TRAIL_CAP) this.trail.splice(0, this.trail.length - TRAIL_CAP);
      this.trailVersion++;
      return;
    }
    // paint: a strip PAINT.width cells wide across the direction of travel
    const rx = Math.cos(h.heading), rz = -Math.sin(h.heading);
    const half = (PAINT.width - 1) / 2;
    for (let i = -half; i <= half; i++) {
      const px = h.x + rx * i * PAINT.cell, pz = h.z + rz * i * PAINT.cell;
      const ix = Math.floor(px / PAINT.cell), iz = Math.floor(pz / PAINT.cell);
      const k = key(ix, iz);
      this.paint.delete(k); // re-insert: Map order = age order, so the cap drops the oldest
      this.paint.set(k, { owner, ix, iz, y: h.y, until: this.time + PAINT.life });
    }
    while (this.paint.size > PAINT_CAP) this.paint.delete(this.paint.keys().next().value as number);
    this.paintVersion++;
  }

  /** Paint effect at (x, z) for car `owner`. */
  surface(owner: string, x: number, z: number): SurfaceFx {
    if (this.paint.size === 0) return NO_SURFACE;
    const c = this.paint.get(key(Math.floor(x / PAINT.cell), Math.floor(z / PAINT.cell)));
    if (!c || c.until <= this.time) return NO_SURFACE;
    return c.owner === owner
      ? { bonus: PAINT.ownBonus, grip: PAINT.ownGrip, tag: 1 }
      : { bonus: PAINT.rivalDrag, grip: PAINT.rivalGrip, tag: -1 };
  }

  /** A trail drop of someone other than `owner` within TRAIL.radius of (x, z). */
  trapAt(owner: string, x: number, z: number): TrailDrop | null {
    const r2 = TRAIL.radius * TRAIL.radius;
    for (let i = this.trail.length - 1; i >= 0; i--) {
      const d = this.trail[i];
      if (d.owner === owner || d.until <= this.time) continue;
      const dx = d.x - x, dz = d.z - z;
      if (dx * dx + dz * dz <= r2) return d;
    }
    return null;
  }

  /** Cell centre in world space (rendering). */
  static cellCenter(c: PaintCell): { x: number; z: number } {
    return { x: (c.ix + 0.5) * PAINT.cell, z: (c.iz + 0.5) * PAINT.cell };
  }

  /** The AbilityEnv of car `owner` in this field. `targets` lists grapple candidates (exclude the owner itself). */
  envFor(owner: string, targets: () => readonly GrappleTarget[] = () => []): AbilityEnv {
    return {
      targets,
      targetPos: (id) => {
        for (const t of targets()) if (t.id === id) return { x: t.x, z: t.z };
        return null;
      },
      emit: (h) => this.add(owner, h),
      surface: (x, z) => this.surface(owner, x, z),
      trapAt: (x, z) => this.trapAt(owner, x, z),
    };
  }
}
