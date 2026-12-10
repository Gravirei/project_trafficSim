import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { InboxModel } from '../models/inbox.model';
import { AiModel } from '../models/ai.model';
import { AuditModel } from '../models/audit.model';
import { alertEngine } from '../engine/alertEngine';
import { simServer } from '../engine/simServer';
import { executeCommand } from './commands.routes';
import { safetyCheck } from '../lib/ai/analysers/runner';
import { canControlJunction, controllableJunctionIds } from '../lib/access';
import type { Role } from '../models/user.model';
import { authenticate, authorize, requireUsableAccount } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler, AppError } from '../lib/errors';

const router = Router();

router.use(authenticate, requireUsableAccount);

const idParam = z.object({ id: z.coerce.number().int().positive() });
const reasonSchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();

/**
 * What the shell and the bot badge show: how many suggestions are waiting for
 * this account, and the newest of them so a nudge can link straight to it.
 */
router.get(
  '/counts',
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const junctionIds = await controllableJunctionIds(user.id, user.role);
    const [needsYou, next] = await Promise.all([
      InboxModel.countPending(junctionIds),
      InboxModel.newestPending(junctionIds),
    ]);
    res.json({ data: { needsYou, next } });
  })
);

/** A suggestion may be undone for this long after it was applied. */
const UNDO_WINDOW_MS = 24 * 3_600_000;

/**
 * Applies a suggestion's action through the same path a person's command
 * takes, re-checking safety and scope at the moment it is applied rather than
 * trusting whatever was checked when the suggestion was written.
 */
async function applyAction(
  suggestion: Awaited<ReturnType<typeof InboxModel.getSuggestion>>,
  actor: { id: number; role: Role },
  decisionId: string
): Promise<{ ok: true; applied: Record<string, unknown> } | { ok: false; reason: string }> {
  if (!suggestion) return { ok: false, reason: 'suggestion not found' };
  const action = suggestion.action;
  const junctionId = suggestion.junction_ids[0];
  const applied: Record<string, unknown> = {};

  const config = await AiModel.getPublicConfig();
  if (!config) return { ok: false, reason: 'the agent is not configured' };
  const safety = safetyCheck(action, config.limits);
  if (!safety.ok) return { ok: false, reason: safety.text };

  // An alert-rule change touches no junction at all.
  if (typeof action.rule === 'string' && typeof action.debounceS === 'number') {
    await alertEngine.setDebounce(action.rule, action.debounceS);
    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'ai.rule',
      after: { rule: action.rule, debounceS: action.debounceS, suggestionId: suggestion.id },
    });
    return { ok: true, applied: { rule: action.rule, debounceS: action.debounceS } };
  }

  if (!junctionId) return { ok: false, reason: 'the suggestion names no junction' };
  if (!(await canControlJunction(actor.id, actor.role, junctionId))) {
    return { ok: false, reason: 'You are not assigned to this junction' };
  }

  if (typeof action.mode === 'string') {
    const result = await executeCommand({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId,
      action: 'setMode',
      command: { kind: 'setMode', mode: action.mode as 'fixed' | 'actuated' | 'manual' | 'ai' },
      via: `suggestion:${suggestion.id}`,
    });
    if (!result.ok) return { ok: false, reason: result.reason };
    applied.mode = action.mode;
  }

  const timing: Record<string, number> = {};
  for (const key of ['thru', 'left'] as const) {
    if (typeof action[key] === 'number') timing[key] = action[key] as number;
  }
  if (Object.keys(timing).length > 0) {
    const before = simServer.snapshot(junctionId);
    const result = await executeCommand({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId,
      action: 'setTiming',
      command: { kind: 'setTiming', ...timing },
      via: `suggestion:${suggestion.id}`,
    });
    if (!result.ok) return { ok: false, reason: result.reason };
    for (const [param, value] of Object.entries(timing)) {
      applied[param] = value;
      await AiModel.recordApplied({
        junctionId,
        param,
        before: before && (before as unknown as Record<string, unknown>)[param],
        after: value,
        decisionId,
        suggestionId: suggestion.id,
      });
    }
  }

  for (const param of ['minGreen', 'maxGreen'] as const) {
    const value = action[param];
    if (typeof value !== 'number') continue;
    const current = simServer.greenBounds(junctionId)?.[param] ?? null;
    if (!simServer.setControllerParam(junctionId, param, value)) {
      return { ok: false, reason: 'junction not found' };
    }
    applied[param] = value;
    await AiModel.recordApplied({
      junctionId,
      param,
      before: current,
      after: value,
      decisionId,
      suggestionId: suggestion.id,
    });
  }

  return { ok: true, applied };
}

