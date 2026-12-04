import { TRACKS } from '@racer/shared';
import type { PlayerView, RaceView, ResultsMsg } from '../../net/protocol';

// Mock room data for window.__ui.goto('lobby' | 'onlineResults') without a server (screenshots, UI review).

export const MOCK_SELF = 'p-you';

const player = (id: string, name: string, color: string, extra: Partial<PlayerView> = {}): PlayerView => ({
  id, name, color, twist: 'drift-charge', ready: false, connected: true, spectator: false, grid: 0, lap: 0, nextCp: 1,
  finishedMs: -1, bestLapMs: -1, place: 0, x: 0, y: 0, z: 0, heading: 0, speedKmh: 0, driftTier: 0, ...extra,
});

export const MOCK_VIEW: RaceView = {
  code: 'FOX-482',
  phase: 'lobby',
  hostId: MOCK_SELF,
  trackId: TRACKS[0]?.id ?? 'default',
  laps: 3,
  checkpointCount: 12,
  countdownEndsAt: 0,
  raceStartedAt: 0,
  forceStartAt: 0,
  players: {
    [MOCK_SELF]: player(MOCK_SELF, 'Ana', '#4363d8', { ready: true, grid: 0 }),
    'p-maya': player('p-maya', 'Maya', '#e6194b', { ready: true, grid: 1 }),
    'p-tomas': player('p-tomas', 'Tomás', '#3cb44b', { grid: 2 }),
    'p-kit': player('p-kit', 'Kit', '#ffe119', { spectator: true, grid: 3 }),
  },
};

export const MOCK_RESULTS: ResultsMsg = {
  trackId: MOCK_VIEW.trackId,
  laps: 3,
  results: [
    { id: 'p-maya', name: 'Maya', color: '#e6194b', place: 1, finishedMs: 128_440, bestLapMs: 41_832 },
    { id: MOCK_SELF, name: 'Ana', color: '#4363d8', place: 2, finishedMs: 130_118, bestLapMs: 42_660 },
    { id: 'p-tomas', name: 'Tomás', color: '#3cb44b', place: 3, finishedMs: 133_002, bestLapMs: 43_270 },
    { id: 'p-kit', name: 'Kit', color: '#ffe119', place: 0, finishedMs: -1, bestLapMs: 45_090 },
  ],
};
