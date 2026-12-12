import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { InboxModel, type SuggestionRow } from '../models/inbox.model';
import { InboxDetailModel, InboxListModel, FOLDERS } from '../models/inboxList.model';
import { AiModel } from '../models/ai.model';
import { UserModel } from '../models/user.model';
import { AuditModel } from '../models/audit.model';
import { alertEngine } from '../engine/alertEngine';
import { simServer } from '../engine/simServer';
import { executeCommand } from '../lib/commands/service';
import { draftWorkOrder } from '../lib/inbox/workOrder';
import { writeBriefing } from '../lib/ai/analysers/runner';
import { safetyCheck } from '../lib/ai/safety';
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

    // A suggestion this account may not approve is still readable; the panel
    // says which permission it would need.
    let approve: { allowed: boolean; reason?: string } | undefined;
    if (kind === 'suggestion') {
      const action = (detail as { data?: { action?: Record<string, unknown> } }).data?.action ?? {};
      const timingOnly = isTimingOnly(action);
      if (user.role === 'ADMIN') approve = { allowed: true };
      else if (!timingOnly) approve = { allowed: false, reason: 'administrator' };
      else {
        const held = await UserModel.permissions(user.id);
        const inZone = junctionIds === null || junctionIds.length > 0;
        approve =
          held.includes('timing') && inZone
            ? { allowed: true }
            : { allowed: false, reason: 'timing' };
      }
    }

    res.json({ data: { ...detail, ...(approve ? { approve } : {}) } });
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

  // A suggestion names the phases it changes; the greens and the limits go
  // through the command path, and an AI range through the parameter the AI
  // layer owns.
  const phases = Array.isArray(action.phases)
    ? (action.phases as Array<Record<string, unknown>>)
    : [];
  const planPhases = phases
    .filter(
      (phase) =>
        typeof phase.idx === 'number' &&
        (typeof phase.green === 'number' ||
          typeof phase.minGreen === 'number' ||
          typeof phase.maxGreen === 'number')
    )
    .map((phase) => ({
      idx: phase.idx as number,
      ...(typeof phase.green === 'number' ? { green: phase.green } : {}),
      ...(typeof phase.minGreen === 'number' ? { minGreen: phase.minGreen } : {}),
      ...(typeof phase.maxGreen === 'number' ? { maxGreen: phase.maxGreen } : {}),
    }));
  const clearance: { yellow?: number; allred?: number } = {};
  if (typeof action.yellow === 'number') clearance.yellow = action.yellow;
  if (typeof action.allred === 'number') clearance.allred = action.allred;

  if (planPhases.length > 0 || Object.keys(clearance).length > 0) {
    const before = simServer.plan(junctionId);
    const result = await executeCommand({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId,
      action: 'setTiming',
      command: {
        kind: 'setTiming',
        ...clearance,
        ...(planPhases.length > 0 ? { phases: planPhases } : {}),
      },
      via: `suggestion:${suggestion.id}`,
    });
    if (!result.ok) return { ok: false, reason: result.reason };
    for (const phase of planPhases) {
      for (const field of ['green', 'minGreen', 'maxGreen'] as const) {
        const value = phase[field];
        if (value === undefined) continue;
        applied[`${field}:${phase.idx}`] = value;
        await AiModel.recordApplied({
          junctionId,
          param: `${field}:${phase.idx}`,
          before:
            before &&
            (field === 'green'
              ? before.greens[phase.idx]
              : field === 'minGreen'
                ? before.minGreens[phase.idx]
                : before.maxGreens[phase.idx]),
          after: value,
          decisionId,
          suggestionId: suggestion.id,
        });
      }
    }
  }

  for (const phase of phases) {
    if (typeof phase.idx !== 'number') continue;
    for (const [field, param] of [
      ['aiMinGreen', 'aiMin'],
      ['aiMaxGreen', 'aiMax'],
    ] as const) {
      const value = phase[field];
      if (typeof value !== 'number') continue;
      const live = simServer.plan(junctionId);
      const current = live
        ? param === 'aiMin'
          ? live.aiMin[phase.idx]
          : live.aiMax[phase.idx]
        : null;
      const result = await simServer.setControllerParam(junctionId, param, value, phase.idx);
      if (!result.ok) return { ok: false, reason: result.reason };
      applied[`${param}:${phase.idx}`] = value;
      await AiModel.recordApplied({
        junctionId,
        param: `${param}:${phase.idx}`,
        before: current,
        after: value,
        decisionId,
        suggestionId: suggestion.id,
      });
    }
  }

  if (typeof action.preferredPhase === 'number') {
    const current = simServer.preferredPhase(junctionId);
    await simServer.setControllerParam(junctionId, 'preferredPhase', action.preferredPhase);
    applied.preferredPhase = action.preferredPhase;
    await AiModel.recordApplied({
      junctionId,
      param: 'preferredPhase',
      before: current,
      after: action.preferredPhase,
      decisionId,
      suggestionId: suggestion.id,
    });
  }

  return { ok: true, applied };
}

