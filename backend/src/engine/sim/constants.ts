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
