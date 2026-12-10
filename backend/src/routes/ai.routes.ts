import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { AiModel } from '../models/ai.model';
import { AuditModel } from '../models/audit.model';
import { simServer } from '../engine/simServer';
import { chat, ProviderError } from '../lib/ai/provider';
import { configPatchSchema, modelUsable, type ConfigPatch } from '../lib/ai/agentConfig';
import { SecretError } from '../lib/ai/secret';
import { emergencyStop } from '../lib/ai/emergencyStop';
import { authenticate, authorize, requireUsableAccount } from '../middleware/auth';
import { canControlJunction } from '../lib/access';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';

const router = Router();

router.use(authenticate, requireUsableAccount);

const limitSchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });

const performanceSchema = z
  .object({
    window: z.enum(['1h', '6h', '24h', '7d']).default('24h'),
  })
  .strict();

const WINDOW_MINUTES: Record<string, number> = { '1h': 60, '6h': 360, '24h': 1440, '7d': 10080 };

export { configPatchSchema };

/** The key is never returned, only whether one is set and its last four characters. */
async function publicConfig() {
  const [config, key, spend] = await Promise.all([
    AiModel.getPublicConfig(),
    AiModel.keyStatus(),
    AiModel.spendToday(),
  ]);
  return { config, ...key, spend };
}

router.get(
  '/config',
  authorize('ADMIN'),
  asyncHandler(async (_req: Request, res: Response) => {
    res.json({ data: await publicConfig() });
  })
);

router.put(
  '/config',
  authorize('ADMIN'),
  validate({ body: configPatchSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const patch = req.body as ConfigPatch;
    const user = req.user!;
    const before = await AiModel.getPublicConfig();

    try {
      await AiModel.updateConfig(patch);
    } catch (err) {
      if (err instanceof SecretError) {
        res.status(400).json({ error: err.message });
        return;
      }
      throw err;
    }

    // The key itself is never written to the audit log.
    const { apiKey: _key, ...auditable } = patch;
    await AuditModel.append({
      actorId: user.id,
      actorRole: user.role,
      junctionId: null,
      action: 'ai.config',
      before,
      after: { ...auditable, apiKey: patch.apiKey === undefined ? undefined : 'replaced' },
    });

    res.json({ data: await publicConfig() });
  })
);

/**
 * Sends a tiny prompt and reports what came back: how long it took, whether the
 * reply was valid JSON, and whether the model can call tools at all. Small
 * local models often cannot, and the assistant falls back when they cannot.
 */
router.post(
  '/test',
  authorize('ADMIN'),
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const config = await AiModel.getConfig();
    if (!config || !modelUsable(config)) {
      res.status(400).json({ error: 'No API key is set' });
      return;
    }

    const result = {
      ok: false,
      latencyMs: 0,
      validJson: false,
      toolCalls: false,
      model: config.model,
      error: null as string | null,
    };

    try {
      const response = await chat({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        model: config.model,
        system: 'Reply with a JSON object of the form {"ok": true}.',
        user: 'ping',
        jsonMode: true,
        maxTokens: 32,
        timeoutMs: 10_000,
      });
      result.latencyMs = response.latencyMs;
      try {
        const parsed: unknown = JSON.parse(response.content);
        result.validJson = typeof parsed === 'object' && parsed !== null;
      } catch {
        result.validJson = false;
      }

      const tools = await chat({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        model: config.model,
        system: 'Use the provided tool to answer.',
        user: 'What is the network status?',
        tools: [
          {
            type: 'function',
            function: {
              name: 'get_network_summary',
              description: 'Returns a summary of the junction network.',
              parameters: { type: 'object', properties: {}, additionalProperties: false },
            },
          },
        ],
        maxTokens: 64,
        timeoutMs: 10_000,
      });
      result.toolCalls = tools.toolCalls.some((call) => call.name === 'get_network_summary');
      result.ok = result.validJson;
    } catch (err) {
      result.error =
        err instanceof ProviderError ? `${err.kind}: ${err.message}` : 'provider error';
    }

    await AuditModel.append({
      actorId: user.id,
      actorRole: user.role,
      junctionId: null,
      action: 'ai.test',
      after: result,
    });

    res.json({ data: result });
  })
);

/** The emergency stop. Autonomy goes off and every AI change is reverted. */
router.post(
  '/stop',
  authorize('ADMIN'),
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const result = await emergencyStop({ id: user.id, role: user.role });
    res.json({ data: { ...result, config: await publicConfig() } });
  })
);

/** Is the AI helping? Median wait at AI-mode junctions against matched adaptive ones. */
router.get(
  '/performance',
  authorize('ADMIN'),
  validate({ query: performanceSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { window } = req.query as unknown as z.infer<typeof performanceSchema>;
    const to = new Date();
    const from = new Date(to.getTime() - WINDOW_MINUTES[window] * 60_000);
    res.json({ data: await AiModel.performance({ from, to }), meta: { window } });
  })
);

/** Configuration changes, from the audit log. */
router.get(
  '/config/history',
  authorize('ADMIN'),
  validate({ query: limitSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { limit } = req.query as unknown as z.infer<typeof limitSchema>;
    res.json({ data: await AiModel.configHistory(limit) });
  })
);

router.get(
  '/decisions',
  authorize('ADMIN'),
  validate({ query: limitSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { limit } = req.query as unknown as z.infer<typeof limitSchema>;
    res.json({ data: await AiModel.recentDecisions(limit) });
  })
);

/**
 * Decisions for one junction. An administrator sees any junction; a maintainer
 * sees the junctions they control, because the reasoning is operational detail.
 */
router.get(
  '/decisions/:id',
  validate({ params: z.object({ id: z.string().min(1).max(32) }), query: limitSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as { id: string };
    const { limit } = req.query as unknown as z.infer<typeof limitSchema>;
    const user = req.user!;

    if (!(await canControlJunction(user.id, user.role, id))) {
      res.status(403).json({ error: 'You are not assigned to this junction' });
      return;
    }

    res.json({ data: await AiModel.decisionsFor(id, limit) });
  })
);

/** On-demand review, for the operator's "Explain" action. */
router.post(
  '/explain/:id',
  validate({ params: z.object({ id: z.string().min(1).max(32) }) }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as { id: string };
    const user = req.user!;

    if (!(await canControlJunction(user.id, user.role, id))) {
      res.status(403).json({ error: 'You are not assigned to this junction' });
      return;
    }
    if (!simServer.has(id)) {
      res.status(404).json({ error: `junction not found: ${id}` });
      return;
    }

    const outcome = await simServer.explain(id);
    res.json({ data: outcome });
  })
);

export default router;
