import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { InboxModel } from '../models/inbox.model';
import { InboxNoticeModel } from '../models/inboxNotice.model';
import { InboxDetailModel, InboxListModel, FOLDERS } from '../models/inboxList.model';
import { AiModel } from '../models/ai.model';
import { AuditModel } from '../models/audit.model';
import { draftWorkOrder } from '../lib/inbox/workOrder';
import { approveSuggestion, notifySuggestionOutcome, rejectSuggestion } from '../lib/inbox/decide';
import { whyNotAct } from '../lib/inbox/canAct';
import { viewerFor } from '../lib/inbox/viewer';
import { incidentActionRefusal, incidentRefusalText } from '../lib/inbox/incidentAccess';
import { junctionCodes, notifyAdmins, notifyZoneMaintainers } from '../lib/inbox/notify';
import { actorName } from '../lib/timing/notify';
import { text } from '../lib/i18n/text';
import { KEYS } from '../lib/i18n/keys/inbox';
import { writeBriefing } from '../lib/ai/analysers/runner';
import { revertApplied } from '../lib/ai/revert';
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
    const viewer = await viewerFor(req.user!);
    res.json({ data: await InboxListModel.counts(viewer) });
  })
);

/** The merged list, one folder at a time. */
router.get(
  '/',
  validate({ query: listSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const { folder, q, cursor, limit } = req.query as unknown as z.infer<typeof listSchema>;
    const [viewer, read] = await Promise.all([viewerFor(user), InboxModel.readSet(user.id)]);
    const result = await InboxListModel.list({
      viewer,
      folder: folder as (typeof FOLDERS)[number],
      query: q ?? '',
      cursor,
      limit,
      read,
    });
    res.json({ data: result, meta: { folder, cursor, limit } });
  })
);

async function junctionIdsOf(kind: string, id: string): Promise<string[]> {
  if (kind === 'suggestion') return (await InboxModel.getSuggestion(id))?.junction_ids ?? [];
  if (kind === 'incident') return (await InboxModel.getIncident(id))?.junction_ids ?? [];
  return [];
}

const itemParam = z.object({
  kind: z.enum(['suggestion', 'incident', 'alert', 'decision', 'briefing', 'notice']),
  id: z.string().regex(/^\d{1,18}$/),
});

/** One item, for the reading pane. */
router.get(
  '/item/:kind/:id',
  validate({ params: itemParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { kind, id } = req.params as z.infer<typeof itemParam>;
    const user = req.user!;
    const viewer = await viewerFor(user);
    const detail = await InboxDetailModel.get(kind, id, viewer);
    if (!detail) throw new AppError(404, 'Item not found', 'NOT_FOUND');

    // An item this account may not decide is still readable; the panel says
    // who decides it.
    const data = (detail as { data?: Record<string, unknown> }).data ?? {};
    const item =
      kind === 'suggestion'
        ? {
            kind,
            open: String(data.status) === 'pending' || String(data.status) === 'snoozed',
            action: (data.action as Record<string, unknown> | null) ?? {},
            junctionIds: await junctionIdsOf(kind, id),
          }
        : kind === 'incident'
          ? {
              kind,
              open: String(data.status) === 'open',
              junctionIds: await junctionIdsOf(kind, id),
            }
          : { kind, open: false, junctionIds: [] };
    const reason = whyNotAct(viewer, item);
    const act = {
      allowed: reason === null,
      ...(reason && reason !== 'closed' ? { reason } : {}),
    };

    res.json({ data: { ...detail, act } });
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

router.post(
  '/suggestions/:id/approve',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const result = await approveSuggestion({ actor: req.user!, id: String(id) });
    if (!result.ok) {
      if (result.code) throw new AppError(result.status, result.error, result.code);
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ data: result.decided, applied: result.applied });
  })
);

