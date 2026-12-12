import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { JunctionModel } from '../models/junction.model';
import { simServer } from '../engine/simServer';
import { executeCommand } from '../lib/commands/service';
import { suggestFor } from '../lib/timing/suggest';
import { ExperimentRunner, seedFrom } from '../engine/experimentRunner';
import { PhaseTimingModel } from '../models/phaseTiming.model';
import { InboxModel } from '../models/inbox.model';
import { UserModel, type Role } from '../models/user.model';
import pool from '../config/db';
import { text } from '../lib/i18n/text';
import { KEYS } from '../lib/i18n/keys/inbox';
import { canControlJunction, controllableJunctionIds } from '../lib/access';
import { TIMING_LIMITS } from '../engine/sim/constants';
import { authorize, requireJunctionControl } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';

const router = Router();

const idParamSchema = z.object({ id: z.string().min(1).max(32) });

/** The bounds the controller itself enforces, so the route refuses first. */
const durationPatchSchema = z.object({
  yellow: z.number().min(TIMING_LIMITS.yellow.min).max(TIMING_LIMITS.yellow.max).optional(),
  allred: z.number().min(TIMING_LIMITS.allred.min).max(TIMING_LIMITS.allred.max).optional(),
  /** The phases this change names; every other phase keeps its values. */
  phases: z
    .array(
      z
        .object({
          idx: z.number().int().min(0).max(15),
          green: z.number().min(TIMING_LIMITS.range.min).max(TIMING_LIMITS.thru.max).optional(),
          minGreen: z.number().min(TIMING_LIMITS.range.min).max(TIMING_LIMITS.range.max).optional(),
          maxGreen: z.number().min(TIMING_LIMITS.range.min).max(TIMING_LIMITS.range.max).optional(),
        })
        .strict()
    )
    .max(8)
    .optional(),
  /** Deprecated: a through or left green still means every phase of that kind. */
  thru: z.number().min(TIMING_LIMITS.thru.min).max(TIMING_LIMITS.thru.max).optional(),
  left: z.number().min(TIMING_LIMITS.left.min).max(TIMING_LIMITS.left.max).optional(),
});

export { idParamSchema, durationPatchSchema };

router.get(
  '/',
  asyncHandler(async (_req: Request, res: Response) => {
    const junctions = await JunctionModel.getAll();
    res.json({ data: junctions });
  })
);

router.get(
  '/links',
  asyncHandler(async (_req: Request, res: Response) => {
    const links = await JunctionModel.getLinks();
    res.json({ data: links });
  })
);

router.get(
  '/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const J = await JunctionModel.getById(id);
    if (!J) {
      res.status(404).json({ error: `junction not found: ${id}` });
      return;
    }
    res.json({ data: J });
  })
);

router.put(
  '/:id/durations',
  requireJunctionControl,
  validate({ params: idParamSchema, body: durationPatchSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const patch = req.body as z.infer<typeof durationPatchSchema>;

    // Through the command service, so the permission, the limits, the audit
    // trail and the persistence are the same ones every other path gets.
    const result = await executeCommand({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      junctionId: id,
      action: 'setTiming',
      command: {
        kind: 'setTiming',
        ...(patch.yellow !== undefined ? { yellow: patch.yellow } : {}),
        ...(patch.allred !== undefined ? { allred: patch.allred } : {}),
        ...(patch.phases ? { phases: patch.phases } : {}),
        ...(patch.thru !== undefined ? { thru: patch.thru } : {}),
        ...(patch.left !== undefined ? { left: patch.left } : {}),
      },
      via: 'rest',
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, reason: result.reason });
      return;
    }

    res.json({ data: result.status });
  })
);

/* ------------------------------------------------------------------ timing */

const timingPatchSchema = z
  .object({
    yellow: z.number().min(TIMING_LIMITS.yellow.min).max(TIMING_LIMITS.yellow.max).optional(),
    allred: z.number().min(TIMING_LIMITS.allred.min).max(TIMING_LIMITS.allred.max).optional(),
    phases: z
      .array(
        z
          .object({
            idx: z.number().int().min(0).max(15),
            green: z.number().min(TIMING_LIMITS.range.min).max(TIMING_LIMITS.thru.max).optional(),
            minGreen: z
              .number()
              .min(TIMING_LIMITS.range.min)
              .max(TIMING_LIMITS.range.max)
              .optional(),
            maxGreen: z
              .number()
              .min(TIMING_LIMITS.range.min)
              .max(TIMING_LIMITS.range.max)
              .optional(),
          })
          .strict()
      )
      .max(8)
      .optional(),
    /** Kept with the audit entry, and sent to the administrators. */
    reason: z.string().trim().max(300).optional(),
    /** Also switch the junction to fixed mode, which needs the mode permission. */
    alsoSetFixed: z.boolean().optional(),
  })
  .strict();

