export const DT = 1 / 60;
export const MAX_SPEED_KMH = 190;
export const DRIFT_TIERS = [
  { time: 0.8, boost: 0.30, duration: 0.6 },
  { time: 1.6, boost: 0.40, duration: 1.1 },
  { time: 2.6, boost: 0.55, duration: 1.8 },
] as const;
export const DRIFT_MIN_SPEED_KMH = 70;
export const JUMP_COOLDOWN = 0.8;
export const PAD_BOOST = { boost: 0.35, duration: 1.0 };
