import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { JunctionModel } from '../models/junction.model';
import { PhaseDurationModel, type DurationKey } from '../models/phaseDuration.model';
import { PhaseTimingModel, type PhaseTiming } from '../models/phaseTiming.model';
import { simServer } from '../engine/simServer';
import { TIMING_LIMITS } from '../engine/sim/constants';
import { requireJunctionControl } from '../middleware/auth';
import { AuditModel } from '../models/audit.model';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';

const router = Router();

const idParamSchema = z.object({ id: z.string().min(1).max(32) });

/** The bounds the controller itself enforces, so the route refuses first. */
const durationPatchSchema = z.object({
  thru: z.number().min(TIMING_LIMITS.thru.min).max(TIMING_LIMITS.thru.max).optional(),
  left: z.number().min(TIMING_LIMITS.left.min).max(TIMING_LIMITS.left.max).optional(),
  yellow: z.number().min(TIMING_LIMITS.yellow.min).max(TIMING_LIMITS.yellow.max).optional(),
  allred: z.number().min(TIMING_LIMITS.allred.min).max(TIMING_LIMITS.allred.max).optional(),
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
    const J = await JunctionModel.getById(id);
    if (!J) {
      res.status(404).json({ error: `junction not found: ${id}` });
      return;
    }
    const patch = req.body as z.infer<typeof durationPatchSchema>;
    // Clearance is per junction; the greens are per phase, so a thru or left
    // patch lands on every phase of that kind.
    const dbPatch: Partial<Record<DurationKey, number>> = {};
    for (const key of ['yellow', 'allred'] as const) {
      if (patch[key] !== undefined) dbPatch[key] = patch[key];
    }

    const kinds = (J.phases ?? []).map((phase) => phase.dur);
    const greenOf = (kind: 'thru' | 'left', rows: PhaseTiming[]): number | null =>
      rows.find((row) => kinds[row.phase_idx] === kind)?.green ?? null;

    const [before, clearanceBefore] = await Promise.all([
      PhaseTimingModel.list(id),
      PhaseDurationModel.getByJunctionId(id),
    ]);
    let after = before;
    for (const kind of ['thru', 'left'] as const) {
      if (patch[kind] === undefined) continue;
      after = await PhaseTimingModel.setGreenForKind(id, kinds, kind, patch[kind]);
    }
    const updated =
      Object.keys(dbPatch).length > 0
        ? await PhaseDurationModel.update(id, dbPatch)
        : clearanceBefore;
    if (!updated) {
      res.status(500).json({ error: 'failed to update durations' });
      return;
    }

    // Propagate to the running simulation.
    simServer.apply(id, {
      kind: 'setTiming',
      thru: patch.thru,
      left: patch.left,
      yellow: patch.yellow,
      allred: patch.allred,
    });

    await AuditModel.append({
      actorId: req.user?.id ?? null,
      actorRole: req.user?.role ?? null,
      junctionId: id,
      action: 'junction.durations_changed',
      before: {
        thru: greenOf('thru', before),
        left: greenOf('left', before),
        yellow: clearanceBefore?.yellow ?? null,
        allred: clearanceBefore?.allred ?? null,
      },
      after: {
        thru: greenOf('thru', after),
        left: greenOf('left', after),
        yellow: updated.yellow,
        allred: updated.allred,
      },
    });

    res.json({
      data: {
        yellow: updated.yellow,
        allred: updated.allred,
        phases: after.map((row) => ({
          phaseIdx: row.phase_idx,
          green: row.green,
          minGreen: row.min_green,
          maxGreen: row.max_green,
        })),
      },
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