/** A plan as the console shows it: the clearance and one row per phase. */
interface PlanView {
  yellow: number;
  allred: number;
  phases: Array<{ idx: number; green: number; minGreen: number; maxGreen: number }>;
}

/** Whether this account may change the timing plan at this junction. */
async function mayEditTiming(
  user: { id: number; role: Role },
  junctionId: string
): Promise<boolean> {
  if (user.role === 'ADMIN') return true;
  const held = await UserModel.permissions(user.id);
  return held.includes('timing') && (await canControlJunction(user.id, user.role, junctionId));
}

/** The open notice that a maintainer changed this plan, for an administrator. */
async function openTimingNotice(junctionId: string) {
  const rows = await pool.query<{
    id: string;
    opened_at: Date;
    steps: {
      actor?: string;
      reason?: string | null;
      via?: string | null;
      previous?: PlanView;
    };
  }>(
    `SELECT id, steps, opened_at FROM incident
      WHERE kind = 'timing_changed' AND status = 'open' AND junction_ids @> ARRAY[$1]::text[]
      ORDER BY opened_at DESC LIMIT 1`,
    [junctionId]
  );
  const row = rows.rows[0];
  if (!row?.steps?.previous) return null;
  return {
    id: row.id,
    actor: row.steps.actor ?? null,
    at: row.opened_at.toISOString(),
    reason: row.steps.reason ?? null,
    via: row.steps.via ?? null,
    previous: row.steps.previous,
  };
}

