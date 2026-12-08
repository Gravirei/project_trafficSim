import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { ExperimentRunner, seedFrom } from '../engine/experimentRunner';
import { simServer } from '../engine/simServer';
import { authenticate, authorize, requireUsableAccount } from '../middleware/auth';
import { canControlJunction, controllableJunctionIds } from '../lib/access';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';

const router = Router();

router.use(authenticate, requireUsableAccount);

const MODES = ['fixed', 'actuated', 'ai', 'manual'] as const;

const createSchema = z
  .object({
    junctionId: z.string().min(1).max(32),
    name: z.string().min(3).max(120),
    modes: z.array(z.enum(MODES)).min(2).max(4),
    durationS: z.number().int().min(60).max(7200),
    demand: z.array(z.number().min(0).max(120)).min(3).max(5),
    /** Omit to derive a seed from the name, so a rerun reproduces the traffic. */
    seed: z.number().int().positive().optional(),
  })
  .strict();

const idParam = z.object({ id: z.coerce.number().int().positive() });

export { createSchema };

router.get(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const junctionIds = await controllableJunctionIds(user.id, user.role);
    res.json({ data: await ExperimentRunner.list(junctionIds) });
  })
);

router.get(
  '/:id',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const user = req.user!;

    const experiment = await ExperimentRunner.get(id);
    if (!experiment) {
      res.status(404).json({ error: 'Experiment not found' });
      return;
    }

    if (!(await canControlJunction(user.id, user.role, experiment.junction_id))) {
      res.status(404).json({ error: 'Experiment not found' });
      return;
    }

    res.json({ data: experiment });
  })
);

router.post(
  '/',
  validate({ body: createSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof createSchema>;
    const user = req.user!;

    if (!simServer.has(body.junctionId)) {
      res.status(404).json({ error: `junction not found: ${body.junctionId}` });
      return;
    }

    // A maintainer may only experiment on a junction they control.
    if (!(await canControlJunction(user.id, user.role, body.junctionId))) {
      res.status(403).json({ error: 'You are not assigned to this junction' });
      return;
    }

    const id = await ExperimentRunner.create(
      {
        junctionId: body.junctionId,
        name: body.name,
        modes: body.modes,
        durationS: body.durationS,
        demand: body.demand,
        seed: body.seed ?? seedFrom(`${body.junctionId}:${body.name}`),
      },
      user.id
    );

    // Run inline: the sandbox is isolated, so there is nothing to coordinate
    // with the live junction.
    await ExperimentRunner.run(id);

    res.status(201).json({ data: await ExperimentRunner.get(id) });
  })
);

router.post(
  '/:id/rerun',
  authorize('ADMIN'),
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const experiment = await ExperimentRunner.get(id);
    if (!experiment) {
      res.status(404).json({ error: 'Experiment not found' });
      return;
    }
    await ExperimentRunner.run(id);
    res.json({ data: await ExperimentRunner.get(id) });
  })
);

export default router;