router.post(
  '/suggestions/:id/reject',
  validate({ params: idParam, body: reasonSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const { reason } = req.body as z.infer<typeof reasonSchema>;
    const result = await rejectSuggestion({ actor: req.user!, id: String(id), reason });
    if (!result.ok) throw new AppError(result.status, result.error, result.code);
    res.json({ data: result.decided });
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
  validate({ params: idParam, body: workOrderSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const { assigneeTeam, text: order } = req.body as z.infer<typeof workOrderSchema>;
    const user = req.user!;

    const incident = await InboxModel.getIncident(String(id));
    if (!incident) throw new AppError(404, 'Incident not found', 'NOT_FOUND');
    const refusal = await incidentActionRefusal(user, incident);
    if (refusal) throw new AppError(403, incidentRefusalText(refusal), 'FORBIDDEN');

    const suggestion = await draftWorkOrder(
      user,
      String(id),
      { assigneeTeam, text: order },
      { via: 'inbox' }
    );

    if (user.role !== 'ADMIN') {
      const name = await actorName(user.id);
      const title = `${name} drafted a work order`;
      const body = `${name} drafted a work order for “${incident.title}” to ${assigneeTeam}.`;
      await notifyAdmins({
        kind: 'maintainer_work_order',
        title,
        titleI18n: text(KEYS.maintainer.workOrderTitle, title, { name }),
        body,
        bodyI18n: text(KEYS.maintainer.workOrderBody, body, {
          name,
          incident: incident.title,
          team: assigneeTeam,
        }),
        junctionIds: incident.junction_ids,
      });
    }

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

    const undone = await InboxModel.decideSuggestion(suggestion.id, 'undone', user.id, null);
    await notifySuggestionOutcome(suggestion, user, 'undone');

    res.json({ data: undone, reverted });
  })
);

const closeSchema = z
  .object({ note: z.string().trim().max(500).optional() })
  .strict()
  .default({});

router.post(
  '/incidents/:id/close',
  validate({ params: idParam, body: closeSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const { note } = req.body as z.infer<typeof closeSchema>;
    const user = req.user!;

    const incident = await InboxModel.getIncident(String(id));
    if (!incident) throw new AppError(404, 'Incident not found', 'NOT_FOUND');
    const refusal = await incidentActionRefusal(user, incident);
    if (refusal) throw new AppError(403, incidentRefusalText(refusal), 'FORBIDDEN');

    const closed = await InboxModel.closeIncident(incident.id, {
      by: user.id,
      note: note ?? null,
    });
    await AuditModel.append({
      actorId: user.id,
      actorRole: user.role,
      junctionId: incident.junction_ids[0] ?? null,
      action: 'inbox.incident.closed',
      after: { incidentId: incident.id, note: note ?? null },
    });

    // The zone's maintainers hear about a close they did not make themselves.
    const name = await actorName(user.id);
    const codes = await junctionCodes(incident.junction_ids);
    if (codes) {
      const title = `${name} closed an incident`;
      const body =
        `${name} closed “${incident.title}” at ${codes}.` +
        (note ? ` What was done: “${note}”.` : '');
      await notifyZoneMaintainers(
        {
          kind: 'incident_closed',
          title,
          titleI18n: text(KEYS.outcome.incidentClosedTitle, title, { name }),
          body,
          bodyI18n: text(KEYS.outcome.incidentClosedBody, body, {
            name,
            incident: incident.title,
            junctions: codes,
            note: note ?? 'none',
          }),
          junctionIds: incident.junction_ids,
        },
        incident.junction_ids,
        user.id
      );
    }

    if (user.role !== 'ADMIN') {
      const title = `${name} closed an incident`;
      const body =
        `${name} closed “${incident.title}”.` + (note ? ` What was done: “${note}”.` : '');
      await notifyAdmins({
        kind: 'maintainer_closed',
        title,
        titleI18n: text(KEYS.maintainer.closedTitle, title, { name }),
        body,
        bodyI18n: text(KEYS.maintainer.closedBody, body, {
          name,
          incident: incident.title,
          note: note ?? 'none',
        }),
        junctionIds: incident.junction_ids,
      });
    }

    res.json({ data: closed });
  })
);

const readSchema = z
  .object({
    kind: z.enum(['suggestion', 'incident', 'alert', 'decision', 'briefing', 'notice']),
    id: z.coerce.number().int().positive(),
  })
  .strict();

router.post(
  '/read',
  validate({ body: readSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { kind, id } = req.body as z.infer<typeof readSchema>;
    if (kind === 'notice') await InboxNoticeModel.markRead(String(id), req.user!.id);
    else await InboxModel.markRead(req.user!.id, kind, String(id));
    res.json({ ok: true });
  })
);

export default router;