router.post(
  '/suggestions/:id/approve',
  authorize('ADMIN'),
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const user = req.user!;
    const suggestion = await InboxModel.getSuggestion(String(id));
    if (!suggestion) throw new AppError(404, 'Suggestion not found', 'NOT_FOUND');
    if (suggestion.status !== 'pending' && suggestion.status !== 'snoozed') {
      throw new AppError(409, `This suggestion is already ${suggestion.status}`, 'CONFLICT');
    }

    const decisionId = await AiModel.recordDecision({
      junctionId: suggestion.junction_ids[0] ?? null,
      inputState: { suggestion: suggestion.id, action: suggestion.action },
      proposed: suggestion.action,
      applied: {},
      accepted: true,
      reasoning: suggestion.why.join(' '),
      costUsd: 0,
    });

    const result = await applyAction(suggestion, user, decisionId);
    if (!result.ok) {
      await InboxModel.decideSuggestion(suggestion.id, 'pending', null, result.reason);
      res.status(409).json({ error: result.reason });
      return;
    }

    await AiModel.setDecisionApplied(decisionId, result.applied);
    const decided = await InboxModel.decideSuggestion(suggestion.id, 'applied', user.id, null);
    res.json({ data: decided, applied: result.applied });
  })
);

router.post(
  '/suggestions/:id/reject',
  authorize('ADMIN'),
  validate({ params: idParam, body: reasonSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const { reason } = req.body as z.infer<typeof reasonSchema>;
    const user = req.user!;

    const suggestion = await InboxModel.getSuggestion(String(id));
    if (!suggestion) throw new AppError(404, 'Suggestion not found', 'NOT_FOUND');

    await AuditModel.append({
      actorId: user.id,
      actorRole: user.role,
      junctionId: suggestion.junction_ids[0] ?? null,
      action: 'ai.suggestion.rejected',
      after: { suggestionId: suggestion.id, reason },
    });

    res.json({
      data: await InboxModel.decideSuggestion(suggestion.id, 'rejected', user.id, reason),
    });
  })
);

router.post(
  '/suggestions/:id/snooze',
  authorize('ADMIN'),
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const user = req.user!;
    const suggestion = await InboxModel.getSuggestion(String(id));
    if (!suggestion) throw new AppError(404, 'Suggestion not found', 'NOT_FOUND');

    res.json({ data: await InboxModel.decideSuggestion(suggestion.id, 'snoozed', user.id, null) });
  })
);

router.post(
  '/suggestions/:id/undo',
  authorize('ADMIN'),
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const user = req.user!;
    const suggestion = await InboxModel.getSuggestion(String(id));
    if (!suggestion) throw new AppError(404, 'Suggestion not found', 'NOT_FOUND');
    if (suggestion.status !== 'applied') {
      throw new AppError(409, 'Only an applied suggestion can be undone', 'CONFLICT');
    }
    if (suggestion.decided_at && Date.now() - Date.parse(suggestion.decided_at) > UNDO_WINDOW_MS) {
      throw new AppError(409, 'The undo window has closed', 'CONFLICT');
    }

    const rows = await AiModel.appliedForSuggestion(suggestion.id);
    const junctionId = suggestion.junction_ids[0];

    for (const row of rows) {
      if (row.param === 'thru' || row.param === 'left') {
        await executeCommand({
          actorId: user.id,
          actorRole: user.role,
          junctionId: row.junction_id,
          action: 'setTiming',
          command: { kind: 'setTiming', [row.param]: Number(row.before) },
          via: `undo:${suggestion.id}`,
        });
      } else if (
        row.param === 'minGreen' ||
        row.param === 'maxGreen' ||
        row.param === 'preferredPhase'
      ) {
        simServer.setControllerParam(
          row.junction_id,
          row.param,
          row.before === null ? null : Number(row.before)
        );
      }
    }
    const reverted = await AiModel.markUndone(rows.map((row) => row.id));

    await AuditModel.append({
      actorId: user.id,
      actorRole: user.role,
      junctionId: junctionId ?? null,
      action: 'ai.suggestion.undone',
      after: { suggestionId: suggestion.id, reverted },
    });

    res.json({
      data: await InboxModel.decideSuggestion(suggestion.id, 'undone', user.id, null),
      reverted,
    });
  })
);

router.post(
  '/incidents/:id/close',
  authorize('ADMIN'),
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const incident = await InboxModel.getIncident(String(id));
    if (!incident) throw new AppError(404, 'Incident not found', 'NOT_FOUND');
    res.json({ data: await InboxModel.closeIncident(incident.id) });
  })
);

const readSchema = z
  .object({
    kind: z.enum(['suggestion', 'incident', 'alert', 'decision', 'briefing']),
    id: z.coerce.number().int().positive(),
  })
  .strict();

router.post(
  '/read',
  validate({ body: readSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { kind, id } = req.body as z.infer<typeof readSchema>;
    await InboxModel.markRead(req.user!.id, kind, String(id));
    res.json({ ok: true });
  })
);

export default router;
