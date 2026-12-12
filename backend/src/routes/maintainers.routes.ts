import { Router, Request, Response } from 'express';
import { z } from 'zod';
import pool from '../config/db';
import { MaintainerModel } from '../models/maintainer.model';
import { listMaintainers, maintainerDetail, describeAction } from '../lib/maintainers/roster';
import {
  MaintainerError,
  addLeave,
  coverage,
  deleteMaintainer,
  inviteMaintainer,
  reactivateMaintainer,
  removeLeave,
  resendInvite,
  resetPassword,
  schedule,
  setShifts,
  signOutEverywhere,
  suspendMaintainer,
  updateMaintainer,
} from '../lib/maintainers/service';
import { PERMISSIONS, TEMPLATES } from '../lib/maintainers/permissions';
import { SHIFT_KINDS, shiftCovering } from '../lib/maintainers/time';
import { derivedStatus } from '../lib/maintainers/status';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';

/**
 * The maintainer API: the roster, the coverage model, the schedule, leave,
 * invites and the activity feed.
 *
 * Every handler validates its own input and hands the work to a service
 * function, so the assistant's actions run the very same code.
 */

const router = Router();

const idParam = z.object({ id: z.coerce.number().int().positive() });

const zoneAssignment = z.object({
  zoneId: z.number().int().positive(),
  role: z.enum(['primary', 'backup']),
});

const patchSchema = z
  .object({
    fullName: z.string().trim().max(120).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    title: z.string().trim().max(80).nullable().optional(),
    zones: z.array(zoneAssignment).max(16).optional(),
    permissions: z
      .array(z.enum(['control', 'mode', 'manual', 'preempt', 'timing']))
      .max(5)
      .optional(),
  })
  .strict();

const inviteSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    username: z.string().trim().min(3).max(50),
    email: z.string().email(),
    phone: z.string().trim().max(40).nullable().default(null),
    template: z.enum(['trainee', 'technician', 'senior']).default('technician'),
    zones: z.array(zoneAssignment).max(16).default([]),
    method: z.enum(['link', 'temp']).default('link'),
  })
  .strict();

const confirmSchema = z.object({ confirm: z.string().min(1).max(50) }).strict();

const shiftChange = z.object({
  userId: z.number().int().positive(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  kind: z.enum(['M', 'E', 'N']).nullable(),
});

const shiftsSchema = z.object({ changes: z.array(shiftChange).max(400) }).strict();

const leaveSchema = z
  .object({
    userId: z.number().int().positive(),
    fromDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    toDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    note: z.string().trim().max(300).nullable().default(null),
  })
  .strict();

/** Turns a service refusal into the response the routes have always sent. */
function refuse(res: Response, err: unknown): boolean {
  if (!(err instanceof MaintainerError)) return false;
  res.status(err.status).json({
    error: err.message,
    ...(err.violations ? { violations: err.violations } : {}),
  });
  return true;
}

/* --------------------------------------------------------------- the roster */

router.get(
  '/maintainers',
  asyncHandler(async (_req: Request, res: Response) => {
    res.json({ data: await listMaintainers() });
  })
);

router.get(
  '/maintainers/activity',
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ data: await activityFeed(req.query as Record<string, string>) });
  })
);

router.get(
  '/maintainers/:id',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    const detail = await maintainerDetail(id);
    if (!detail) {
      res.status(404).json({ error: 'Maintainer not found' });
      return;
    }
    res.json({ data: detail });
  })
);

router.patch(
  '/maintainers/:id',
  validate({ params: idParam, body: patchSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    const patch = req.body as z.infer<typeof patchSchema>;
    try {
      res.json({ data: await updateMaintainer(req.user!, id, patch) });
    } catch (err) {
      if (!refuse(res, err)) throw err;
    }
  })
);

/* ------------------------------------------------------------- the lifecycle */

router.post(
  '/maintainers/invite',
  validate({ body: inviteSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof inviteSchema>;
    try {
      const result = await inviteMaintainer(req.user!, body);
      res.status(201).json({ data: result });
    } catch (err) {
      if (!refuse(res, err)) throw err;
    }
  })
);

router.post(
  '/maintainers/:id/invite/resend',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    try {
      res.json({ data: await resendInvite(req.user!, id) });
    } catch (err) {
      if (!refuse(res, err)) throw err;
    }
  })
);

