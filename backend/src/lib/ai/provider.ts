import type { ModelMeta, ModelPrice } from './agentConfig';

/**
 * OpenAI-compatible chat adapter.
 *
 * Deliberately small: one request, one response, no SDK. The base URL and key
 * come from configuration and the key never leaves the server — and never
 * appears in an error, a log line or a response.
 *
 * `tools` is supported because the assistant needs it, and because the
 * connection test has to be able to say whether a model can call tools at all
 * — small local models often cannot.
 */

export interface ChatTool {
  type: 'function';
  function: { name: string; description: string; parameters: unknown };
}

export interface ChatToolCall {
  id: string;
  name: string;
  /** Raw JSON text as the model wrote it; the caller parses and validates it. */
  arguments: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_call_id?: string;
  tool_calls?: unknown[];
}

export interface ChatRequest {
  baseUrl: string;
  /** Null for a local model server, which needs no credential. */
  apiKey: string | null;
  model: string;
  /** What the operator entered for this model: its list price and context. */
  modelMeta?: ModelMeta;
  /** When the call is made, for off-peak pricing. Tests pass their own. */
  now?: Date;
  /** The single-turn form. Omit both when `messages` is given. */
  system?: string;
  user?: string;
  /** When given, the model may answer by calling one of these. */
  tools?: ChatTool[];
  /** Full message list, for a multi-turn tool round trip. */
  messages?: ChatMessage[];
  maxTokens?: number;
  /** Ask for a JSON object; the reviewer relies on it. */
  jsonMode?: boolean;
  timeoutMs?: number;
}

export type CostSource = 'provider' | 'list_price' | 'catalogue' | 'estimate';

export interface ChatResponse {
  content: string;
  toolCalls: ChatToolCall[];
  promptTokens: number;
  outputTokens: number;
  latencyMs: number;
  /** What the call cost, in USD. */
  costUsd: number;
  /** True only when the cost is a guess: no provider figure, list price or catalogue. */
  costEstimated: boolean;
  /** Where the cost came from, so the console can label it honestly. */
  costSource: CostSource;
  finishReason: string | null;
}

/**
 * What went wrong, in the words an operator can act on.
 *
 * `auth`, `credits` and `model` are the ones the assistant turns into a link to
 * AI control; `rate` is common on `:free` models and clears on its own.
 */
export type ProviderErrorKind =
  | 'timeout'
  | 'malformed'
  | 'auth'
  | 'credits'
  | 'model'
  | 'rate'
  | 'request'
  | 'provider'
  | 'length'
  | 'http';

export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly kind: ProviderErrorKind
  ) {
    super(message);
  }
}

/** USD per million tokens, used only as the last fallback for a plain OpenAI id. */
const PRICES: Record<string, { input: number; output: number }> = {
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gpt-4o': { input: 2.5, output: 10 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6 },
};
const FALLBACK_PRICE = { input: 1, output: 3 };

/** Providers that run locally cost nothing, whatever the model is called. */
export function estimateCostUsd(
  model: string,
  promptTokens: number,
  outputTokens: number,
  free = false
): number {
  if (free) return 0;
  const price = PRICES[model] ?? FALLBACK_PRICE;
  return (promptTokens / 1_000_000) * price.input + (outputTokens / 1_000_000) * price.output;
}

/**
 * Prices the provider's own catalogue gave us, per host and model id, so an
 * OpenRouter id is not mistaken for a plain OpenAI one.
 */
const CATALOGUE_PRICES = new Map<string, { input: number; output: number }>();

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/** Records what a provider's catalogue says a model costs, per million tokens. */
export function registerModelPrices(
  baseUrl: string,
  models: Array<{ id: string; priceInPerM: number | null; priceOutPerM: number | null }>
): void {
  const host = hostOf(baseUrl);
  for (const model of models) {
    if (model.priceInPerM === null || model.priceOutPerM === null) continue;
    CATALOGUE_PRICES.set(`${host} ${model.id}`, {
      input: model.priceInPerM,
      output: model.priceOutPerM,
    });
  }
}

