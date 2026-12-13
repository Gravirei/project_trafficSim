import { Router, Request, Response } from 'express';
import { timingOverview } from '../lib/timing/overview';
import { asyncHandler } from '../lib/errors';

const router = Router();

/** Every junction the reader may see, with the load its plan carries. */
router.get(
  '/overview',
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    res.json({ data: await timingOverview({ id: user.id, role: user.role }) });
  })
);

export default router;