router.post(
  '/maintainers/:id/suspend',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    try {
      const { maintainer } = await suspendMaintainer(req.user!, id);
      res.json({ data: maintainer });
    } catch (err) {
      if (!refuse(res, err)) throw err;
    }
  })
);

router.post(
  '/maintainers/:id/reactivate',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    try {
      res.json({ data: await reactivateMaintainer(req.user!, id) });
    } catch (err) {
      if (!refuse(res, err)) throw err;
    }
  })
);

router.post(
  '/maintainers/:id/sign-out-everywhere',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    try {
      res.json({ data: await signOutEverywhere(req.user!, id) });
    } catch (err) {
      if (!refuse(res, err)) throw err;
    }
  })
);

router.post(
  '/maintainers/:id/reset-password',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    try {
      res.json({ data: await resetPassword(req.user!, id) });
    } catch (err) {
      if (!refuse(res, err)) throw err;
    }
  })
);

router.delete(
  '/maintainers/:id',
  validate({ params: idParam, body: confirmSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    const { confirm } = req.body as z.infer<typeof confirmSchema>;
    try {
      await deleteMaintainer(req.user!, id, confirm);
      res.json({ ok: true });
    } catch (err) {
      if (!refuse(res, err)) throw err;
    }
  })
);

/* ----------------------------------------------------------------- coverage */

router.get(
  '/coverage',
  asyncHandler(async (_req: Request, res: Response) => {
    res.json({ data: await coverage() });
  })
);

/* ----------------------------------------------------------------- schedule */

router.get(
  '/shifts',
  asyncHandler(async (req: Request, res: Response) => {
    const week = typeof req.query.week === 'string' ? req.query.week : null;
    res.json({ data: await schedule(week) });
  })
);

router.put(
  '/shifts',
  validate({ body: shiftsSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { changes } = req.body as z.infer<typeof shiftsSchema>;
    try {
      res.json({ data: { ...(await setShifts(req.user!, changes)), violations: [] } });
    } catch (err) {
      if (!refuse(res, err)) throw err;
    }
  })
);

/* -------------------------------------------------------------------- leave */

router.get(
  '/leave',
  asyncHandler(async (_req: Request, res: Response) => {
    const leave = await MaintainerModel.allLeave();
    res.json({
      data: leave.map((entry) => ({
        id: entry.id,
        userId: entry.user_id,
        fromDay: entry.from_day,
        toDay: entry.to_day,
        note: entry.note,
      })),
    });
  })
);

router.post(
  '/leave',
  validate({ body: leaveSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof leaveSchema>;
    try {
      res.status(201).json({ data: await addLeave(req.user!, body) });
    } catch (err) {
      if (!refuse(res, err)) throw err;
    }
  })
);

router.delete(
  '/leave/:id',
  validate({ params: z.object({ id: z.coerce.number().int().positive() }) }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    try {
      await removeLeave(req.user!, String(id));
      res.json({ ok: true });
    } catch (err) {
      if (!refuse(res, err)) throw err;
    }
  })
);

/* ------------------------------------------------------------ activity feed */

const ACTIVITY_KINDS = ['control', 'mode', 'preempt', 'ack', 'login', 'admin'] as const;
type ActivityKind = (typeof ACTIVITY_KINDS)[number];

function kindOf(action: string): ActivityKind | null {
  if (action === 'auth.login') return 'login';
  if (action === 'control.taken' || action === 'control.released') return 'control';
  if (action === 'command.setMode') return 'mode';
  if (action === 'command.preempt') return 'preempt';
  if (action.startsWith('command.')) return 'control';
  if (action.startsWith('admin.')) return 'admin';
  return null;
}

/**
 * The feed: what maintainers did, and what administrators did to them.
 *
 * Acknowledgements are not in the audit log, so they are read from the alerts
 * they acknowledged. A mode change is flagged when the junction is still in
 * that non-adaptive mode, with the inbox suggestion that would undo it.
 */
async function activityFeed(query: Record<string, string>): Promise<
  Array<{
    id: string;
    kind: ActivityKind;
    at: string;
    userId: number | null;
    username: string | null;
    text: string;
    junction: string | null;
    flagged: boolean;
    suggestionId: string | null;
  }>
