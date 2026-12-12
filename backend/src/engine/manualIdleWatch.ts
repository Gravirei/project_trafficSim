import { simServer } from './simServer';
import { alertEngine } from './alertEngine';
import { executeCommand } from '../lib/commands/service';
import { InboxModel } from '../models/inbox.model';
import { MANUAL_IDLE_REVERT_MIN, MANUAL_IDLE_WARN_MIN } from '../config/manualIdle';
import { text } from '../lib/i18n/text';
import { KEYS } from '../lib/i18n/keys/inbox';
import { logger } from '../config/logger';

/**
 * A junction left in manual mode.
 *
 * Manual mode is the operator holding a phase, and the starvation watchdog does
 * not run while it is held — so a junction nobody is watching serves one
 * approach for as long as it is forgotten. This watch is the other half of
 * that: it warns once, and then hands the junction back to adaptive control
 * through the same command path an operator would use, so the current green
 * still clears through yellow and all-red and the change is audited.
 *
 * Any operator command restarts the clock, and the alert resolves by itself
 * once the junction is attended again.
 */

const CHECK_EVERY_MS = 30_000;

export class ManualIdleWatch {
  private timer: NodeJS.Timeout | null = null;

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check(), CHECK_EVERY_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async check(now: number = Date.now()): Promise<void> {
    for (const id of simServer.manualIdleJunctions()) {
      const idle = simServer.manualIdleMinutes(id, now);
      if (idle === null) continue;
      try {
        if (idle >= MANUAL_IDLE_REVERT_MIN) await this.revert(id);
        else if (idle >= MANUAL_IDLE_WARN_MIN) await this.warn(id, idle);
        else await this.clear(id);
      } catch (err) {
        logger.error({ err, junctionId: id }, 'manual idle check failed');
      }
    }
  }

  /** The inbox item, for an administrator and for the junction's maintainers. */
  private async warn(id: string, idle: number): Promise<void> {
    const code = simServer.junctionCode(id);
    if (!code) return;
    const minutes = Math.round(idle);
    const title = `${code} left in manual mode`;
    const analysis = `No operator command for ${minutes} min. The junction reverts to adaptive control after ${MANUAL_IDLE_REVERT_MIN} min without one.`;
    await InboxModel.upsertIncident({
      key: `manual_idle:${id}`,
      kind: 'manual_idle',
      title,
      titleI18n: text(KEYS.manualIdle.title, title, { code }),
      severity: 'warning',
      rules: ['manual_idle'],
      junctionIds: [id],
      analysis,
      analysisI18n: text(KEYS.manualIdle.analysis, analysis, {
        minutes,
        revert: MANUAL_IDLE_REVERT_MIN,
      }),
      confidence: 1,
    });
  }

  /** An operator is back: the warning has nothing left to say. */
  private async clear(id: string): Promise<void> {
    await InboxModel.closeIncidentByKey(`manual_idle:${id}`);
    await alertEngine.resolve(id, 'manual_idle');
  }

  private async revert(id: string): Promise<void> {
    const result = await executeCommand({
      actorId: null,
      actorRole: null,
      junctionId: id,
      action: 'setMode',
      command: { kind: 'setMode', mode: 'actuated' },
      via: 'system: manual timeout',
    });
    if (!result.ok) {
      logger.warn({ junctionId: id, reason: result.reason }, 'manual timeout could not revert');
      return;
    }
    await this.clear(id);
  }
}

export const manualIdleWatch = new ManualIdleWatch();
