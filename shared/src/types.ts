export interface Input { throttle: number; steer: number; drift: boolean; jump: boolean } // throttle -1..1, steer -1..1
export interface CarState {
  x: number; y: number; z: number;      // metres, y up
  heading: number;                      // radians, 0 = +z
  vx: number; vz: number; vy: number;   // m/s
  speedKmh: number;
  grounded: boolean;
  drifting: boolean; driftTime: number; driftTier: 0 | 1 | 2 | 3;
  boostLeft: number; boostStrength: number;
  jumpCooldown: number;
}
export type StepFn = (car: CarState, input: Input, dt: number) => CarState;
