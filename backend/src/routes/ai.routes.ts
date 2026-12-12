import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { AiModel } from '../models/ai.model';
import { UserModel } from '../models/user.model';
import { actionsSwitchedOff, expireSuggestions } from '../lib/ai/policySwitch';
import { AiChatModel } from '../models/aiChat.model';
import { AiActionModel } from '../models/aiAction.model';
import { AuditModel } from '../models/audit.model';
import { simServer } from '../engine/simServer';
import { chat, ProviderError } from '../lib/ai/provider';
import { getCatalogue, sameHost } from '../lib/ai/catalogue';
import { runAssistant, type AssistantEvent } from '../lib/ai/assistant';
import { configPatchSchema, modelUsable, PROVIDERS, type ConfigPatch } from '../lib/ai/agentConfig';
import { SecretError } from '../lib/ai/secret';
import { emergencyStop } from '../lib/ai/emergencyStop';
import { summarize } from '../lib/ai/summary';
import { authenticate, authorize, requireUsableAccount } from '../middleware/auth';
import { canControlJunction, controllableJunctionIds } from '../lib/access';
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

/**
 * What the bot needs to know before anyone types: is there a model, is the bot
 * switched on, and is autonomy off. Readable by a maintainer, and it carries
 * no key, no base URL and nothing about the configuration itself.
 */
router.get(
  '/status',
  asyncHandler(async (_req: Request, res: Response) => {
    const config = await AiModel.getConfig();
    res.json({
      data: {
        configured: Boolean(config && modelUsable(config)),
        orb: config?.capabilities.orb ?? false,
        autonomy: config?.autonomy ?? 'off',
        // True when the saved base URL is the fake model used for demos, so
        // the panel can say so and a fake answer is never taken for a real one.
        testModel: Boolean(config && isTestModel(config.baseUrl)),
      },
    });
  })
);

const modelsQuerySchema = z.object({
  provider: z.enum(PROVIDERS).optional(),
  baseUrl: z.string().url().max(200).optional(),
  refresh: z.coerce.boolean().optional(),
});

/**
 * The models a provider offers, fetched from the provider. The draft's base
 * URL is used when given, so the list updates before anything is saved; the
 * stored key is only sent when that URL has the same host as the saved one.
 */
router.get(
  '/models',
  authorize('ADMIN'),
  validate({ query: modelsQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { provider, baseUrl, refresh } = req.query as unknown as z.infer<
      typeof modelsQuerySchema
    >;
    const config = await AiModel.getConfig();
    const chosenProvider = provider ?? config?.provider ?? 'openai';
    const chosenBaseUrl = baseUrl ?? config?.baseUrl ?? 'https://api.openai.com/v1';

    const keyAllowed = config?.apiKey ? sameHost(chosenBaseUrl, config.baseUrl) : false;
    const catalogue = await getCatalogue({
      provider: chosenProvider,
      baseUrl: chosenBaseUrl,
      apiKey: keyAllowed ? config!.apiKey : null,
      refresh,
    });
    res.json({ data: catalogue });
  })
);

/** The fake model server that ships with the backend. */
function isTestModel(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).host === 'localhost:4599';
  } catch {
    return false;
  }
}

/** The key is never returned, only whether one is set and its last four characters. */
async function publicConfig() {
  const [config, key, spend, spendBySource] = await Promise.all([
    AiModel.getPublicConfig(),
    AiModel.keyStatus(),
    AiModel.spendToday(),
    AiModel.spendBySource(),
  ]);
  return { config, ...key, spend, spendBySource };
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
        res.status(400).json({
          error: 'Set AI_KEY_SECRET (32+ characters) in backend/.env and restart the backend',
        });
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

    // Whatever this switch turned off leaves "Needs you": nobody could approve
    // it any more.
    const after = await AiModel.getPublicConfig();
    const expired =
      before && after ? await expireSuggestions(actionsSwitchedOff(before, after)) : null;
    if (expired && expired.count > 0) {
      await AuditModel.append({
        actorId: user.id,
        actorRole: user.role,
        junctionId: null,
        action: 'ai.suggestions.expired',
        after: { reason: 'switched off in AI control', ...expired },
      });
    }

    res.json({ data: await publicConfig() });
  })
);

const testDraftSchema = z
  .object({
    provider: z.enum(PROVIDERS).optional(),
    baseUrl: z.string().url().max(200).optional(),
    model: z.string().min(1).max(120).optional(),
    apiKey: z.string().min(1).max(400).optional(),
  })
  .strict();

/** Whether a reply is a JSON object, with any code fence stripped. */
function isJsonObject(content: string): boolean {
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const text = (fenced ? fenced[1] : content).trim();
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null;
  } catch {
    return false;
  }
}

