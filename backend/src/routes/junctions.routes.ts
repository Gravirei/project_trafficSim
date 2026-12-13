import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { JunctionModel } from '../models/junction.model';
import { simServer } from '../engine/simServer';
import { executeCommand } from '../lib/commands/service';
import { suggestFor } from '../lib/timing/suggest';
import {
  applyTiming,
  timingHistory,
  timingView,
  undoLastTimingChange,
} from '../lib/timing/service';
import { ExperimentRunner, seedFrom } from '../engine/experimentRunner';
import { controllableJunctionIds } from '../lib/access';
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
    const [junctions, zones] = await Promise.all([JunctionModel.getAll(), JunctionModel.zones()]);
    res.json({
      data: junctions.map((junction) => ({ ...junction, zone: zones.get(junction.id) ?? null })),
    });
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

    const result = await applyTiming({
      actor: user,
      junctionId: id,
      patch,
      via: 'console',
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, reason: result.reason });
      return;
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
 * Puts back the plan the last change at this junction replaced, for an
 * administrator. It goes through the same command path, is audited as "Undid
 * <name>'s change", closes the notice and leaves an inbox item so the
 * maintainer knows.
 */
router.post(
  '/:id/timing/undo',
  authorize('ADMIN'),
  validate({ params: idParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const user = req.user!;

    const result = await undoLastTimingChange({ actor: user, junctionId: id, via: 'console' });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, reason: result.reason });
      return;
    }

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

    res.json({ data: await timingHistory(id) });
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
