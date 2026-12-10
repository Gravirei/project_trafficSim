/**
 * Expected load: an estimate for guidance, never a gate.
 *
 * Split phasing serves one approach at a time, and a lane discharges about
 * 0.8 vehicles a second. Each approach costs roughly 7 s of lost time — start-up
 * and clearance — out of a nominal 90 s cycle, so the more approaches a
 * junction has, the less of the cycle is spent discharging.
 *
 * The numbers are deliberately rough. They exist so an operator can see
 * "this demand is near what the junction can carry" before spending a run on
 * it; they must not stop a run.
 */

/** Vehicles per second for one unit of demand; demand is vehicles per minute. */
export const ARRIVALS_PER_DEMAND_UNIT = 1 / 150;
/** Vehicles a second a single lane discharges at saturation. */
export const LANE_DISCHARGE = 0.8;
/** Seconds of lost time per approach. */
export const LOST_TIME_PER_APPROACH_S = 7;
/** The nominal cycle the lost time is measured against. */
export const NOMINAL_CYCLE_S = 90;
/** Above this share of capacity, queues stop clearing within a cycle. */
export const PRACTICAL_LIMIT = 0.85;

export interface ExpectedLoad {
  /** Vehicles per second arriving at the junction in total. */
  arrivals: number;
  /** Vehicles per second the junction can discharge. */
  capacity: number;
  /** arrivals ÷ capacity. Above 1 the queues never clear. */
  load: number;
  band: 'ok' | 'near' | 'over';
  note: string;
}

export function expectedLoad(demand: number[]): ExpectedLoad {
  const arrivals = demand.reduce((sum, d) => sum + d * ARRIVALS_PER_DEMAND_UNIT, 0);
  const capacity =
    LANE_DISCHARGE * (1 - (demand.length * LOST_TIME_PER_APPROACH_S) / NOMINAL_CYCLE_S);
  const load = capacity > 0 ? arrivals / capacity : Number.POSITIVE_INFINITY;

  if (load > 1) {
    return {
      arrivals,
      capacity,
      load,
      band: 'over',
      note: 'Over capacity: queues will grow under any controller. Results compare how fast they grow.',
    };
  }
  if (load > PRACTICAL_LIMIT) {
    return {
      arrivals,
      capacity,
      load,
      band: 'near',
      note: 'Near capacity: expect long queues and a clear difference between modes.',
    };
  }
  return {
    arrivals,
    capacity,
    load,
    band: 'ok',
    note: `${Math.round(arrivals * 3600)} veh/h in total; within what this junction can carry.`,
  };
}
