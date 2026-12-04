// Winding road centreline, ~600 m. Heading convention: 0 = +z, forward = (sin h, cos h).
export const ROAD_LENGTH = 600;
export const ROAD_WIDTH = 12;
const STEP = 2;

export interface TrackPoint { x: number; z: number; h: number; s: number }

function headingAt(s: number): number {
  const ramp = Math.min(1, s / 40); // straight start
  return ramp * (0.55 * Math.sin(s / 55) + 0.3 * Math.sin(s / 23 + 1));
}

export const track: TrackPoint[] = (() => {
  const pts: TrackPoint[] = [];
  let x = 0, z = 0;
  for (let s = 0; s <= ROAD_LENGTH + STEP * 20; s += STEP) {
    const h = headingAt(s);
    pts.push({ x, z, h, s });
    x += Math.sin(h) * STEP;
    z += Math.cos(h) * STEP;
  }
  return pts;
})();

export function trackAt(s: number): TrackPoint {
  const f = Math.max(0, Math.min(track.length - 1.001, s / STEP));
  const i = Math.floor(f), t = f - i;
  const a = track[i], b = track[i + 1];
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, h: a.h + (b.h - a.h) * t, s };
}

export function nearestS(x: number, z: number, hint = 0): number {
  let best = 0, bd = Infinity;
  for (let i = 0; i < track.length; i++) {
    const p = track[i];
    const d = (p.x - x) ** 2 + (p.z - z) ** 2;
    if (d < bd) { bd = d; best = p.s; }
  }
  return best || hint;
}
