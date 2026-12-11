import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { UserModel } from '../models/user.model';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';

const router = Router();

/**
 * The reader's own language and theme.
 *
 * These are personal settings, so the route is open to every signed-in
 * account, including one still held on its forced password change: the form it
 * has to fill in is easier to read in the language it chose. Nothing here takes
 * an id, so there is no way to name another account's row.
 */

export const preferencesSchema = z
  .object({
    locale: z.enum(['en', 'ja', 'zh', 'ko']).optional(),
    theme: z.enum(['dark', 'light', 'system']).optional(),
  })
  .strict();

router.get(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ data: await UserModel.preferences(req.user!.id) });
  })
);

router.patch(
  '/',
  validate({ body: preferencesSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const patch = req.body as z.infer<typeof preferencesSchema>;
    res.json({ data: await UserModel.setPreferences(req.user!.id, patch) });
  })
);

export default router;