/**
 * Whether an action is only a timing change: greens, limits and the AI's own
 * ranges. Those a maintainer with "Edit timing plans" may approve or decline;
 * everything else stays an administrator's decision.
 */
function isTimingOnly(action: Record<string, unknown>): boolean {
  const keys = Object.keys(action);
  if (keys.length === 0) return false;
  if (!keys.every((key) => key === 'phases' || key === 'preferredPhase')) return false;
  const phases = action.phases;
  if (phases === undefined) return action.preferredPhase !== undefined;
  if (!Array.isArray(phases)) return false;
  return phases.every((phase) => {
    if (typeof phase !== 'object' || phase === null) return false;
    return Object.keys(phase as Record<string, unknown>).every((key) =>
      ['idx', 'green', 'minGreen', 'maxGreen', 'aiMinGreen', 'aiMaxGreen'].includes(key)
    );
  });
}

/** Why this account may not decide this suggestion, or null when it may. */
async function decisionRefusal(
  user: { id: number; role: Role },
  suggestion: SuggestionRow,
  verb: 'approve' | 'decline'
): Promise<string | null> {
  if (user.role === 'ADMIN') return null;
  const junctionId = suggestion.junction_ids[0];
  const timingOnly = isTimingOnly(suggestion.action);
  const held = timingOnly ? await UserModel.permissions(user.id) : [];
  const allowed =
    timingOnly &&
    held.includes('timing') &&
    junctionId !== undefined &&
    (await canControlJunction(user.id, user.role, junctionId));
  if (allowed) return null;
  return timingOnly
    ? `${verb === 'approve' ? 'Approving' : 'Declining'} a timing change needs "Edit timing plans" for this junction's zone`
    : `Only an administrator may ${verb} this`;
}

router.post(
  '/suggestions/:id/approve',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const user = req.user!;
    const suggestion = await InboxModel.getSuggestion(String(id));
    if (!suggestion) throw new AppError(404, 'Suggestion not found', 'NOT_FOUND');
    // Whoever acts first wins: a second approval finds it already decided.
    if (suggestion.status !== 'pending' && suggestion.status !== 'snoozed') {
      throw new AppError(409, `This suggestion is already ${suggestion.status}`, 'CONFLICT');
    }

    const refusal = await decisionRefusal(user, suggestion, 'approve');
    if (refusal) throw new AppError(403, refusal, 'FORBIDDEN');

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
  validate({ params: idParam, body: reasonSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const { reason } = req.body as z.infer<typeof reasonSchema>;
    const user = req.user!;

    const suggestion = await InboxModel.getSuggestion(String(id));
    if (!suggestion) throw new AppError(404, 'Suggestion not found', 'NOT_FOUND');
    // Whoever acts first wins, as with an approval.
    if (suggestion.status !== 'pending' && suggestion.status !== 'snoozed') {
      throw new AppError(409, `This suggestion is already ${suggestion.status}`, 'CONFLICT');
    }

    const refusal = await decisionRefusal(user, suggestion, 'decline');
    if (refusal) throw new AppError(403, refusal, 'FORBIDDEN');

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
    res.json({ data: await draftWorkOrder(req.user!, String(id), { assigneeTeam, text }) });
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
