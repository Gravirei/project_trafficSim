import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { AiModel } from '../models/ai.model';
import { AiActionModel } from '../models/aiAction.model';
import { AiChatModel } from '../models/aiChat.model';
import { authenticate, requireUsableAccount } from '../middleware/auth';
import { controllableJunctionIds } from '../lib/access';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';
import {
  ActionError,
  actorFor,
  approveAction,
  cancelAction,
  fixAction,
  readAction,
  undoAction,
} from '../lib/ai/actions/service';

/**
 * The cards. An action belongs to the person who asked for it, and only they
 * or an administrator can see or decide it.
 */

const router = Router();

router.use(authenticate, requireUsableAccount);

const idParam = z.object({ id: z.string().regex(/^\d{1,18}$/) });

const approveSchema = z
  .object({
    typed: z.string().max(60).optional(),
    fields: z.record(z.string().max(40), z.string().max(300)).optional(),
  })
  .strict();

const fixSchema = z.object({ fixId: z.string().min(1).max(120) }).strict();

async function scopeFor(req: Request) {
  const user = req.user!;
  const [config, junctionIds] = await Promise.all([
    AiModel.getPublicConfig(),
    controllableJunctionIds(user.id, user.role),
  ]);
  if (!config) throw new ActionError(409, 'No model is configured');
  return { config, junctionIds };
}

/** Runs one action call and turns a refusal into the response it belongs in. */
function handle(res: Response, err: unknown): boolean {
  if (!(err instanceof ActionError)) return false;
  res.status(err.status).json({ error: err.message });
  return true;
}

const listQuery = z.object({ conversationId: z.string().regex(/^\d{1,18}$/) });

/** Every card a conversation produced, with its real status, so a reload restores them. */
router.get(
  '/',
  validate({ query: listQuery }),
  asyncHandler(async (req: Request, res: Response) => {
    const { conversationId } = req.query as unknown as z.infer<typeof listQuery>;
    const conversation = await AiChatModel.get(conversationId, req.user!.id);
    if (!conversation) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    await AiActionModel.expireStale();
    res.json({ data: await AiActionModel.listForConversation(conversationId) });
  })
);

router.get(
  '/:id',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    try {
      await AiActionModel.expireStale();
      const action = await readAction(await actorFor(req.user!.id, req.user!.role), id);
      res.json({ data: action });
    } catch (err) {
      if (!handle(res, err)) throw err;
    }
  })
);

router.post(
  '/:id/fix',
  validate({ params: idParam, body: fixSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    const { fixId } = req.body as z.infer<typeof fixSchema>;
    try {
      const actor = await actorFor(req.user!.id, req.user!.role);
      const { config, junctionIds } = await scopeFor(req);
      res.json({ data: await fixAction(actor, id, fixId, config, junctionIds) });
    } catch (err) {
      if (!handle(res, err)) throw err;
    }
  })
);

router.post(
  '/:id/approve',
  validate({ params: idParam, body: approveSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    const body = req.body as z.infer<typeof approveSchema>;
    try {
      const actor = await actorFor(req.user!.id, req.user!.role);
      const { config, junctionIds } = await scopeFor(req);
      const approval = await approveAction(actor, id, body, config, junctionIds);
      // The link or the password is in this response and nowhere else.
      res.json({ data: approval });
    } catch (err) {
      if (!handle(res, err)) throw err;
    }
  })
);

router.post(
  '/:id/cancel',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    try {
      const actor = await actorFor(req.user!.id, req.user!.role);
      res.json({ data: await cancelAction(actor, id) });
    } catch (err) {
      if (!handle(res, err)) throw err;
    }
  })
);

router.post(
  '/:id/undo',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    try {
      const actor = await actorFor(req.user!.id, req.user!.role);
      const { config, junctionIds } = await scopeFor(req);
      res.json({ data: await undoAction(actor, id, config, junctionIds) });
    } catch (err) {
      if (!handle(res, err)) throw err;
    }
  })
);

export default router;