/** What the catalogue says this model costs, if it has been fetched. */
export function cataloguePrice(
  baseUrl: string,
  model: string
): { input: number; output: number } | null {
  return CATALOGUE_PRICES.get(`${hostOf(baseUrl)} ${model}`) ?? null;
}

const MAX_DETAIL = 300;

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_DETAIL ? `${flat.slice(0, MAX_DETAIL - 1)}…` : flat;
}

/** The provider's own explanation, from whatever shape it used. */
function explain(body: string): string {
  const trimmed = body.trim();
  if (trimmed === '') return 'no explanation given';
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object') {
      const error = (parsed as { error?: unknown }).error;
      if (typeof error === 'string') return clip(error);
      if (error && typeof error === 'object') {
        const message = (error as { message?: unknown }).message;
        if (typeof message === 'string') return clip(message);
      }
      const message = (parsed as { message?: unknown }).message;
      if (typeof message === 'string') return clip(message);
    }
  } catch {
    // Not JSON: the raw text is the explanation.
  }
  return clip(trimmed);
}

/** The numeric code a provider put inside a 200 body, when it did. */
function codeOf(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'number' ? code : null;
}

function describeStatus(
  status: number,
  detail: string
): { kind: ProviderErrorKind; message: string } {
  if (status === 401)
    return { kind: 'auth', message: `The provider rejected the API key: ${detail}` };
  if (status === 402)
    return { kind: 'credits', message: `Out of credits on the provider: ${detail}` };
  if (status === 404) return { kind: 'model', message: detail };
  if (status === 429) return { kind: 'rate', message: `Rate limited: ${detail}` };
  if (status === 400) return { kind: 'request', message: detail };
  if (status >= 500) return { kind: 'provider', message: detail };
  return { kind: 'http', message: `provider returned ${status}: ${detail}` };
}

/** Tokens the provider served from its cache, whichever field it used. */
export function cachedTokens(usage: {
  prompt_cache_hit_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}): number {
  const hit = usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0;
  const n = Number(hit);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Whether a call at this moment falls outside the peak windows. */
export function isOffPeak(offPeak: ModelPrice['offPeak'], at: Date): boolean {
  if (!offPeak) return false;
  const day = at.getUTCDay();
  if (offPeak.weekdaysOnly && (day === 0 || day === 6)) return true;

  const clock = at.toISOString().slice(11, 16);
  const inPeak = offPeak.windowsUtc.some(([from, to]) =>
    from <= to ? clock >= from && clock < to : clock >= from || clock < to
  );
  return !inPeak;
}

/** What a call costs at a list price, with the cache and the off-peak discount. */
export function listPriceCost(
  price: ModelPrice,
  usage: { promptTokens: number; outputTokens: number; cachedTokens: number },
  at: Date
): number {
  const uncached = Math.max(0, usage.promptTokens - usage.cachedTokens);
  const cachedRate = price.cachedInputPerM ?? price.inputPerM;
  const base =
    (uncached * price.inputPerM +
      usage.cachedTokens * cachedRate +
      usage.outputTokens * price.outputPerM) /
    1_000_000;
  return isOffPeak(price.offPeak, at) ? base * price.offPeak!.factor : base;
}

function parseToolCalls(raw: unknown): ChatToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: ChatToolCall[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const call = entry as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
    const name = call.function?.name;
    if (typeof name !== 'string') continue;
    calls.push({
      id: typeof call.id === 'string' ? call.id : name,
      name,
      arguments: typeof call.function?.arguments === 'string' ? call.function.arguments : '{}',
    });
  }
  return calls;
}

