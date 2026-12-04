import type { TrackDef } from './types';

/** Easy: the original wide, gentle coastal loop (~750 m). Sea to the right of the start straight. */
export const CLIFFSIDE_RUN: TrackDef = {
  id: 'cliffside-run',
  name: 'Cliffside Run',
  difficulty: 'Easy',
  laps: 3,
  theme: 'coast',
  roadHalf: 6,
  wallHalf: 10,
  checkpointCount: 10,
  controlPoints: [
    [141.7, 0], [136.4, 30.5], [119.4, 56.5], [94.9, 75.8], [65.5, 85.7], [34.5, 83.8], [4.3, 75.8], [-25.4, 84.3],
    [-55.1, 93.6], [-85.9, 91], [-110.7, 72.7], [-123.4, 44.4], [-126.7, 13.4], [-123.5, -17.6], [-111.4, -46.3],
    [-89.4, -68.1], [-61.8, -82.8], [-33.2, -95.4], [-3.1, -102.8], [26.7, -94.7], [52.1, -76.6], [80.4, -63.5],
    [108.7, -50.3], [131.4, -29.1],
  ],
};

/** Medium: seafront start straight, then tight town hairpins suited to tier-2 drifts (~950 m). */
export const PALM_HARBOUR: TrackDef = {
  id: 'palm-harbour',
  name: 'Palm Harbour',
  difficulty: 'Medium',
  laps: 3,
  theme: 'harbour',
  roadHalf: 5.5,
  wallHalf: 9,
  checkpointCount: 12,
  controlPoints: [
    [0, 0], [0, 60], [0, 94], [-4, 131], [-32, 152], [-62, 138], [-68, 104], [-68, 68], [-84, 42], [-112, 36],
    [-136, 48], [-152, 74], [-170, 92], [-198, 94], [-218, 70], [-216, 45], [-202, 12], [-172, -2], [-142, -12], [-125, -38], [-132, -68],
    [-150, -84], [-166, -110], [-152, -142], [-116, -150], [-90, -126], [-70, -100], [-40, -92], [-12, -76], [0, -45],
  ],
};

/** Hard: long fast sweepers for tier-3 drifts on a narrower mountain road (~1200 m). */
export const RIDGE_RALLY: TrackDef = {
  id: 'ridge-rally',
  name: 'Ridge Rally',
  difficulty: 'Hard',
  laps: 3,
  theme: 'ridge',
  roadHalf: 5,
  wallHalf: 8,
  checkpointCount: 14,
  controlPoints: [
    [0, 0], [0, 74], [18, 138], [64, 184], [129, 198], [184, 175], [212, 124], [198, 64], [207, 9], [239, -46],
    [235, -115], [189, -166], [120, -175], [64, -147], [9, -152], [-46, -170], [-92, -147], [-101, -92], [-69, -57], [-23, -44],
  ],
};

export const TRACKS: TrackDef[] = [CLIFFSIDE_RUN, PALM_HARBOUR, RIDGE_RALLY];
