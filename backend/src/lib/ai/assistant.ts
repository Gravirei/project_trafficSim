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
import { dataBlock, systemPrompt, CARD_RULE } from './prompt';
import { callTool, selectTools, shortArgs } from './tools';
import { maintainerContext } from './tools/console';
import type { ChatTool } from './provider';
import { findJunctionByCode } from './tools/lookup';
import { catalogueModel } from './catalogue';
import type { ToolContext } from './tools/types';
import type { I18nText } from '../i18n/text';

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
  /** A card the server built. The panel renders it from the action, never from text. */
  | { type: 'action'; actionId: string }
  /** A card the server built, such as a period summary. */
  | { type: 'card'; cardType: string; payload: unknown }
  /** The reader's own language and/or theme, which the panel applies at once. */
  | { type: 'preferences'; locale?: string; theme?: string }
  /** The sidebar's settings menu, for a page that does not exist. */
  | { type: 'open-settings' }
  /** A page the assistant offered to open, with the filters already in the link. */
  | { type: 'navigate'; href: string; title: I18nText; path: string; note?: I18nText }
  /** Something the assistant can never do; the panel shows one refusal card. */
  | { type: 'refusal'; items: RefusalItem[] }
  | { type: 'error'; message: string; kind: string | null };

/** One thing the assistant can never do. A turn's refusals travel together. */
export interface RefusalItem {
  topic: string;
  title: I18nText;
  explanation: I18nText;
  tabs: Array<{ label: string; tab: string }>;
}

export type ModelCall = (request: ChatRequest) => Promise<ChatResponse>;

export interface AssistantOptions {
  ctx: ToolContext;
  message: string;
  /** Earlier turns of this conversation, oldest first. */
  history: ChatMessage[];
  route: string;
  junctionCode?: string | null;
  /** The language the reader is using, so the answer is written in it. */
  locale?: string;
  /** Whether the configured model can call tools at all. */
  toolSupport: boolean;
  /** One line per action decided since the last turn, so the model does not repeat itself. */
  notes?: string[];
  /** Tools this conversation has already called. */
  used?: string[];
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
  /** The cards this turn created, in the order they were proposed. */
  actions: string[];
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

/** Roughly how many characters a model sees as one token. */
const CHARS_PER_TOKEN = 4;
/** The share of the context window a prompt may use before it is trimmed. */
const CONTEXT_SHARE = 0.9;
/** What a model is assumed to take when nothing says otherwise. */
const DEFAULT_CONTEXT = 128_000;
/** A tool result is never cut below this many characters. */
const MIN_TOOL_RESULT = 200;

function promptChars(messages: ChatMessage[]): number {
  return messages.reduce(
    (sum, message) => sum + (typeof message.content === 'string' ? message.content.length : 0),
    0
  );
}

/**
 * Makes a prompt fit the model's context window.
 *
 * The oldest history turns go first, because they are the least likely to
 * matter to the question being asked; the system message and the question
 * itself always stay. If that is not enough, the longest tool result is cut
 * down, because one big result is what usually blows a prompt past the limit.
 */
function fitToContext(
  messages: ChatMessage[],
  contextLength: number
): { messages: ChatMessage[]; dropped: number; trimmed: number } {
  const limit = Math.floor(contextLength * CONTEXT_SHARE * CHARS_PER_TOKEN);
  if (promptChars(messages) <= limit) return { messages, dropped: 0, trimmed: 0 };

  const list = [...messages];
  let dropped = 0;
  let trimmed = 0;

  while (promptChars(list) > limit) {
    const question = list.map((message) => message.role).lastIndexOf('user');
    const index = list.findIndex(
      (message, i) => i > 0 && i < question && message.role !== 'system'
    );
    if (index === -1) break;
    list.splice(index, 1);
    dropped++;
  }

  while (promptChars(list) > limit) {
    let longest = -1;
    let longestLength = 0;
    list.forEach((message, i) => {
      if (message.role === 'tool' && message.content.length > longestLength) {
        longest = i;
        longestLength = message.content.length;
      }
    });
    if (longest === -1 || longestLength <= MIN_TOOL_RESULT) break;
    const keep = Math.max(MIN_TOOL_RESULT, Math.floor(longestLength / 2));
    list[longest] = {
      ...list[longest],
      content: `${list[longest].content.slice(0, keep)}\n… (trimmed to fit the context window)`,
    };
    trimmed++;
  }

  return { messages: list, dropped, trimmed };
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
    actions: [],
    costUsd: 0,
    promptTokens: 0,
    outputTokens: 0,
    stop: 'answer',
  };