/** The AI's open request to widen a limit at this junction. */
async function openWidenRequest(junctionId: string) {
  const pending = await InboxModel.listSuggestions([junctionId], 20, ['pending']);
  const row = pending.find((suggestion) => suggestion.key.startsWith(`widen:${junctionId}:`));
  const phases = Array.isArray(row?.action.phases)
    ? (row.action.phases as Array<{ idx?: unknown; maxGreen?: unknown }>)
    : [];
  const phase = phases[0];
  if (!row || typeof phase?.idx !== 'number' || typeof phase.maxGreen !== 'number') return null;
  return {
    id: row.id,
    idx: phase.idx,
    to: phase.maxGreen,
    why: row.why,
    whyI18n: row.why_i18n,
    test: row.test,
    testReason: row.test_reason,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

/** The plan as the console shows it: every phase, with what it serves. */
async function timingView(
  id: string,
  junction: Awaited<ReturnType<typeof JunctionModel.getById>>,
  user: { id: number; role: Role }
) {
  const rows = await PhaseTimingModel.list(id);
  const plan = simServer.plan(id);
  const updatedAt = rows.reduce<Date | null>(
    (newest, row) => (!newest || row.updated_at > newest ? row.updated_at : newest),
    null
  );
  const last = await pool.query<{ username: string | null; at: Date }>(
    `SELECT u.username, a.created_at AS at
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.junction_id = $1 AND a.action = 'command.setTiming'
      ORDER BY a.created_at DESC LIMIT 1`,
    [id]
  );
  const canEdit = await mayEditTiming(user, id);

  return {
    yellow: plan?.yellow ?? 3,
    allred: plan?.allred ?? 2,
    phases: (junction?.phases ?? []).map((phase, idx) => ({
      idx,
      name: phase.name,
      kind: phase.dur,
      legs: [...new Set(phase.moves.map(([leg]) => leg))],
      green: plan?.greens[idx] ?? rows[idx]?.green ?? 0,
      minGreen: plan?.minGreens[idx] ?? rows[idx]?.min_green ?? 5,
      maxGreen: plan?.maxGreens[idx] ?? rows[idx]?.max_green ?? 60,
      aiMinGreen: plan?.aiMin[idx] ?? rows[idx]?.ai_min_green ?? null,
      aiMaxGreen: plan?.aiMax[idx] ?? rows[idx]?.ai_max_green ?? null,
      aiSetAt: rows[idx]?.ai_set_at ?? null,
    })),
    limits: TIMING_LIMITS,
    updatedAt,
    updatedBy: last.rows[0]?.username ?? null,
    canEdit,
    notice: user.role === 'ADMIN' ? await openTimingNotice(id) : null,
    widenRequest: canEdit ? await openWidenRequest(id) : null,
  };
}

router.get(
  '/:id/timing',
  validate({ params: idParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const junction = await JunctionModel.getById(id);
    if (!junction) {
      res.status(404).json({ error: `junction not found: ${id}` });
      return;
    }
    res.json({ data: await timingView(id, junction, req.user!) });
  })
);

router.put(
  '/:id/timing',
  requireJunctionControl,
  validate({ params: idParamSchema, body: timingPatchSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const patch = req.body as z.infer<typeof timingPatchSchema>;
    const user = req.user!;

    const result = await executeCommand({
      actorId: user.id,
      actorRole: user.role,
      junctionId: id,
      action: 'setTiming',
      command: {
        kind: 'setTiming',
        ...(patch.yellow !== undefined ? { yellow: patch.yellow } : {}),
        ...(patch.allred !== undefined ? { allred: patch.allred } : {}),
        ...(patch.phases ? { phases: patch.phases } : {}),
      },
      via: 'console',
      ...(patch.reason ? { reason: patch.reason } : {}),
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, reason: result.reason });
      return;
    }

    if (patch.alsoSetFixed) {
      const mode = await executeCommand({
        actorId: user.id,
        actorRole: user.role,
        junctionId: id,
        action: 'setMode',
        command: { kind: 'setMode', mode: 'fixed' },
        via: 'console',
      });
      if (!mode.ok) {
        res.status(mode.status).json({ ok: false, reason: mode.reason });
        return;
      }
    }

    res.json({ data: await timingView(id, await JunctionModel.getById(id), user) });
  })
);

router.get(
  '/:id/timing/suggest',
  validate({ params: idParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const junction = await JunctionModel.getById(id);
    if (!junction) {
      res.status(404).json({ error: `junction not found: ${id}` });
      return;
    }
    res.json({ data: await suggestFor(junction) });
  })
);

/** A fifteen-minute A/B of the plan in force against a draft, same arrivals. */
router.post(
  '/:id/timing/test',
  requireJunctionControl,
  validate({ params: idParamSchema, body: timingPatchSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const draft = req.body as z.infer<typeof timingPatchSchema>;
    const plan = simServer.plan(id);
    if (!plan) {
      res.status(404).json({ error: `junction not found: ${id}` });
      return;
    }

    const next = {
      yellow: draft.yellow ?? plan.yellow,
      allred: draft.allred ?? plan.allred,
      greens: [...plan.greens],
      minGreens: [...plan.minGreens],
      maxGreens: [...plan.maxGreens],
    };
    for (const phase of draft.phases ?? []) {
      if (phase.green !== undefined) next.greens[phase.idx] = phase.green;
      if (phase.minGreen !== undefined) next.minGreens[phase.idx] = phase.minGreen;
      if (phase.maxGreen !== undefined) next.maxGreens[phase.idx] = phase.maxGreen;
    }

    const variant = await ExperimentRunner.runVariant({
      junctionId: id,
      name: `Timing test: ${id}`,
      seed: seedFrom(`${id}:timing`),
      durationS: 900,
      demand: simServer.approachDemand(id) ?? [],
      current: { mode: 'fixed', params: plan },
      proposed: { mode: 'fixed', params: next },
      createdBy: req.user!.id,
    });

    res.json({
      data: {
        experimentId: variant.experimentId,
        currentWait: variant.current.avgWait,
        draftWait: variant.proposed.avgWait,
      },
    });
  })
);

/**
 * Puts back the plan a maintainer's change replaced, for an administrator who
 * has read the notice. It goes through the same command path, is audited as
 * "Undid <name>'s change", and leaves an inbox item so the maintainer knows.
 */
router.post(
  '/:id/timing/undo',
  authorize('ADMIN'),
  validate({ params: idParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const user = req.user!;

    const open = await pool.query<{
      id: string;
      title: string;
      analysis: string;
      steps: {
        previous?: { yellow?: number; allred?: number; phases?: unknown[] };
        actor?: string;
      };
    }>(
      `SELECT id, title, analysis, steps FROM incident
        WHERE kind = 'timing_changed' AND status = 'open' AND junction_ids @> ARRAY[$1]::text[]
        ORDER BY opened_at DESC LIMIT 1`,
      [id]
    );
    const notice = open.rows[0];
    if (!notice?.steps?.previous) {
      res.status(404).json({ error: 'There is no timing change to undo at this junction' });
      return;
    }

    const previous = notice.steps.previous;
    const result = await executeCommand({
      actorId: user.id,
      actorRole: user.role,
      junctionId: id,
      action: 'setTiming',
      command: {
        kind: 'setTiming',
        ...(previous.yellow !== undefined ? { yellow: previous.yellow } : {}),
        ...(previous.allred !== undefined ? { allred: previous.allred } : {}),
        ...(previous.phases ? { phases: previous.phases as never } : {}),
      },
      via: 'undo:timing_changed',
      reason: `Undid ${notice.steps.actor ?? 'a maintainer'}'s change`,
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, reason: result.reason });
      return;
    }

    await InboxModel.closeIncident(notice.id);
    const maintainer = notice.steps.actor ?? 'the maintainer';
    await InboxModel.upsertIncident({
      key: `timing_undone:${id}:${notice.id}`,
      kind: 'timing_undone',
      title: `Timing change undone at this junction`,
      titleI18n: text(KEYS.undone.title, 'Timing change undone at this junction'),
      severity: 'info',
      rules: [],
      junctionIds: [id],
      analysis: `An administrator put the previous plan back after ${maintainer}'s change.`,
      analysisI18n: text(
        KEYS.undone.analysis,
        `An administrator put the previous plan back after ${maintainer}'s change.`,
        { name: maintainer }
      ),
      confidence: 1,
    });

    res.json({ data: await timingView(id, await JunctionModel.getById(id), user) });
  })
);

