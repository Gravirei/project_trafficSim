import { simServer } from '../../engine/simServer';
import { AuditModel } from '../../models/audit.model';
import { UserModel } from '../../models/user.model';
import { lockRefusal, touchLock } from '../controlLock';
import { permissionRefusal } from '../maintainers/permissions';
import { aiModeRefusal } from '../ai/guard';
import type { ValidatedCommand } from '../simCommand';
import { notifyTimingChange, actorName } from '../timing/notify';
import { JunctionModel } from '../../models/junction.model';

/**
 * One command, whoever asked for it.
 *
 * An operator over REST, the desk over the socket, an approved suggestion from
 * the Agent inbox and an approved action from the assistant all come through
 * here, so an AI proposal gets no shortcut a person's command would not get.
 */

export interface CommandEntry {
  actorId: number | null;
  actorRole: string | null;
  junctionId: string;
  action: string;
  command: ValidatedCommand;
  /** Written to the audit entry so an approval is traceable to what approved it. */
  via?: string;
  /** The action the approval came from, for the audit trail. */
  aiActionId?: string;
  /** Why the person made the change, kept with the audit entry. */
  reason?: string;
  /** The chat the change was approved in, when it came from the assistant. */
  conversationId?: string;
}

export async function executeCommand(
  entry: CommandEntry
): Promise<{ ok: true; status: unknown } | { ok: false; reason: string; status: number }> {
  const id = entry.junctionId;
  if (!simServer.has(id)) return { ok: false, reason: 'junction not found', status: 404 };

  // What the command needs, and whether this account has it. An administrator
  // passes; a maintainer is checked against the permissions they hold, which
  // is the same check the socket path makes.
  if (entry.actorId !== null && entry.actorRole !== 'ADMIN') {
    const held = await UserModel.permissions(entry.actorId);
    const denied = permissionRefusal(entry.actorRole ?? '', held, entry.command);
    if (denied) {
      await AuditModel.append({
        actorId: entry.actorId,
        actorRole: entry.actorRole,
        junctionId: id,
        action: 'command.refused',
        after: {
          reason: denied,
          wanted: entry.command.kind,
          via: entry.via,
          ...(entry.aiActionId ? { aiActionId: entry.aiActionId } : {}),
        },
      });
      return { ok: false, reason: denied, status: 403 };
    }
  }

  // The lock is shared with the socket layer, so this cannot sidestep a
  // control lock held by someone watching the desk.
  const refusal =
    entry.actorId === null ? null : lockRefusal(id, entry.actorId, entry.actorRole ?? '');
  if (refusal) {
    await AuditModel.append({
      actorId: entry.actorId,
      actorRole: entry.actorRole,
      junctionId: id,
      action: 'command.refused',
      after: { reason: refusal, via: entry.via },
    });
    return { ok: false, reason: refusal, status: 409 };
  }

  const before = simServer.snapshot(id);
  const planBefore = simServer.plan(id);
  const result = await simServer.apply(id, entry.command);

  if (!result.ok) return { ok: false, reason: result.reason, status: 400 };

  if (entry.actorId !== null) touchLock(id, entry.actorId);
  await AuditModel.append({
    actorId: entry.actorId,
    actorRole: entry.actorRole,
    junctionId: id,
    action: `command.${entry.action}`,
    // The plan a timing change replaced goes in with it, so the console can
    // show what moved and offer to put it back.
    before: before && {
      mode: before.mode,
      phase: before.phase,
      interval: before.interval,
      ...(entry.command.kind === 'setTiming' && planBefore ? { plan: planBefore } : {}),
    },
    after: {
      ...(result.status as object),
      via: entry.via,
      ...(entry.aiActionId ? { aiActionId: entry.aiActionId } : {}),
      ...(entry.conversationId ? { conversationId: entry.conversationId } : {}),
      ...(entry.reason ? { reason: entry.reason } : {}),
    },
  });

  // A maintainer who changes a timing plan tells the administrators: the
  // notice carries the diff, the reason and the plan it replaced.
  if (entry.command.kind === 'setTiming' && entry.actorId !== null && entry.actorRole !== 'ADMIN') {
    const after = simServer.stagedPlan(id);
    const junction = await JunctionModel.getById(id);
    if (planBefore && after) {
      await notifyTimingChange({
        junctionId: id,
        junctionCode: junction?.code ?? id,
        actorId: entry.actorId,
        actorName: await actorName(entry.actorId),
        before: planBefore,
        after,
        ...(entry.reason ? { reason: entry.reason } : {}),
        ...(entry.via ? { via: entry.via } : {}),
      });
    }
  }

  return { ok: true, status: result.status };
}

export { aiModeRefusal };
