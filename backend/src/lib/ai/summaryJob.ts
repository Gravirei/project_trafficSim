import { logger } from '../../config/logger';
import { addDays, dhakaDay, fillDay } from './summary';

/**
 * The nightly fill of yesterday's summary rows, at ten past midnight in
 * Rajshahi. Today is never stored: it is computed live when it is asked for.
 */

const DHAKA_OFFSET_MS = 6 * 3_600_000;
const RUN_AT_MINUTES = 10;

/** Milliseconds until the next ten past midnight, Dhaka time. */
export function msUntilNextRun(now: Date): number {
  const dhaka = new Date(now.getTime() + DHAKA_OFFSET_MS);
  const next = new Date(dhaka);
  next.setUTCHours(0, RUN_AT_MINUTES, 0, 0);
  if (next.getTime() <= dhaka.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next.getTime() - dhaka.getTime();
}

export function startSummaryJob(): void {
  const schedule = (): void => {
    const timer = setTimeout(async () => {
      try {
        const yesterday = addDays(dhakaDay(new Date()), -1);
        const junctions = await fillDay(yesterday);
        logger.info({ day: yesterday, junctions }, 'daily summary written');
      } catch (err) {
        logger.warn({ err }, 'the nightly summary failed');
      }
      schedule();
    }, msUntilNextRun(new Date()));
    // A pending timer must not keep a test process alive.
    timer.unref?.();
  };
  schedule();
}
