/**
 * Simulation constants.
 *
 * Ported from the client engine. Junction definitions are deliberately absent:
 * the server loads them from `junction_def`, so adding a junction is a data
 * change rather than a code change.
 */

import { RAD } from './helpers';

export { RAD };

/** Logical world units for the simulation canvas. */
export const SP = 510;
export const SZ = 900;

/** Vehicle colour palette. */
export const PALETTE = [
  '#cdd2d6',
  '#aeb4ba',
  '#7c828a',
  '#3c4148',
  '#8f3b3b',
  '#33523f',
  '#2f4a63',
  '#dad7cf',
  '#5d4668',
  '#27343d',
];

/** Truck colour palette. */
export const TRUCKC = ['#8e9299', '#5d6167', '#7a6a53', '#a8a396', '#4a4e55'];

/** Default timing plan, used when a junction has no `phase_durations` row. */
export const DEFAULT_DURATIONS = {
  thru: 14,
  left: 7,
  yellow: 3,
  allred: 2,
  truck: 12,
};

/** Default per-approach demand in vehicles per minute. */
export const DEFAULT_DEMAND = [40, 35, 45, 30];

/**
 * Vehicle mix. Sizes are the demo's, scaled from its 480-unit scene to the
 * 900-unit world. `share` is the probability a spawned vehicle is of this type;
 * the emergency vehicle is never spawned at random, only by preemption.
 */
export const VEHICLE_SPECS = {
  car: { len: 30, w: 14, share: 0.46, accel: 55, des: 55, colors: PALETTE },
  cng: { len: 21, w: 13, share: 0.3, accel: 45, des: 48, colors: ['#3fbf6a'] },
  bus: { len: 68, w: 17, share: 0.1, accel: 32, des: 42, colors: ['#e9b949'] },
  truck: { len: 47, w: 16, share: 0.08, accel: 36, des: 44, colors: TRUCKC },
  bike: { len: 14, w: 6, share: 0.06, accel: 70, des: 62, colors: PALETTE },
  EV: { len: 34, w: 15, share: 0, accel: 75, des: 88, colors: ['#f2efe8'] },
} as const;

/** Order the spawn shares are drawn in. */
export const SPAWN_ORDER = ['car', 'cng', 'bus', 'truck', 'bike'] as const;

/** Bumper-to-bumper distance a follower keeps from the vehicle ahead. */
export const FOLLOW_GAP = 5 * (900 / 480);

/** Minimum clear distance behind the last vehicle in a lane before one may enter. */
export const SPAWN_SPACING = 7 * (900 / 480);
