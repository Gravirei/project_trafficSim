/**
 * OpenAI-compatible chat adapter.
 *
 * Deliberately small: one request, one response, no SDK. The base URL and key
 * come from configuration and the key never leaves the server.
 */

export interface ChatRequest {
  baseUrl: string;
  apiKey: string;
  model: string;
  system: string;
  user: string;
  timeoutMs?: number;
}

export interface ChatResponse {
  content: string;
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

export function estimateCostUsd(model: string, promptTokens: number, outputTokens: number): number {
  const price = PRICES[model] ?? FALLBACK_PRICE;
  return (promptTokens / 1_000_000) * price.input + (outputTokens / 1_000_000) * price.output;
}

export async function chat(request: ChatRequest): Promise<ChatResponse> {
  const started = Date.now();
  let response: Response;

  try {
    response = await fetch(`${request.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${request.apiKey}`,
      },
      body: JSON.stringify({
        model: request.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
      }),
      signal: AbortSignal.timeout(request.timeoutMs ?? 15_000),
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === 'TimeoutError';
    throw new ProviderError(timedOut ? 'provider timed out' : 'provider unreachable', 'timeout');
  }

  if (!response.ok) {
    throw new ProviderError(`provider returned ${response.status}`, 'http');
  }

  let body: {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  try {
    body = (await response.json()) as typeof body;
  } catch {
    throw new ProviderError('provider returned invalid JSON', 'malformed');
  }

  const content = body.choices?.[0]?.message?.content;
  if (typeof content !== 'string') {
    throw new ProviderError('provider response had no content', 'malformed');
  }

  return {
    content,
    promptTokens: body.usage?.prompt_tokens ?? 0,
    outputTokens: body.usage?.completion_tokens ?? 0,
    latencyMs: Date.now() - started,
  };
}
