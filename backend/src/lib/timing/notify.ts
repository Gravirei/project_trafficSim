import { InboxModel } from '../../models/inbox.model';
import { UserModel } from '../../models/user.model';
import { text } from '../i18n/text';
import { KEYS } from '../i18n/keys/inbox';
import type { TimingPlan } from '../../engine/sim/types';

/**
 * Telling the administrators that a maintainer changed a timing plan.
 *
 * The notice carries who did it, what changed, why, and the plan it replaced,
 * so an administrator who reads it can put the previous plan back with one
 * press. It follows the manual-idle pattern: an incident on the junction, which
 * an administrator and that junction's maintainers both see.
 */

export interface TimingChangeNotice {
  junctionId: string;
  junctionCode: string;
  actorId: number;
  actorName: string;
  before: TimingPlan;
  after: TimingPlan;
  reason?: string;
  /** Where the change came from, e.g. `suggestion:12` when an AI request was approved. */
  via?: string;
}

/** "P2 fixed green 14 → 20 s", one line per value that moved. */
export function describeChange(before: TimingPlan, after: TimingPlan): string[] {
  const lines: string[] = [];
  if (before.yellow !== after.yellow) lines.push(`Yellow ${before.yellow} → ${after.yellow} s`);
  if (before.allred !== after.allred) lines.push(`All-red ${before.allred} → ${after.allred} s`);
  after.greens.forEach((green, idx) => {
    const label = `P${idx + 1}`;
    if (before.greens[idx] !== green) {
      lines.push(`${label} fixed green ${before.greens[idx]} → ${green} s`);
    }
    if (before.minGreens[idx] !== after.minGreens[idx]) {
      lines.push(`${label} shortest green ${before.minGreens[idx]} → ${after.minGreens[idx]} s`);
    }
    if (before.maxGreens[idx] !== after.maxGreens[idx]) {
      lines.push(`${label} longest green ${before.maxGreens[idx]} → ${after.maxGreens[idx]} s`);
    }
  });
  return lines;
}

export async function notifyTimingChange(notice: TimingChangeNotice): Promise<void> {
  const lines = describeChange(notice.before, notice.after);
  if (lines.length === 0) return;

  const title = `${notice.actorName} changed the timing plan at ${notice.junctionCode}`;
  const analysis = `${lines.join('; ')}.${notice.reason ? ` Reason: "${notice.reason}".` : ''}`;

  await InboxModel.upsertIncident({
    key: `timing_changed:${notice.junctionId}:${Date.now()}`,
    kind: 'timing_changed',
    title,
    titleI18n: text(KEYS.changed.title, title, {
      name: notice.actorName,
      code: notice.junctionCode,
    }),
    severity: 'info',
    rules: [],
    junctionIds: [notice.junctionId],
    analysis,
    analysisI18n: text(KEYS.changed.analysis, analysis, {
      name: notice.actorName,
      code: notice.junctionCode,
      changes: lines.join('; '),
    }),
    confidence: 1,
    steps: {
      actor: notice.actorName,
      actorId: notice.actorId,
      reason: notice.reason ?? null,
      via: notice.via ?? null,
      changes: lines,
      previous: {
        yellow: notice.before.yellow,
        allred: notice.before.allred,
        phases: notice.before.greens.map((green, idx) => ({
          idx,
          green,
          minGreen: notice.before.minGreens[idx],
          maxGreen: notice.before.maxGreens[idx],
        })),
      },
    },
  });
}

/** The name to put on the notice, for an account id. */
export async function actorName(actorId: number): Promise<string> {
  const user = await UserModel.findById(actorId);
  return user?.full_name ?? user?.username ?? 'A maintainer';
}
