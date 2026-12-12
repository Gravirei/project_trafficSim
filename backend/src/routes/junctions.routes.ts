import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { JunctionModel } from '../models/junction.model';
import { simServer } from '../engine/simServer';
import { executeCommand } from '../lib/commands/service';

import { TIMING_LIMITS } from '../engine/sim/constants';
import { requireJunctionControl } from '../middleware/auth';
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