> {
  const to = query.to ? new Date(query.to) : new Date();
  const from = query.from ? new Date(query.from) : new Date(to.getTime() - 7 * 86_400_000);
  const kind = query.kind as ActivityKind | undefined;
  const userId = query.userId ? Number(query.userId) : null;

  const entries: Array<{
    id: string;
    kind: ActivityKind;
    at: Date;
    userId: number | null;
    username: string | null;
    text: string;
    junction: string | null;
    flagged: boolean;
    suggestionId: string | null;
  }> = [];

  const audit = await pool.query<{
    id: string;
    actor_id: number | null;
    username: string | null;
    action: string;
    created_at: Date;
    junction_id: string | null;
    code: string | null;
  }>(
    `SELECT a.id, a.actor_id, u.username, a.action, a.created_at, a.junction_id, j.code
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.actor_id
       LEFT JOIN junction_def j ON j.id = a.junction_id
      WHERE a.created_at >= $1 AND a.created_at <= $2
        AND ($3::int IS NULL OR a.actor_id = $3)
      ORDER BY a.created_at DESC
      LIMIT 400`,
    [from, to, userId]
  );

  for (const row of audit.rows) {
    const entryKind = kindOf(row.action);
    if (!entryKind) continue;
    if (kind && entryKind !== kind) continue;
    entries.push({
      id: `a${row.id}`,
      kind: entryKind,
      at: row.created_at,
      userId: row.actor_id,
      username: row.username,
      text: describeAction(row.action, row.code),
      junction: row.code,
      flagged: false,
      suggestionId: null,
    });
  }

  // Acknowledgements, which the audit log does not carry.
  if (!kind || kind === 'ack') {
    const acks = await pool.query<{
      id: string;
      acknowledged_by: number;
      username: string | null;
      acknowledged_at: Date;
      code: string | null;
      title: string;
    }>(
      `SELECT a.id, a.acknowledged_by, u.username, a.acknowledged_at, j.code, a.title
         FROM alerts a
         LEFT JOIN users u ON u.id = a.acknowledged_by
         LEFT JOIN junction_def j ON j.id = a.junction_id
        WHERE a.acknowledged_at IS NOT NULL
          AND a.acknowledged_at >= $1 AND a.acknowledged_at <= $2
          AND ($3::int IS NULL OR a.acknowledged_by = $3)
        ORDER BY a.acknowledged_at DESC
        LIMIT 200`,
      [from, to, userId]
    );
    for (const row of acks.rows) {
      entries.push({
        id: `k${row.id}`,
        kind: 'ack',
        at: row.acknowledged_at,
        userId: row.acknowledged_by,
        username: row.username,
        text: `acknowledged an alert${row.code ? ` at ${row.code}` : ''}`,
        junction: row.code,
        flagged: false,
        suggestionId: null,
      });
    }
  }

  // A mode change is still in force when the junction is not adaptive now.
  const modeEntries = entries.filter((entry) => entry.kind === 'mode' && entry.junction);
  if (modeEntries.length > 0) {
    const codes = [...new Set(modeEntries.map((entry) => entry.junction as string))];
    const junctions = await pool.query<{ code: string; id: string }>(
      'SELECT id, code FROM junction_def WHERE code = ANY($1::text[])',
      [codes]
    );
    const live = await pool.query<{ junction_id: string; mode: string }>(
      `SELECT DISTINCT ON (junction_id) junction_id, mode
         FROM metrics_snapshots
        WHERE junction_id = ANY($1::text[])
        ORDER BY junction_id, recorded_at DESC`,
      [junctions.rows.map((row) => row.id)]
    );
    const modeById = new Map(live.rows.map((row) => [row.junction_id, row.mode]));
    const idByCode = new Map(junctions.rows.map((row) => [row.code, row.id]));

    const suggestions = await pool.query<{ id: string; junction_id: string; kind: string }>(
      `SELECT id, jid AS junction_id, kind
         FROM suggestion, unnest(junction_ids) AS jid
        WHERE status = 'pending' AND kind IN ('mode', 'timing')`
    );

    for (const entry of modeEntries) {
      const junctionId = idByCode.get(entry.junction as string);
      const mode = junctionId ? modeById.get(junctionId) : undefined;
      if (mode && mode !== 'actuated') {
        entry.flagged = true;
        const suggestion = suggestions.rows.find((row) => row.junction_id === junctionId);
        entry.suggestionId = suggestion ? String(suggestion.id) : null;
      }
    }
  }

  return entries
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, 300)
    .map((entry) => ({ ...entry, at: entry.at.toISOString() }));
}

export { ACTIVITY_KINDS, SHIFT_KINDS, PERMISSIONS, TEMPLATES, derivedStatus, shiftCovering };
export default router;
