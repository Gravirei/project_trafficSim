import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { alertEngine } from '../engine/alertEngine';
import { authenticate, requireUsableAccount } from '../middleware/auth';
import { canControlJunction, controllableJunctionIds } from '../lib/access';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';

const router = Router();

router.use(authenticate, requireUsableAccount);

const querySchema = z.object({
  state: z.enum(['open', 'acknowledged', 'resolved']).optional(),
});

const ackSchema = z.object({ note: z.string().max(500).nullable().optional() }).strict();

export { querySchema, ackSchema };

router.get(
  '/',
  validate({ query: querySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { state } = req.query as z.infer<typeof querySchema>;
    const user = req.user!;

    // An administrator sees every alert; a maintainer sees only the junctions
    // they control. An empty assignment list means no alerts, not all of them.
    const junctionIds = await controllableJunctionIds(user.id, user.role);
    res.json({ data: await alertEngine.list({ junctionIds, state }) });
  })
);

router.post(
  '/:id/acknowledge',
  validate({ params: z.object({ id: z.coerce.number().int().positive() }), body: ackSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const { note } = req.body as z.infer<typeof ackSchema>;
    const user = req.user!;

    const alert = await alertEngine.findById(String(id));

    // Existence and scope answer identically, so probing ids cannot map the
    // alert table.
    if (!alert || !(await canControlJunction(user.id, user.role, alert.junction_id))) {
      res.status(404).json({ error: 'Alert not found' });
      return;
    }

    const result = await alertEngine.acknowledge(String(id), user.id, note ?? null);
    if (!result.ok) {
      res.status(400).json({ error: result.reason });
      return;
    }

    res.json({ ok: true });
  })
);

export default router;
