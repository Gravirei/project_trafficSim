import { registerModelPrices } from './provider';

/**
 * The models a provider actually offers, fetched from the provider itself.
 *
 * OpenRouter publishes its whole catalogue without a key; OpenAI-compatible
 * servers answer `/models` with the stored key; Ollama answers locally. The
 * list is cached per provider and base URL for an hour, and a failed fetch
 * returns the last good list with the reason rather than nothing — an
 * operator must never lose the model list because a provider blinked.
 */

export interface ModelInfo {
  id: string;
  name: string;
  /** Tokens the model can take in one request. */
  contextLength: number | null;
  /** USD per million input tokens; null when the provider does not say. */
  priceInPerM: number | null;
  priceOutPerM: number | null;
  /** The provider prices this model per request, or by a route we cannot read. */
  priceVaries: boolean;
  tools: boolean;
  structuredOutput: boolean;
  free: boolean;
  /** Runs on the operator's own machine, so it costs nothing. */
  local: boolean;
}

export interface Catalogue {
  provider: string;
  baseUrl: string;
  models: ModelInfo[];
  fetchedAt: string;
  /** Set when this is the last good list and the newest fetch failed. */
  error: string | null;
  stale: boolean;
}

const TTL_MS = 3_600_000;

interface CacheEntry {
  models: ModelInfo[];
  fetchedAt: number;
}

const cache = new Map<string, CacheEntry>();

/** The last catalogue per host and model id, for the context window. */
const KNOWN_MODELS = new Map<string, ModelInfo>();

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/** What the last catalogue fetch said about a model, if it has been fetched. */
export function catalogueModel(baseUrl: string, id: string): ModelInfo | null {
  return KNOWN_MODELS.get(`${hostOf(baseUrl)} ${id}`) ?? null;
}

function keyOf(provider: string, baseUrl: string): string {
  return `${provider}|${baseUrl.replace(/\/$/, '')}`;
}

/** Whether two base URLs point at the same host, so a stored key may be sent. */
export function sameHost(a: string, b: string): boolean {
  try {
    return new URL(a).host === new URL(b).host;
  } catch {
    return false;
  }
}

function num(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN;
  return Number.isFinite(n) ? n : null;
}

/** OpenRouter's catalogue: pricing is USD per token, as strings. */
export function mapOpenRouter(payload: unknown): ModelInfo[] {
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];

  const models: ModelInfo[] = [];
  for (const entry of data) {
    if (typeof entry !== 'object' || entry === null) continue;
    const row = entry as {
      id?: unknown;
      name?: unknown;
      context_length?: unknown;
      pricing?: { prompt?: unknown; completion?: unknown };
      supported_parameters?: unknown;
    };
    if (typeof row.id !== 'string') continue;

    const prompt = num(row.pricing?.prompt);
    const completion = num(row.pricing?.completion);
    // A negative price means the provider routes this model per request.
    const priceVaries = prompt === null || completion === null || prompt < 0 || completion < 0;
    const priceInPerM = priceVaries ? null : prompt * 1_000_000;
    const priceOutPerM = priceVaries ? null : completion * 1_000_000;

    const supported = Array.isArray(row.supported_parameters)
      ? (row.supported_parameters as unknown[]).filter((p): p is string => typeof p === 'string')
      : [];

    models.push({
      id: row.id,
      name: typeof row.name === 'string' ? row.name : row.id,
      contextLength: num(row.context_length),
      priceInPerM,
      priceOutPerM,
      priceVaries,
      tools: supported.includes('tools'),
      structuredOutput:
        supported.includes('response_format') || supported.includes('structured_outputs'),
      free: row.id.endsWith(':free') || (priceInPerM === 0 && priceOutPerM === 0),
      local: false,
    });
  }
  return models;
}