const NETWORK_SUMMARY_TOOL = {
  type: 'function' as const,
  function: {
    name: 'get_network_summary',
    description: 'Returns a summary of the junction network.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
};

/**
 * Tests a connection — the saved one, or a draft the operator has not saved
 * yet, so "paste a key, test, then save" works.
 *
 * Three separate checks, each allowed to fail on its own: a model that cannot
 * call tools is still a working connection, and a model that will not answer
 * in JSON is still one the assistant can use.
 *
 * The stored key is only ever sent to the host it was saved for.
 */
router.post(
  '/test',
  authorize('ADMIN'),
  validate({ body: testDraftSchema.optional() }),
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const draft = (req.body ?? {}) as z.infer<typeof testDraftSchema>;
    const config = await AiModel.getConfig();

    const provider = draft.provider ?? config?.provider ?? 'openai';
    const baseUrl = draft.baseUrl ?? config?.baseUrl ?? '';
    const model = draft.model ?? config?.model ?? '';
    if (!baseUrl || !model) {
      res.status(400).json({ error: 'A base URL and a model are needed to test a connection' });
      return;
    }

    const storedKeyAllowed = Boolean(config?.apiKey) && sameHost(baseUrl, config!.baseUrl);
    const apiKey = draft.apiKey ?? (storedKeyAllowed ? config!.apiKey : null);

    const result = {
      connected: false,
      latencyMs: 0,
      model,
      json: false,
      tools: false,
      toolsReason: null as string | null,
      error: null as string | null,
      kind: null as string | null,
    };

    // a) does it answer at all
    try {
      const response = await chat({
        baseUrl,
        apiKey,
        model,
        system: 'You are a connectivity check. Answer with one word.',
        user: 'Reply with the word OK',
        maxTokens: 512,
        timeoutMs: 30_000,
      });
      result.latencyMs = response.latencyMs;
      result.connected = response.content.trim() !== '' || response.toolCalls.length > 0;
      if (!result.connected) {
        result.error = 'The model answered with nothing';
        result.kind = 'malformed';
      }
    } catch (err) {
      result.error =
        err instanceof ProviderError ? err.message : 'The provider could not be reached';
      result.kind = err instanceof ProviderError ? err.kind : 'timeout';
    }

    // b) does it answer in JSON
    if (result.connected) {
      try {
        const ask = (jsonMode: boolean) =>
          chat({
            baseUrl,
            apiKey,
            model,
            system: 'Reply with a JSON object of the form {"ok": true} and nothing else.',
            user: 'ping',
            jsonMode,
            maxTokens: 512,
            timeoutMs: 30_000,
          });
        let response;
        try {
          response = await ask(true);
        } catch (err) {
          // Some models refuse response_format outright; ask again without it.
          if (!(err instanceof ProviderError) || err.kind !== 'request') throw err;
          response = await ask(false);
        }
        result.json = isJsonObject(response.content);
      } catch {
        result.json = false;
      }
    }

    // c) can it call a tool
    if (result.connected) {
      try {
        const response = await chat({
          baseUrl,
          apiKey,
          model,
          system: 'Use the provided tool to answer.',
          user: 'What is the network status?',
          tools: [NETWORK_SUMMARY_TOOL],
          maxTokens: 512,
          timeoutMs: 30_000,
        });
        result.tools = response.toolCalls.some((call) => call.name === 'get_network_summary');
        if (!result.tools) result.toolsReason = 'the model answered without calling a tool';
      } catch (err) {
        result.tools = false;
        result.toolsReason =
          err instanceof ProviderError ? err.message : 'tool calling is not available';
      }
    }

    // The assistant reads this to decide whether it can offer tools at all, and
    // only for the model that is actually saved.
    if (result.connected && config && provider === config.provider && model === config.model) {
      await AiModel.setToolSupport(result.tools);
    }

    await AuditModel.append({
      actorId: user.id,
      actorRole: user.role,
      junctionId: null,
      action: 'ai.test',
      after: { ...result, provider, baseUrl },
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

const summaryQuery = z.object({
  preset: z.enum(['today', '7d', 'month', 'day', 'range']).default('today'),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});

/**
 * A period summary, straight from the database. The card's period buttons call
 * this, so switching period never costs a model call.
 */
router.get(
  '/summary',
  validate({ query: summaryQuery }),
  asyncHandler(async (req: Request, res: Response) => {
    const query = req.query as unknown as z.infer<typeof summaryQuery>;
    const user = req.user!;
    res.json({
      data: await summarize({
        ...query,
        junctionIds: await controllableJunctionIds(user.id, user.role),
      }),
    });
  })
);

const chatSchema = z
  .object({
    conversationId: z
      .string()
      .regex(/^\d{1,18}$/)
      .optional(),
    message: z.string().trim().min(1).max(2000),
    context: z
      .object({
        route: z.string().min(1).max(120),
        junctionCode: z.string().min(1).max(16).optional(),
        // The language the console is in, so the answer is written in it.
        locale: z.enum(['en', 'zh', 'ja', 'ko']).default('en'),
        // The theme the console is in, so a question about it can be answered.
        theme: z.enum(['dark', 'light', 'system']).default('dark'),
      })
      .strict(),
  })
  .strict();

/** How many earlier turns are replayed to the model. */
const HISTORY_MESSAGES = 10;

/**
 * One turn of the assistant, streamed.
 *
 * The events are the tool calls as they start and finish, the answer as it
 * arrives, and a card for every proposal the turn created. A proposal is a row
 * in the inbox; nothing in this route can change a signal.
 */
router.post(
  '/chat',
  validate({ body: chatSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const body = req.body as z.infer<typeof chatSchema>;

    const config = await AiModel.getConfig();
    if (!config || !modelUsable(config)) {
      res.status(409).json({ error: 'No model is configured' });
      return;
    }
    if (!config.capabilities.orb) {
      res.status(403).json({ error: 'The assistant is turned off in AI control' });
      return;
    }

    let conversationId = body.conversationId;
    if (conversationId) {
      const existing = await AiChatModel.get(conversationId, user.id);
      if (!existing) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }
    } else {
      conversationId = await AiChatModel.create(user.id, body.message.slice(0, 80));
    }

    const stored = await AiChatModel.messages(conversationId, HISTORY_MESSAGES);
    const history = stored
      .filter((message) => message.content.trim() !== '')
      .map((message) => ({ role: message.role, content: message.content }));

    // What the person decided since the last turn, so the model does not
    // propose the same change again.
    const lastAt = stored.length > 0 ? new Date(stored[stored.length - 1].created_at) : null;
    const decided = (await AiActionModel.listForConversation(conversationId)).filter(
      (action) => action.decidedAt && (!lastAt || new Date(action.decidedAt) > lastAt)
    );
    const notes = decided.map(
      (action) =>
        `action #${action.id} (${action.kind}) was ${
          action.status === 'executed' ? 'approved and executed' : action.status
        }`
    );
    const experimentRuns = await AiChatModel.countToolCalls(conversationId, 'run_experiment');
    const used = await AiChatModel.toolNames(conversationId);
    await AiChatModel.addMessage(conversationId, 'user', body.message);

    const { apiKey, ...publicConfig } = config;

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    let open = true;
    req.on('close', () => {
      open = false;
    });
    const write = (event: string, data: unknown): void => {
      if (open && !res.writableEnded)
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    write('meta', { conversationId });

    const result = await runAssistant({
      ctx: {
        userId: user.id,
        role: user.role,
        junctionIds: await controllableJunctionIds(user.id, user.role),
        permissions: user.role === 'ADMIN' ? [] : await UserModel.permissions(user.id),
        config: publicConfig,
        conversationId,
        experimentRuns,
        locale: body.context.locale,
        theme: body.context.theme,
      },
      message: body.message,
      history,
      route: body.context.route,
      junctionCode: body.context.junctionCode ?? null,
      locale: body.context.locale,
      toolSupport: config.toolsSupported,
      notes,
      used,
      connection: {
        baseUrl: config.baseUrl,
        apiKey,
        model: config.model,
        free: config.provider === 'ollama',
      },
      emit: (event: AssistantEvent) => {
        if (event.type === 'tool') {
          write(
            'tool',
            event.phase === 'start'
              ? { phase: event.phase, name: event.name, args: event.args }
              : { phase: event.phase, name: event.name, ok: event.ok }
          );
        } else if (event.type === 'text') {
          write('text', { delta: event.delta });
        } else if (event.type === 'proposal') {
          write('proposal', { suggestionId: event.suggestionId, title: event.title });
        } else if (event.type === 'action') {
          write('action', { actionId: event.actionId });
        } else if (event.type === 'card') {
          // The event's name is what the client dispatches on, so the card's
          // own kind travels as cardType.
          write('card', { cardType: event.cardType, payload: event.payload });
        } else if (event.type === 'preferences') {
          write('preferences', {
            ...(event.locale ? { locale: event.locale } : {}),
            ...(event.theme ? { theme: event.theme } : {}),
          });
        } else if (event.type === 'open-settings') {
          write('open-settings', {});
        } else if (event.type === 'navigate') {
          write('navigate', {
            href: event.href,
            title: event.title,
            path: event.path,
            ...(event.note ? { note: event.note } : {}),
          });
        } else if (event.type === 'refusal') {
          write('refusal', { items: event.items });
        } else {
          write('error', { message: event.message, kind: event.kind });
        }
      },
    });

    const saved = await AiChatModel.addMessage(
      conversationId,
      'assistant',
      result.answer,
      result.toolCalls,
      result.proposals
    );
    write('done', { conversationId, messageId: saved.id, stop: result.stop });
    res.end();
  })
);

/** This account's conversations, newest first. */
router.get(
  '/conversations',
  validate({ query: limitSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { limit } = req.query as unknown as z.infer<typeof limitSchema>;
    res.json({ data: await AiChatModel.listFor(req.user!.id, limit) });
  })
);

/** One conversation and its messages. Only the owner can read it. */
router.get(
  '/conversations/:id',
  validate({ params: z.object({ id: z.string().regex(/^\d{1,18}$/) }) }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as { id: string };
    const conversation = await AiChatModel.get(id, req.user!.id);
    if (!conversation) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    res.json({ data: { conversation, messages: await AiChatModel.messages(id, 50) } });
  })
);

export default router;
