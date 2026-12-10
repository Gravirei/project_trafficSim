/**
 * Turns the simulator's cumulative counters into a per-interval reading.
 *
 * `served` and `waitSum` only ever grow, so the only thing a snapshot can say
 * on its own is "since the simulator started". Subtracting the previous
 * snapshot of the same junction gives the interval that actually happened.
 */

export interface CounterSample {
  served: number;
  waitSum: number;
}

export interface WindowedDelta {
  servedDelta: number | null;
  waitInterval: number | null;
}

const NOTHING: WindowedDelta = { servedDelta: null, waitInterval: null };

/**
 * The interval between two readings of the cumulative counters.
 *
 * Both values are null on the first reading after a start and whenever a
 * counter went backwards, which is what a restart looks like from here.
 * `waitInterval` is null when nothing was served in the interval, because
 * there is no vehicle to have waited.
 */
export function windowedDelta(prev: CounterSample | null, cur: CounterSample): WindowedDelta {
  if (!prev) return NOTHING;
  if (cur.served < prev.served || cur.waitSum < prev.waitSum) return NOTHING;

  const servedDelta = cur.served - prev.served;
  if (servedDelta === 0) return { servedDelta: 0, waitInterval: null };

  const waitInterval = (cur.waitSum - prev.waitSum) / servedDelta;
  return { servedDelta, waitInterval: Math.round(waitInterval * 100) / 100 };
}
