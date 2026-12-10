import {
  clearCatalogueCache,
  getCatalogue,
  mapOllamaTags,
  mapOpenAi,
  mapOpenRouter,
  sameHost,
} from '../src/lib/ai/catalogue';

/**
 * The model catalogue: how each provider's answer is mapped, and what the
 * cache does when a fetch fails.
 */

const OPENROUTER = 'https://openrouter.ai/api/v1';

function respond(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
    json: async () => body,
  } as unknown as Response;
}

let fetchMock: jest.Mock;

beforeEach(() => {
  clearCatalogueCache();
  fetchMock = jest.fn();
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('mapping OpenRouter', () => {
  const entry = {
    id: 'openai/gpt-4o-mini',
    name: 'OpenAI: GPT-4o-mini',
    context_length: 128000,
    pricing: { prompt: '0.00000015', completion: '0.0000006' },
    supported_parameters: ['tools', 'response_format', 'temperature'],
  };

  it('turns per-token prices into dollars per million', () => {
    const [model] = mapOpenRouter({ data: [entry] });
    expect(model.priceInPerM).toBeCloseTo(0.15, 6);
    expect(model.priceOutPerM).toBeCloseTo(0.6, 6);
    expect(model.priceVaries).toBe(false);
    expect(model.contextLength).toBe(128000);
    expect(model.name).toBe('OpenAI: GPT-4o-mini');
  });

  it('reads the tool and structured-output flags', () => {
    const [model] = mapOpenRouter({ data: [entry] });
    expect(model.tools).toBe(true);
    expect(model.structuredOutput).toBe(true);

    const [plain] = mapOpenRouter({
      data: [{ ...entry, supported_parameters: ['temperature'] }],
    });
    expect(plain.tools).toBe(false);
    expect(plain.structuredOutput).toBe(false);

    const [structured] = mapOpenRouter({
      data: [{ ...entry, supported_parameters: ['structured_outputs'] }],
    });
    expect(structured.structuredOutput).toBe(true);
  });

  it('calls a model free when its id says so, or when it costs nothing', () => {
    const [byId] = mapOpenRouter({
      data: [
        {
          ...entry,
          id: 'meta/llama-3.1:free',
          pricing: { prompt: '0.0000002', completion: '0.0000002' },
        },
      ],
    });
    expect(byId.free).toBe(true);

    const [byPrice] = mapOpenRouter({
      data: [{ ...entry, pricing: { prompt: '0', completion: '0' } }],
    });
    expect(byPrice.free).toBe(true);

    const [paid] = mapOpenRouter({ data: [entry] });
    expect(paid.free).toBe(false);
  });

  it('reports a negative price as one that varies', () => {
    const [model] = mapOpenRouter({
      data: [{ ...entry, pricing: { prompt: '-1', completion: '-1' } }],
    });
    expect(model.priceVaries).toBe(true);
    expect(model.priceInPerM).toBeNull();
    expect(model.priceOutPerM).toBeNull();
  });

  it('skips an entry with no id', () => {
    expect(mapOpenRouter({ data: [{ name: 'no id' }, entry] })).toHaveLength(1);
    expect(mapOpenRouter({ data: 'nonsense' })).toEqual([]);
  });
});

describe('mapping the other providers', () => {
  it('reads ids from an OpenAI-compatible list, with no prices', () => {
    const models = mapOpenAi({ data: [{ id: 'gpt-4o-mini' }, { id: 'gpt-4.1' }] });
    expect(models.map((model) => model.id)).toEqual(['gpt-4o-mini', 'gpt-4.1']);
    expect(models[0].priceInPerM).toBeNull();
    expect(models[0].free).toBe(false);
  });

  it('reads Ollama tags as local and free', () => {
    const models = mapOllamaTags({ models: [{ name: 'llama3.1:8b' }, { model: 'qwen2.5:14b' }] });
    expect(models.map((model) => model.id)).toEqual(['llama3.1:8b', 'qwen2.5:14b']);
    expect(models[0].local).toBe(true);
    expect(models[0].priceInPerM).toBe(0);
    expect(models[0].free).toBe(true);
  });
});

describe('the cache', () => {
  it('fetches once and serves the second call from the cache', async () => {
    fetchMock.mockResolvedValue(respond({ data: [] }));

    const first = await getCatalogue({ provider: 'openrouter', baseUrl: OPENROUTER, apiKey: null });
    const second = await getCatalogue({
      provider: 'openrouter',
      baseUrl: OPENROUTER,
      apiKey: null,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.fetchedAt).toBe(first.fetchedAt);
    expect(second.stale).toBe(false);
  });

  it('fetches again when asked to refresh', async () => {
    fetchMock.mockResolvedValue(respond({ data: [] }));

    await getCatalogue({ provider: 'openrouter', baseUrl: OPENROUTER, apiKey: null });
    await getCatalogue({
      provider: 'openrouter',
      baseUrl: OPENROUTER,
      apiKey: null,
      refresh: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the last good list when a refresh fails, and says why', async () => {
    fetchMock.mockResolvedValueOnce(respond({ data: [{ id: 'a', name: 'A' }] }));
    await getCatalogue({ provider: 'openrouter', baseUrl: OPENROUTER, apiKey: null });

    fetchMock.mockResolvedValueOnce(respond({ error: 'nope' }, 503));
    const after = await getCatalogue({
      provider: 'openrouter',
      baseUrl: OPENROUTER,
      apiKey: null,
      refresh: true,
    });

    expect(after.models).toHaveLength(1);
    expect(after.stale).toBe(true);
    expect(after.error).toContain('503');
  });

  it('returns an empty list with the reason when there is nothing cached', async () => {
    fetchMock.mockRejectedValue(new Error('fetch failed'));
    const result = await getCatalogue({
      provider: 'openrouter',
      baseUrl: OPENROUTER,
      apiKey: null,
    });
    expect(result.models).toEqual([]);
    expect(result.error).toBe('fetch failed');
    expect(result.stale).toBe(false);
  });

  it('falls back to the tags endpoint when an Ollama build has no /models', async () => {
    fetchMock
      .mockResolvedValueOnce(respond({ error: 'not found' }, 404))
      .mockResolvedValueOnce(respond({ models: [{ name: 'llama3.1:8b' }] }));

    const result = await getCatalogue({
      provider: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      apiKey: null,
    });

    expect(result.models.map((model) => model.id)).toEqual(['llama3.1:8b']);
    expect(fetchMock.mock.calls[1][0]).toBe('http://localhost:11434/api/tags');
  });
});

describe('the same-host rule', () => {
  it('is true only for the same host', () => {
    expect(sameHost('https://api.openai.com/v1', 'https://api.openai.com/v1')).toBe(true);
    expect(sameHost('https://api.openai.com/v1', 'https://api.openai.com/v2')).toBe(true);
    expect(sameHost('https://api.openai.com/v1', 'https://elsewhere.example/v1')).toBe(false);
    expect(sameHost('not a url', 'https://api.openai.com/v1')).toBe(false);
  });
});