/**
 * The plan changes at this junction, from the audit log: who, when, why, and
 * the plan each one replaced, so the console can show what moved and offer to
 * put the last one back.
 */
router.get(
  '/:id/timing/history',
  validate({ params: idParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const user = req.user!;
    const junction = await JunctionModel.getById(id);
    if (!junction) {
      res.status(404).json({ error: `junction not found: ${id}` });
      return;
    }
    const scope = await controllableJunctionIds(user.id, user.role);
    if (scope !== null && !scope.includes(id)) {
      res.status(403).json({ error: 'You are not assigned to this junction' });
      return;
    }

    interface StoredPlan {
      yellow?: number;
      allred?: number;
      greens?: number[];
      minGreens?: number[];
      maxGreens?: number[];
    }
    interface StoredAfter {
      mode?: string;
      reason?: string;
      via?: string;
      yellow?: number;
      allred?: number;
      phases?: Array<{ phaseIdx: number; green: number; minGreen: number; maxGreen: number }>;
    }
    const beforePlan = (stored: StoredPlan | null | undefined): PlanView | null =>
      Array.isArray(stored?.greens)
        ? {
            yellow: stored.yellow ?? 3,
            allred: stored.allred ?? 2,
            phases: stored.greens.map((green, idx) => ({
              idx,
              green,
              minGreen: stored.minGreens?.[idx] ?? 5,
              maxGreen: stored.maxGreens?.[idx] ?? 60,
            })),
          }
        : null;
    const afterPlan = (stored: StoredAfter | null | undefined): PlanView | null =>
      Array.isArray(stored?.phases)
        ? {
            yellow: stored.yellow ?? 3,
            allred: stored.allred ?? 2,
            phases: stored.phases.map((phase) => ({
              idx: phase.phaseIdx,
              green: phase.green,
              minGreen: phase.minGreen,
              maxGreen: phase.maxGreen,
            })),
          }
        : null;

    const rows = await pool.query<{
      id: string;
      action: string;
      before: (StoredPlan & { mode?: string; plan?: StoredPlan }) | null;
      after: StoredAfter | null;
      created_at: Date;
      username: string | null;
    }>(
      `SELECT a.id, a.action, a.before, a.after, a.created_at, u.username
         FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
        WHERE a.junction_id = $1 AND a.action IN ('command.setTiming', 'command.setMode')
        ORDER BY a.created_at DESC, a.id DESC LIMIT 20`,
      [id]
    );

    res.json({
      data: rows.rows.map((row) => {
        const mode = row.action === 'command.setMode';
        return {
          id: row.id,
          at: row.created_at.toISOString(),
          actor: row.username ?? null,
          kind: mode ? 'mode' : 'plan',
          reason: typeof row.after?.reason === 'string' ? row.after.reason : null,
          via: typeof row.after?.via === 'string' ? row.after.via : null,
          plan: mode ? null : { before: beforePlan(row.before?.plan), after: afterPlan(row.after) },
          mode: mode ? { before: row.before?.mode ?? null, after: row.after?.mode ?? null } : null,
        };
      }),
    });
  })
);

router.get(
  '/:id/snapshot',
  validate({ params: idParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const snapshot = simServer.snapshot(id);
    if (!snapshot) {
      res.status(404).json({ error: `junction not found: ${id}` });
      return;
    }
    res.json({ data: snapshot });
  })
);

export default router;
