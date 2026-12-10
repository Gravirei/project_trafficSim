import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { simServer } from '../engine/simServer';
import { AuditModel } from '../models/audit.model';
import { lockRefusal, touchLock } from '../lib/controlLock';
import { permissionRefusal } from '../lib/maintainers/permissions';
import { UserModel } from '../models/user.model';
import type { ValidatedCommand } from '../lib/simCommand';
import { aiModeRefusal } from '../lib/ai/guard';
import { requireJunctionControl } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';

const router = Router();

const idParamSchema = z.object({ id: z.string().min(1).max(32) });

const setModeSchema = z.object({ mode: z.enum(['fixed', 'actuated', 'manual', 'ai']) }).strict();
const preemptSchema = z.object({ leg: z.number().int().min(0).max(15) }).strict();
const pedCallSchema = z.object({ side: z.number().int().min(0).max(15) }).strict();
const forcePhaseSchema = z.object({ phase: z.number().int().min(0).max(15) }).strict();

export { idParamSchema, setModeSchema, preemptSchema, pedCallSchema, forcePhaseSchema };

/**
 * Applies one command with the same checks and the same audit trail whoever
 * asked for it — an operator over REST, the desk over the socket, or an
 * approved suggestion from the Agent inbox. That shared path is what stops an
 * AI proposal getting a shortcut a person's command would not get.
 */
export async function executeCommand(entry: {
  actorId: number | null;
  actorRole: string | null;
  junctionId: string;
  action: string;
  command: ValidatedCommand;
  /** Written to the audit entry so an approval is traceable to its suggestion. */
  via?: string;
}): Promise<{ ok: true; status: unknown } | { ok: false; reason: string; status: number }> {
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
        after: { reason: denied, wanted: entry.command.kind, via: entry.via },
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
  const result = simServer.apply(id, entry.command);

  if (!result.ok) return { ok: false, reason: result.reason, status: 400 };

  if (entry.actorId !== null) touchLock(id, entry.actorId);
  await AuditModel.append({
    actorId: entry.actorId,
    actorRole: entry.actorRole,
    junctionId: id,
    action: `command.${entry.action}`,
    before: before && { mode: before.mode, phase: before.phase, interval: before.interval },
    after: { ...(result.status as object), via: entry.via },
  });

  return { ok: true, status: result.status };
}

/**
 * REST access to the same commands the desk sends over the socket. The socket
 * is the interactive path; this exists so a junction can be driven by a script
 * or an external system without speaking the socket protocol.
 */
async function applyAndAudit(
  req: Request,
  res: Response,
  id: string,
  action: string,
  command: ValidatedCommand
): Promise<void> {
  const user = req.user!;
  const result = await executeCommand({
    actorId: user.id,
    actorRole: user.role,
    junctionId: id,
    action,
    command,
  });
  if (!result.ok) {
    res.status(result.status).json({ ok: false, reason: result.reason });
    return;
  }
  res.json({ ok: true, status: result.status });
}

router.post(
  '/:id/reset',
  requireJunctionControl,
  validate({ params: idParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    await applyAndAudit(req, res, id, 'reset', { kind: 'reset' });
  })
);

router.post(
  '/:id/set-mode',
  requireJunctionControl,
  validate({ params: idParamSchema, body: setModeSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const body = req.body as z.infer<typeof setModeSchema>;

    const refusal = await aiModeRefusal(id, body.mode);
    if (refusal) {
      await AuditModel.append({
        actorId: req.user!.id,
        actorRole: req.user!.role,
        junctionId: id,
        action: 'command.refused',
        after: { reason: refusal },
      });
      res.status(409).json({ ok: false, reason: refusal });
      return;
    }

    await applyAndAudit(req, res, id, 'setMode', { kind: 'setMode', mode: body.mode });
  })
);

router.post(
  '/:id/preempt',
  requireJunctionControl,
  validate({ params: idParamSchema, body: preemptSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const body = req.body as z.infer<typeof preemptSchema>;
    await applyAndAudit(req, res, id, 'preempt', { kind: 'preempt', leg: body.leg });
  })
);

router.post(
  '/:id/ped-call',
  requireJunctionControl,
  validate({ params: idParamSchema, body: pedCallSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const body = req.body as z.infer<typeof pedCallSchema>;
    await applyAndAudit(req, res, id, 'pedCall', { kind: 'pedCall', side: body.side });
  })
);

router.post(
  '/:id/force-phase',
  requireJunctionControl,
  validate({ params: idParamSchema, body: forcePhaseSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const body = req.body as z.infer<typeof forcePhaseSchema>;
    await applyAndAudit(req, res, id, 'forcePhase', { kind: 'forcePhase', phase: body.phase });
  })
);

export default router;
