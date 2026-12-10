import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { InboxModel } from '../models/inbox.model';
import { InboxDetailModel, InboxListModel, FOLDERS } from '../models/inboxList.model';
import { AiModel } from '../models/ai.model';
import { AuditModel } from '../models/audit.model';
import { alertEngine } from '../engine/alertEngine';
import { simServer } from '../engine/simServer';
import { executeCommand } from './commands.routes';
import { safetyCheck, writeBriefing } from '../lib/ai/analysers/runner';
import { revertApplied } from '../lib/ai/revert';
import { canControlJunction, controllableJunctionIds } from '../lib/access';
import type { Role } from '../models/user.model';
import { authenticate, authorize, requireUsableAccount } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler, AppError } from '../lib/errors';

const router = Router();

router.use(authenticate, requireUsableAccount);

const idParam = z.object({ id: z.coerce.number().int().positive() });
const reasonSchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();

const listSchema = z.object({
  folder: z.enum(FOLDERS as unknown as [string, ...string[]]).default('need'),
  q: z.string().max(120).optional(),
  cursor: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(60),
});

/**
 * What the shell and the bot badge show: how many suggestions are waiting for
 * this account, the totals and unread counts of every folder, and the newest
 * waiting suggestion so a nudge can link straight to it.
 */
router.get(
  '/counts',
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const junctionIds = await controllableJunctionIds(user.id, user.role);
    res.json({ data: await InboxListModel.counts(junctionIds, user.id) });
  })
);

/** The merged list, one folder at a time. */
router.get(
  '/',
  validate({ query: listSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const { folder, q, cursor, limit } = req.query as unknown as z.infer<typeof listSchema>;
    const [junctionIds, read] = await Promise.all([
      controllableJunctionIds(user.id, user.role),
      InboxModel.readSet(user.id),
    ]);
    const result = await InboxListModel.list({
      junctionIds,
      folder: folder as (typeof FOLDERS)[number],
      query: q ?? '',
      cursor,
      limit,
      read,
    });
    res.json({ data: result, meta: { folder, cursor, limit } });
  })
);

const itemParam = z.object({
  kind: z.enum(['suggestion', 'incident', 'alert', 'decision', 'briefing']),
  id: z.string().regex(/^\d{1,18}$/),
});

/** One item, for the reading pane. */
router.get(
  '/item/:kind/:id',
  validate({ params: itemParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { kind, id } = req.params as z.infer<typeof itemParam>;
    const user = req.user!;
    const junctionIds = await controllableJunctionIds(user.id, user.role);
    const detail = await InboxDetailModel.get(kind, id, junctionIds, user.id);
    if (!detail) throw new AppError(404, 'Item not found', 'NOT_FOUND');
    res.json({ data: detail });
  })
);

const readAllSchema = z
  .object({
    ids: z
      .array(z.string().regex(/^(suggestion|incident|alert|decision|briefing):\d{1,18}$/))
      .max(200),
  })
  .strict();

router.post(
  '/read-all',
  validate({ body: readAllSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { ids } = req.body as z.infer<typeof readAllSchema>;
    const entries = ids.map((id) => {
      const [kind, numericId] = id.split(':');
      return { kind: kind as 'suggestion', id: numericId };
    });
    res.json({ data: { marked: await InboxListModel.markManyRead(req.user!.id, entries) } });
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

  // A green wave is offsets for a corridor, and applying offsets needs
  // coordinated control in the controller. This build has the analysis and not
  // that, so an approval says so rather than pretending to have applied it.
  if (action.wave !== undefined) {
    return {
      ok: false,
      reason:
        'Applying a green wave needs coordinated control in the controller, which this build does not have. The plan is here to review.',
    };
  }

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
    const before = simServer.snapshot(junctionId)?.mode ?? null;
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
    // A mode change is undone the same way a timing change is, so it is
    // recorded with what it replaced.
    await AiModel.recordApplied({
      junctionId,
      param: 'mode',
      before,
      after: action.mode,
      decisionId,
      suggestionId: suggestion.id,
    });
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

    await AuditModel.append({
      actorId: user.id,
      actorRole: user.role,
      junctionId: suggestion.junction_ids[0] ?? null,
      action: 'ai.suggestion.snoozed',
      after: { suggestionId: suggestion.id, minutes: 60 },
    });

    res.json({ data: await InboxModel.snoozeSuggestion(suggestion.id, user.id) });
  })
);

/** Puts back what one AI decision applied, when it is still in place. */
router.post(
  '/decisions/:id/undo',
  authorize('ADMIN'),
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const user = req.user!;
    const rows = await AiModel.appliedForDecision(String(id));
    if (rows.length === 0) {
      throw new AppError(409, 'Nothing this decision applied is still in place', 'CONFLICT');
    }

    const reverted = await revertApplied(rows, user, `undo:decision:${id}`);
    await AuditModel.append({
      actorId: user.id,
      actorRole: user.role,
      junctionId: rows[0].junction_id,
      action: 'ai.decision.undone',
      after: { decisionId: id, reverted },
    });

    res.json({ data: { reverted } });
  })
);

const workOrderSchema = z
  .object({
    assigneeTeam: z.string().trim().min(2).max(80),
    text: z.string().trim().min(10).max(2000),
  })
  .strict();

/**
 * Turns an incident's draft into a work order in the inbox. It creates no work
 * order anywhere else: a person sends it.
 */
router.post(
  '/incidents/:id/work-order',
  authorize('ADMIN'),
  validate({ params: idParam, body: workOrderSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const { assigneeTeam, text } = req.body as z.infer<typeof workOrderSchema>;
    const incident = await InboxModel.getIncident(String(id));
    if (!incident) throw new AppError(404, 'Incident not found', 'NOT_FOUND');

    const suggestion = await InboxModel.upsertSuggestion({
      key: `wo:${incident.id}`,
      kind: 'wo',
      junctionIds: incident.junction_ids,
      title: `Work order: ${incident.title}`,
      why: [`From incident “${incident.title}”`],
      action: { assigneeTeam, text },
      test: null,
      testReason: 'a work order is not a signal change, so there is nothing to simulate',
      safety: {
        ok: true,
        text: 'A draft work order changes no signal timing; it is text for a person to send.',
      },
      confidence: 1,
      risk: 'low',
      source: 'incident',
      expiresAt: null,
    });

    await AuditModel.append({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      junctionId: incident.junction_ids[0] ?? null,
      action: 'ai.workorder.drafted',
      after: { incidentId: incident.id, suggestionId: suggestion.id, assigneeTeam },
    });

    res.json({ data: suggestion });
  })
);

/** Writes a fresh briefing for the last eight hours, on demand. */
router.post(
  '/briefings',
  authorize('ADMIN'),
  asyncHandler(async (req: Request, res: Response) => {
    const written = await writeBriefing(new Date());
    if (!written) {
      throw new AppError(409, 'Briefings are turned off in AI control', 'CONFLICT');
    }
    res.json({ data: { written } });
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
    const reverted = await revertApplied(rows, user, `undo:${suggestion.id}`);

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
