import { MapSchema, Schema, type } from '@colyseus/schema';
import type { Phase, Twist } from '@racer/shared';

export class PlayerState extends Schema {
  @type('string') id = '';
  @type('string') name = '';
  @type('string') color = '';
  @type('string') twist: Twist = 'drift-charge';
  /** Garage car id (cosmetic, '' = default car). */
  @type('string') car = '';
  @type('boolean') ready = false;
  @type('boolean') connected = true;
  @type('boolean') spectator = false;
  @type('uint8') grid = 0;
  @type('uint8') lap = 0;
  @type('uint8') nextCp = 1;
  @type('int32') finishedMs = -1;
  @type('int32') bestLapMs = -1;
  @type('uint8') place = 0;
  @type('float32') x = 0;
  @type('float32') y = 0;
  @type('float32') z = 0;
  @type('float32') heading = 0;
  @type('float32') speedKmh = 0;
  @type('uint8') driftTier = 0;
}

export class RaceState extends Schema {
  @type('string') code = '';
  @type('string') phase: Phase = 'lobby';
  @type('string') hostId = '';
  @type('string') trackId = '';
  @type('uint8') laps = 3;
  @type('uint8') checkpointCount = 0;
  @type('float64') countdownEndsAt = 0;
  @type('float64') raceStartedAt = 0;
  @type('float64') forceStartAt = 0;
  @type({ map: PlayerState }) players = new MapSchema<PlayerState>();
}
