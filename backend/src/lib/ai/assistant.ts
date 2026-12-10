import { AiModel } from '../../models/ai.model';
import { InboxModel } from '../../models/inbox.model';
import { logger } from '../../config/logger';
import {
  chat as providerChat,
  ProviderError,
  type ChatMessage,
  type ChatRequest,
  type ChatResponse,
} from './provider';
import { dataBlock, systemPrompt } from './prompt';
import { callTool, shortArgs, toolSpecs } from './tools';
import { findJunctionByCode } from './tools/lookup';
import type { ToolContext } from './tools/types';

/**
 * One turn of the assistant.
 *
 * The model is given tools and a set of rules; everything it answers with is
 * read back to the caller as events. Nothing the model writes reaches a
 * junction from here: the only writing tools create inbox rows, and a change
 * happens later, when a person approves one.
 */

const MAX_TOOL_CALLS = 6;
/** Characters per streamed chunk, and the pause between them. */
const CHUNK = 28;
const CHUNK_DELAY_MS = 12;

export type AssistantEvent =
  | { type: 'tool'; phase: 'start'; name: string; args: string }
  | { type: 'tool'; phase: 'end'; name: string; ok: boolean }
  | { type: 'text'; delta: string }
  | { type: 'proposal'; suggestionId: string; title: string }
  | { type: 'error'; message: string; kind: string | null };

export type ModelCall = (request: ChatRequest) => Promise<ChatResponse>;

export interface AssistantOptions {
  ctx: ToolContext;
  message: string;
  /** Earlier turns of this conversation, oldest first. */
  history: ChatMessage[];
  route: string;
  junctionCode?: string | null;
  /** Whether the configured model can call tools at all. */
  toolSupport: boolean;
  connection: {
    baseUrl: string;
    apiKey: string | null;
    model: string;
    /** A local model costs nothing. */
    free: boolean;
  };
  emit: (event: AssistantEvent) => void;
  /** Injectable for tests; the route uses the real provider. */
  send?: ModelCall;
  chunkDelayMs?: number;
}

