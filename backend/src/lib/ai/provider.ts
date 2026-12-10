/**
 * OpenAI-compatible chat adapter.
 *
 * Deliberately small: one request, one response, no SDK. The base URL and key
 * come from configuration and the key never leaves the server.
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

export interface ChatResponse {
  content: string;
  toolCalls: ChatToolCall[];
  promptTokens: number;
  outputTokens: number;
  latencyMs: number;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly kind: 'timeout' | 'http' | 'malformed'
  ) {
    super(message);
  }
}

/** USD per million tokens, used only to estimate spend against the cap. */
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

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  // A local model server needs no credential, so no header is sent for one.
  if (request.apiKey) headers.Authorization = `Bearer ${request.apiKey}`;

  try {
    response = await fetch(`${request.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(request.timeoutMs ?? 15_000),
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === 'TimeoutError';
    throw new ProviderError(timedOut ? 'provider timed out' : 'provider unreachable', 'timeout');
  }

  if (!response.ok) {
    throw new ProviderError(`provider returned ${response.status}`, 'http');
  }

  let payload: {
    choices?: Array<{ message?: { content?: string; tool_calls?: unknown } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    throw new ProviderError('provider returned invalid JSON', 'malformed');
  }

  const message = payload.choices?.[0]?.message;
  const content = message?.content;
  const toolCalls = parseToolCalls(message?.tool_calls);
  if (typeof content !== 'string' && toolCalls.length === 0) {
    throw new ProviderError('provider response had no content', 'malformed');
  }

  return {
    content: typeof content === 'string' ? content : '',
    toolCalls,
    promptTokens: payload.usage?.prompt_tokens ?? 0,
    outputTokens: payload.usage?.completion_tokens ?? 0,
    latencyMs: Date.now() - started,
  };
}
