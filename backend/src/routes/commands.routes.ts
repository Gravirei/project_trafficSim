import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { simServer } from '../engine/simServer';
import { AuditModel } from '../models/audit.model';
import { lockRefusal, touchLock } from '../lib/controlLock';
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
  if (!simServer.has(id)) {
    res.status(404).json({ ok: false, reason: 'junction not found' });
    return;
  }

  // The lock is shared with the socket layer, so a REST call cannot sidestep a
  // control lock held by someone watching the desk.
  const user = req.user!;
  const refusal = lockRefusal(id, user.id, user.role);
  if (refusal) {
    await AuditModel.append({
      actorId: user.id,
      actorRole: user.role,
      junctionId: id,
      action: 'command.refused',
      after: { reason: refusal },
    });
    res.status(409).json({ ok: false, reason: refusal });
    return;
  }

  const before = simServer.snapshot(id);
  const result = simServer.apply(id, command);

  if (!result.ok) {
    res.status(400).json({ ok: false, reason: result.reason });
    return;
  }

  touchLock(id, user.id);
  await AuditModel.append({
    actorId: user.id,
    actorRole: user.role,
    junctionId: id,
    action: `command.${action}`,
    before: before && { mode: before.mode, phase: before.phase, interval: before.interval },
    after: result.status,
  });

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