/** An OpenAI-compatible `/models` answer: ids only, no prices. */
export function mapOpenAi(payload: unknown): ModelInfo[] {
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  return data
    .map((entry): ModelInfo | null => {
      if (typeof entry !== 'object' || entry === null) return null;
      const row = entry as { id?: unknown; name?: unknown; context_length?: unknown };
      if (typeof row.id !== 'string') return null;
      return {
        id: row.id,
        name: typeof row.name === 'string' ? row.name : row.id,
        contextLength: num(row.context_length),
        priceInPerM: null,
        priceOutPerM: null,
        priceVaries: false,
        tools: false,
        structuredOutput: false,
        free: false,
        local: false,
      };
    })
    .filter((model): model is ModelInfo => model !== null);
}

/** Ollama's `/api/tags`: local models, which cost nothing to run. */
export function mapOllamaTags(payload: unknown): ModelInfo[] {
  const models = (payload as { models?: unknown }).models;
  if (!Array.isArray(models)) return [];
  return models
    .map((entry): ModelInfo | null => {
      if (typeof entry !== 'object' || entry === null) return null;
      const row = entry as { name?: unknown; model?: unknown };
      const id =
        typeof row.name === 'string' ? row.name : typeof row.model === 'string' ? row.model : null;
      if (!id) return null;
      return {
        id,
        name: id,
        contextLength: null,
        priceInPerM: 0,
        priceOutPerM: 0,
        priceVaries: false,
        tools: false,
        structuredOutput: false,
        free: true,
        local: true,
      };
    })
    .filter((model): model is ModelInfo => model !== null);
}

async function fetchJson(url: string, apiKey: string | null, timeoutMs = 15_000): Promise<unknown> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`${response.status} ${text.slice(0, 200)}`.trim());
  }
  return (await response.json()) as unknown;
}

async function load(opts: {
  provider: string;
  baseUrl: string;
  apiKey: string | null;
}): Promise<ModelInfo[]> {
  const base = opts.baseUrl.replace(/\/$/, '');

  if (opts.provider === 'openrouter') {
    return mapOpenRouter(await fetchJson('https://openrouter.ai/api/v1/models', null));
  }

  if (opts.provider === 'ollama') {
    try {
      return mapOpenAi(await fetchJson(`${base}/models`, null));
    } catch {
      // Older Ollama builds only answer their own tags endpoint.
      const origin = base.replace(/\/v1$/, '');
      return mapOllamaTags(await fetchJson(`${origin}/api/tags`, null));
    }
  }

  return mapOpenAi(await fetchJson(`${base}/models`, opts.apiKey));
}

/**
 * The catalogue for a provider and base URL. A fetch that fails returns the
 * last good list with the reason attached, so the caller never has to handle a
 * 500 for a model list.
 */
export async function getCatalogue(opts: {
  provider: string;
  baseUrl: string;
  apiKey: string | null;
  refresh?: boolean;
}): Promise<Catalogue> {
  const key = keyOf(opts.provider, opts.baseUrl);
  const cached = cache.get(key);
  const fresh = cached && Date.now() - cached.fetchedAt < TTL_MS;

  if (cached && fresh && !opts.refresh) {
    return {
      provider: opts.provider,
      baseUrl: opts.baseUrl,
      models: cached.models,
      fetchedAt: new Date(cached.fetchedAt).toISOString(),
      error: null,
      stale: false,
    };
  }

  try {
    const models = await load(opts);
    const fetchedAt = Date.now();
    cache.set(key, { models, fetchedAt });
    const host = hostOf(opts.baseUrl);
    for (const model of models) KNOWN_MODELS.set(`${host} ${model.id}`, model);
    // The provider's prices are what the cost of a call is worked out from.
    registerModelPrices(opts.baseUrl, models);
    return {
      provider: opts.provider,
      baseUrl: opts.baseUrl,
      models,
      // The moment the list was fetched, so a later cached read agrees.
      fetchedAt: new Date(fetchedAt).toISOString(),
      error: null,
      stale: false,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'the provider could not be reached';
    return {
      provider: opts.provider,
      baseUrl: opts.baseUrl,
      models: cached?.models ?? [],
      fetchedAt: cached ? new Date(cached.fetchedAt).toISOString() : new Date().toISOString(),
      error: message,
      stale: Boolean(cached),
    };
  }
}

/** Drops every cached list. Used by tests. */
export function clearCatalogueCache(): void {
  cache.clear();
  KNOWN_MODELS.clear();
}
