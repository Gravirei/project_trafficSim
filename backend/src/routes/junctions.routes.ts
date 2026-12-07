import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { JunctionModel } from '../models/junction.model';
import { PhaseDurationModel, type DurationKey } from '../models/phaseDuration.model';
import { auditRunner } from '../engine/auditRunner';
import { requireJunctionControl } from '../middleware/auth';
import { AuditModel } from '../models/audit.model';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';

const router = Router();

const idParamSchema = z.object({ id: z.string().min(1).max(32) });

const durationPatchSchema = z.object({
  thru: z.number().min(1).max(120).optional(),
  left: z.number().min(1).max(120).optional(),
  yellow: z.number().min(1).max(20).optional(),
  allred: z.number().min(0).max(10).optional(),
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
    // Filter to keys the model knows about, with proper types.
    const dbPatch: Partial<Record<DurationKey, number>> = {};
    for (const key of ['thru', 'left', 'yellow', 'allred'] as const) {
      if (patch[key] !== undefined) dbPatch[key] = patch[key];
    }

    const before = await PhaseDurationModel.getByJunctionId(id);
    const updated = await PhaseDurationModel.update(id, dbPatch);
    if (!updated) {
      res.status(500).json({ error: 'failed to update durations' });
      return;
    }

    // Propagate to the live engine.
    auditRunner.setDurations(id, patch);

    await AuditModel.append({
      actorId: req.user?.id ?? null,
      actorRole: req.user?.role ?? null,
      junctionId: id,
      action: 'junction.durations_changed',
      before: before && {
        thru: before.thru,
        left: before.left,
        yellow: before.yellow,
        allred: before.allred,
      },
      after: {
        thru: updated.thru,
        left: updated.left,
        yellow: updated.yellow,
        allred: updated.allred,
      },
    });

    res.json({ data: updated });
  })
);

router.get(
  '/:id/snapshot',
  validate({ params: idParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const engine = auditRunner.getEngines().get(id);
    if (!engine) {
      res.status(404).json({ error: `junction not found: ${id}` });
      return;
    }
    res.json({ data: engine.snapshot() });
  })
);

export default router;