  /** However many times the model refuses, the turn shows one card listing them. */
  const refusals: RefusalItem[] = [];
  /** Whether this turn put a card on screen, which limits the answer to a sentence. */
  let cardShown = false;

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
      inputState: {
        question: opts.message,
        route: opts.route,
        // Only the call that produced the answer can have been cut short.
        truncated: response.toolCalls.length === 0 && response.finishReason === 'length',
      },
      proposed,
      applied: null,
      accepted: true,
      promptTokens: response.promptTokens,
      outputTokens: response.outputTokens,
      costUsd,
      costEstimated: response.costEstimated,
      costSource: response.costSource,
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

  const modelMeta = config.modelMeta[opts.connection.model];
  const contextLength =
    modelMeta?.contextLength ??
    catalogueModel(opts.connection.baseUrl, opts.connection.model)?.contextLength ??
    DEFAULT_CONTEXT;

  /** One model call, with the spend cap in front of it. */
  const ask = async (messages: ChatMessage[], tools: ChatTool[] | undefined) => {
    if (Number((await AiModel.spendToday()).spent_usd) >= config.dailyCapUsd) return null;

    const fitted = fitToContext(messages, contextLength);
    if (fitted.dropped > 0 || fitted.trimmed > 0) {
      logger.info(
        { dropped: fitted.dropped, trimmed: fitted.trimmed, contextLength },
        'trimmed the prompt to fit the context window'
      );
    }

    const response = await send({
      baseUrl: opts.connection.baseUrl,
      apiKey: opts.connection.apiKey,
      model: opts.connection.model,
      modelMeta,
      messages: fitted.messages,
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
    if (outcome.action) {
      result.actions.push(outcome.action.id);
      cardShown = true;
      emit({ type: 'action', actionId: outcome.action.id });
    }
    if (outcome.card) {
      cardShown = true;
      emit({ type: 'card', cardType: outcome.card.type, payload: outcome.card.payload });
    }
    if (outcome.preferences) {
      // Nothing is written here: the panel applies it and the client saves it,
      // so the browser and the account can never disagree about who wrote what.
      emit({
        type: 'preferences',
        ...(outcome.preferences.locale ? { locale: outcome.preferences.locale } : {}),
        ...(outcome.preferences.theme ? { theme: outcome.preferences.theme } : {}),
      });
    }
    if (outcome.openSettings) emit({ type: 'open-settings' });
    if (outcome.navigate) {
      emit({
        type: 'navigate',
        href: outcome.navigate.href,
        title: outcome.navigate.title,
        path: outcome.navigate.path,
        ...(outcome.navigate.note ? { note: outcome.navigate.note } : {}),
      });
    }
    if (outcome.refusal && !refusals.some((entry) => entry.topic === outcome.refusal?.topic)) {
      refusals.push(outcome.refusal);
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

  const { specs, groups } = opts.toolSupport
    ? await selectTools(ctx, { route: opts.route, message: opts.message, used: opts.used ?? [] })
    : { specs: [], groups: [] as string[] };

  const system =
    systemPrompt({
      route: opts.route,
      junctionCode: junction?.code ?? null,
      autonomy: config.autonomy,
      tools: opts.toolSupport,
      locale: opts.locale,
      timing: specs.some((spec) => spec.function.name === 'get_timing'),
    }) +
    (opts.notes && opts.notes.length > 0
      ? `\n\nSince your last answer, the person decided these cards. Do not propose them again:\n${opts.notes
          .map((note) => `- ${note}`)
          .join('\n')}`
      : '');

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
        if (response.finishReason === 'length') {
          result.answer +=
            '\n\n(The answer was cut short — raise Max tokens in AI control → Budget.)';
        }
      }
      await stream(result.answer);
      return result;
    }

    // A request about the people who maintain the network starts with their
    // names and the zones already in front of the model, so it does not spend
    // a call looking them up. The roster is administrator work, like its tools.
    const aboutPeople = groups.some(
      (group) => group === 'maintainers' || group === 'actions:people'
    );
    const context = ctx.role === 'ADMIN' && aboutPeople ? await maintainerContext() : null;

    const messages: ChatMessage[] = [
      { role: 'system', content: system },
      ...opts.history,
      {
        role: 'user',
        content: context ? `${opts.message}\n\n${dataBlock('context', context)}` : opts.message,
      },
    ];
    let calls = 0;
    let cardRuleApplied = false;

    for (;;) {
      if (cardShown && !cardRuleApplied) {
        cardRuleApplied = true;
        messages[0] = { ...messages[0], content: `${messages[0].content}\n\n${CARD_RULE}` };
      }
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
        if (response.finishReason === 'length') {
          result.answer +=
            '\n\n(The answer was cut short — raise Max tokens in AI control → Budget.)';
        }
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

  if (refusals.length > 0) emit({ type: 'refusal', items: refusals });
  await stream(result.answer || 'I could not produce an answer to that. Nothing was changed.');
  return result;
}
