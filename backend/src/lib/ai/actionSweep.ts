import { logger } from '../../config/logger';
import { AiActionModel } from '../../models/aiAction.model';

/**
 * Closes the cards nobody came back to, so the rows agree with what every read
 * already reports. A read treats a pending card past its expiry as expired;
 * this writes that down.
 */

const SWEEP_MS = 60_000;

export function startActionSweep(): void {
  const timer = setInterval(async () => {
    try {
      const expired = await AiActionModel.expireStale();
      if (expired > 0) logger.info({ expired }, 'expired the cards nobody decided');
    } catch (err) {
      logger.warn({ err }, 'the action sweep failed');
    }
  }, SWEEP_MS);
  // A pending timer must not keep a test process alive.
  timer.unref?.();
}
