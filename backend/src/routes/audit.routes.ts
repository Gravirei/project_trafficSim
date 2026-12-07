import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { AuditModel } from '../models/audit.model';
import { authenticate, requireUsableAccount } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';
import { controllableJunctionIds } from '../lib/access';

const router = Router();

router.use(authenticate, requireUsableAccount);

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export { querySchema };

router.get(
  '/',
  validate({ query: querySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { limit, offset } = req.query as unknown as z.infer<typeof querySchema>;
    const user = req.user!;

    // Administrators see every row including account-level events. A maintainer
    // sees only rows tied to junctions they control; rows with no junction
    // (sign-ins, account changes) never match and stay hidden.
    const junctionIds = await controllableJunctionIds(user.id, user.role);

    res.json({ data: await AuditModel.list({ junctionIds, limit, offset }) });
  })
);

export default router;