export async function chat(request: ChatRequest): Promise<ChatResponse> {
  const started = Date.now();
  let response: Response;

  const messages = request.messages ?? [
    { role: 'system' as const, content: request.system ?? '' },
    { role: 'user' as const, content: request.user ?? '' },
  ];

  const isOpenRouter = hostOf(request.baseUrl).endsWith('openrouter.ai');

  const body: Record<string, unknown> = {
    model: request.model,
    temperature: 0,
    messages,
  };
  if (request.jsonMode) body.response_format = { type: 'json_object' };
  if (request.maxTokens !== undefined) body.max_tokens = request.maxTokens;
  if (request.tools && request.tools.length > 0) {
    body.tools = request.tools;
    body.tool_choice = 'auto';
  }
  // OpenRouter reports what the call cost only when asked.
  if (isOpenRouter) body.usage = { include: true };

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  // A local model server needs no credential, so no header is sent for one.
  if (request.apiKey) headers.Authorization = `Bearer ${request.apiKey}`;
  if (isOpenRouter) {
    headers['HTTP-Referer'] = 'https://greenwave.local';
    headers['X-Title'] = 'GREENWAVE';
  }

  try {
    response = await fetch(`${request.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(request.timeoutMs ?? 30_000),
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === 'TimeoutError';
    throw new ProviderError(timedOut ? 'provider timed out' : 'provider unreachable', 'timeout');
  }

  if (!response.ok) {
    const detail = explain(await response.text().catch(() => ''));
    const { kind, message } = describeStatus(response.status, detail);
    throw new ProviderError(message, kind);
  }

  let payload: {
    error?: unknown;
    choices?: Array<{
      message?: { content?: string; tool_calls?: unknown };
      finish_reason?: string;
      error?: unknown;
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      cost?: number;
      total_cost?: number;
      prompt_cache_hit_tokens?: number;
      prompt_tokens_details?: { cached_tokens?: number };
    };
  };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    throw new ProviderError('provider returned invalid JSON', 'malformed');
  }

  // A provider can answer 200 and still report a failure in the body.
  if (payload.error) {
    const code = codeOf(payload.error);
    const detail = explain(JSON.stringify(payload.error));
    const { kind, message } =
      code === null ? { kind: 'provider' as const, message: detail } : describeStatus(code, detail);
    throw new ProviderError(message, kind);
  }

  const choice = payload.choices?.[0];
  if (choice?.finish_reason === 'error') {
    throw new ProviderError(
      explain(JSON.stringify(choice.error ?? 'the provider reported an error')),
      'provider'
    );
  }

  const content = choice?.message?.content;
  const toolCalls = parseToolCalls(choice?.message?.tool_calls);
  const finishReason = choice?.finish_reason ?? null;

  // An empty reply with nothing to say for itself is a failure, and a model
  // that ran out of tokens while thinking says so rather than looking broken.
  if ((typeof content !== 'string' || content.trim() === '') && toolCalls.length === 0) {
    if (finishReason === 'length') {
      throw new ProviderError(
        'The model used all its tokens before answering; raise Max tokens',
        'length'
      );
    }
    throw new ProviderError('provider response had no content', 'malformed');
  }

  const promptTokens = payload.usage?.prompt_tokens ?? 0;
  const outputTokens = payload.usage?.completion_tokens ?? 0;

  // What the call cost, in order of how much it can be trusted: the provider's
  // own figure, then the list price an operator entered, then the provider's
  // catalogue, then a guess that is labelled as one.
  const reported = payload.usage?.cost ?? payload.usage?.total_cost;
  let costUsd: number;
  let costSource: CostSource;
  if (typeof reported === 'number' && Number.isFinite(reported)) {
    costUsd = reported;
    costSource = 'provider';
  } else if (request.modelMeta?.price) {
    costUsd = listPriceCost(
      request.modelMeta.price,
      { promptTokens, outputTokens, cachedTokens: cachedTokens(payload.usage ?? {}) },
      request.now ?? new Date()
    );
    costSource = 'list_price';
  } else {
    const price = cataloguePrice(request.baseUrl, request.model);
    if (price) {
      costUsd =
        (promptTokens / 1_000_000) * price.input + (outputTokens / 1_000_000) * price.output;
      costSource = 'catalogue';
    } else {
      costUsd = estimateCostUsd(request.model, promptTokens, outputTokens, !request.apiKey);
      costSource = 'estimate';
    }
  }

  return {
    content: typeof content === 'string' ? content : '',
    toolCalls,
    promptTokens,
    outputTokens,
    latencyMs: Date.now() - started,
    costUsd,
    costEstimated: costSource === 'estimate',
    costSource,
    finishReason,
  };
}
