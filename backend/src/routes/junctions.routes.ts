import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { JunctionModel } from '../models/junction.model';
import { simServer } from '../engine/simServer';
import { executeCommand } from '../lib/commands/service';
import { suggestFor } from '../lib/timing/suggest';
import { ExperimentRunner, seedFrom } from '../engine/experimentRunner';
import { PhaseTimingModel } from '../models/phaseTiming.model';
import { InboxModel } from '../models/inbox.model';
import pool from '../config/db';
import { text } from '../lib/i18n/text';
import { KEYS } from '../lib/i18n/keys/inbox';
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

/** The plan as the console shows it: every phase, with what it serves. */
async function timingView(id: string, junction: Awaited<ReturnType<typeof JunctionModel.getById>>) {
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
    res.json({ data: await timingView(id, junction) });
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

    res.json({ data: await timingView(id, await JunctionModel.getById(id)) });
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

    res.json({ data: await timingView(id, await JunctionModel.getById(id)) });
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