export interface AssistantResult {
  answer: string;
  toolCalls: Array<{ name: string; args: Record<string, unknown>; ok: boolean }>;
  proposals: string[];
  costUsd: number;
  promptTokens: number;
  outputTokens: number;
  stop: 'answer' | 'tool-limit' | 'cap' | 'error';
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Tells the inbox once that today's spend has passed the warning level. */
async function budgetNotice(spent: number, cap: number, warnPct: number): Promise<void> {
  const day = new Date().toISOString().slice(0, 10);
  await InboxModel.upsertIncident({
    key: `budget:warn:${day}`,
    kind: 'notice',
    title: `AI spend has passed ${warnPct}% of today's cap`,
    severity: 'info',
    rules: [],
    junctionIds: [],
    analysis: `The assistant has spent $${spent.toFixed(2)} of today's $${cap.toFixed(2)} cap. It stops at the cap.`,
    confidence: 1,
    steps: [
      'Review the spend in AI control, under Budget',
      'Raise the cap, or leave it and let it stop there',
    ],
  });
}

export async function runAssistant(opts: AssistantOptions): Promise<AssistantResult> {
  const { ctx, emit } = opts;
  const config = ctx.config;
  const send = opts.send ?? providerChat;
  const delay = opts.chunkDelayMs ?? CHUNK_DELAY_MS;

  const result: AssistantResult = {
    answer: '',
    toolCalls: [],
    proposals: [],
    costUsd: 0,
    promptTokens: 0,
    outputTokens: 0,
    stop: 'answer',
  };

  const junction = opts.junctionCode ? await findJunctionByCode(opts.junctionCode) : null;
  const junctionId =
    junction && (ctx.junctionIds === null || ctx.junctionIds.includes(junction.id))
      ? junction.id
      : null;

  const spendBefore = Number((await AiModel.spendToday()).spent_usd);
  const threshold = (config.dailyCapUsd * config.warnPct) / 100;
  let warned = spendBefore >= threshold;

  const record = async (response: ChatResponse, proposed: unknown): Promise<void> => {
    const costUsd = response.costUsd;
    result.costUsd += costUsd;
    result.promptTokens += response.promptTokens;
    result.outputTokens += response.outputTokens;

    await AiModel.recordDecision({
      junctionId,
      inputState: { question: opts.message, route: opts.route },
      proposed,
      applied: null,
      accepted: true,
      promptTokens: response.promptTokens,
      outputTokens: response.outputTokens,
      costUsd,
      costEstimated: response.costEstimated,
      latencyMs: response.latencyMs,
      source: 'assistant',
    });

    if (!warned) {
      const spent = Number((await AiModel.spendToday()).spent_usd);
      if (spent >= threshold) {
        warned = true;
        await budgetNotice(spent, config.dailyCapUsd, config.warnPct);
      }
    }
  };

  /** One model call, with the spend cap in front of it. */
  const ask = async (messages: ChatMessage[], tools: ReturnType<typeof toolSpecs> | undefined) => {
    if (Number((await AiModel.spendToday()).spent_usd) >= config.dailyCapUsd) return null;
    const response = await send({
      baseUrl: opts.connection.baseUrl,
      apiKey: opts.connection.apiKey,
      model: opts.connection.model,
      messages,
      tools,
      maxTokens: config.maxTokens,
      timeoutMs: 30_000,
    });
    await record(
      response,
      response.toolCalls.length > 0
        ? response.toolCalls.map((call) => ({ name: call.name, arguments: call.arguments }))
        : response.content.slice(0, 500)
    );
    return response;
  };

  /** Runs a tool on the caller's behalf and reports it, as the panel shows it. */
  const useTool = async (name: string, rawArguments: string) => {
    const args = parseArgs(rawArguments);
    emit({ type: 'tool', phase: 'start', name, args: shortArgs(args) });
    const outcome = await callTool(name, ctx, rawArguments);
    emit({ type: 'tool', phase: 'end', name, ok: outcome.ok });
    result.toolCalls.push({ name, args, ok: outcome.ok });
    if (outcome.proposal) {
      result.proposals.push(outcome.proposal.id);
      emit({
        type: 'proposal',
        suggestionId: outcome.proposal.id,
        title: outcome.proposal.title,
      });
    }
    if (name === 'run_experiment' && outcome.ok) ctx.experimentRuns++;
    return outcome;
  };

  const stream = async (text: string): Promise<void> => {
    for (let i = 0; i < text.length; i += CHUNK) {
      emit({ type: 'text', delta: text.slice(i, i + CHUNK) });
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    }
  };

  const system = systemPrompt({
    route: opts.route,
    junctionCode: junction?.code ?? null,
    autonomy: config.autonomy,
    tools: opts.toolSupport,
  });

  const spendNow = Number((await AiModel.spendToday()).spent_usd);
  if (spendNow >= config.dailyCapUsd) {
    result.stop = 'cap';
    result.answer = `The AI has reached today's spend cap of $${config.dailyCapUsd.toFixed(
      2
    )}. Raise it in AI control under Budget, or ask again tomorrow.`;
    await stream(result.answer);
    return result;
  }

  try {
    if (!opts.toolSupport) {
      // The model cannot call tools, so the server reads what the page needs
      // and hands it over in one block. The answer is still the model's; the
      // numbers are still the tools'.
      const bundle: Record<string, unknown> = {};
      const summary = await useTool('get_network_summary', '{}');
      bundle.network = summary.ok ? summary.output : { error: summary.error };
      if (opts.junctionCode) {
        const state = await useTool(
          'get_junction_state',
          JSON.stringify({ code: opts.junctionCode })
        );
        bundle.junction = state.ok ? state.output : { error: state.error };
      }

      const response = await ask(
        [
          { role: 'system', content: system },
          ...opts.history,
          { role: 'user', content: `${opts.message}\n\n${dataBlock('context', bundle)}` },
        ],
        undefined
      );
      if (!response) {
        result.stop = 'cap';
        result.answer = 'The AI reached its spend cap while answering. Try again tomorrow.';
      } else {
        result.answer = response.content;
      }
      await stream(result.answer);
      return result;
    }

    const messages: ChatMessage[] = [
      { role: 'system', content: system },
      ...opts.history,
      { role: 'user', content: opts.message },
    ];
    const specs = toolSpecs(ctx);
    let calls = 0;

    for (;;) {
      const response = await ask(messages, calls < MAX_TOOL_CALLS ? specs : undefined);
      if (!response) {
        result.stop = 'cap';
        result.answer =
          result.answer ||
          'The AI reached its spend cap part-way through this answer. What I have so far is above.';
        break;
      }

      if (response.toolCalls.length === 0) {
        result.answer = response.content;
        break;
      }
      if (calls >= MAX_TOOL_CALLS) {
        result.stop = 'tool-limit';
        result.answer =
          response.content ||
          'I used all six tool calls I am allowed in one answer and still have no conclusion. Ask me something narrower.';
        break;
      }

      messages.push({
        role: 'assistant',
        content: response.content,
        tool_calls: response.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        })),
      });

      for (const call of response.toolCalls) {
        if (calls >= MAX_TOOL_CALLS) break;
        calls++;
        const outcome = await useTool(call.name, call.arguments);
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: dataBlock(
            call.name,
            outcome.ok ? { ok: true, result: outcome.output } : { ok: false, error: outcome.error }
          ),
        });
      }

      if (calls >= MAX_TOOL_CALLS) {
        messages.push({
          role: 'user',
          content:
            'You have used all six tool calls. Answer now from what you have, and say what you could not check.',
        });
      }
    }
  } catch (err) {
    // What the provider said, in its own words, is what the operator needs.
    const failure = err instanceof ProviderError ? err : null;
    const reason = failure
      ? `${failure.kind}: ${failure.message}`
      : 'the model could not be reached';
    logger.warn({ err }, 'assistant turn failed');
    await AiModel.recordDecision({
      junctionId,
      inputState: { question: opts.message, route: opts.route },
      proposed: null,
      applied: null,
      accepted: false,
      rejectReason: reason,
      costUsd: 0,
      source: 'assistant',
    });
    result.stop = 'error';
    result.answer = failure
      ? failure.message
      : 'The model could not be reached, so I have no answer for that. Nothing was changed.';
    emit({ type: 'error', message: reason, kind: failure?.kind ?? null });
  }

  await stream(result.answer || 'I could not produce an answer to that. Nothing was changed.');
  return result;
}
