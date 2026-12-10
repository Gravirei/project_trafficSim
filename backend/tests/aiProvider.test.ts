import {
  chat,
  cachedTokens,
  cataloguePrice,
  isOffPeak,
  listPriceCost,
  registerModelPrices,
  ProviderError,
} from '../src/lib/ai/provider';
import type { ModelMeta } from '../src/lib/ai/agentConfig';
import type { ChatResponse } from '../src/lib/ai/provider';

/**
 * The provider adapter against a mocked fetch: what each failure says, and
 * where the cost of a call comes from.
 */

const OPENROUTER = 'https://openrouter.ai/api/v1';

function respond(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  } as unknown as Response;
}

function ok(content: string, extra: Record<string, unknown> = {}): Response {
  return respond({
    choices: [{ message: { content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1000, completion_tokens: 200 },
    ...extra,
  });
}

async function failure(request: Parameters<typeof chat>[0]): Promise<ProviderError> {
  try {
    await chat(request);
  } catch (err) {
    if (err instanceof ProviderError) return err;
    throw err;
  }
  throw new Error('the call was expected to fail');
}

const ask: Parameters<typeof chat>[0] = {
  baseUrl: OPENROUTER,
  apiKey: 'sk-or-test',
  model: 'openai/gpt-4o-mini',
  user: 'ping',
};

let fetchMock: jest.Mock;

beforeEach(() => {
  fetchMock = jest.fn();
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('what a failure says', () => {
  const cases: Array<{ status: number; kind: string; text: string; contains: string }> = [
    {
      status: 401,
      kind: 'auth',
      text: 'The provider rejected the API key',
      contains: 'User not found.',
    },
    {
      status: 402,
      kind: 'credits',
      text: 'Out of credits on the provider',
      contains: 'Insufficient credits',
    },
    { status: 404, kind: 'model', text: '', contains: 'No endpoints support tool use' },
    { status: 429, kind: 'rate', text: 'Rate limited', contains: 'is temporarily rate-limited' },
    { status: 400, kind: 'request', text: '', contains: 'response_format is not supported' },
    { status: 500, kind: 'provider', text: '', contains: 'upstream failure' },
  ];

  for (const testCase of cases) {
    it(`reads a ${testCase.status} as ${testCase.kind}`, async () => {
      fetchMock.mockResolvedValue(
        respond({ error: { message: testCase.contains } }, testCase.status)
      );

      const err = await failure(ask);
      expect(err.kind).toBe(testCase.kind);
      expect(err.message).toContain(testCase.contains);
      if (testCase.text) expect(err.message).toContain(testCase.text);
    });
  }

  it('falls back to the raw body when the provider does not send JSON', async () => {
    fetchMock.mockResolvedValue(respond('upstream connect error', 502));
    const err = await failure(ask);
    expect(err.kind).toBe('provider');
    expect(err.message).toContain('upstream connect error');
  });

  it('treats an error inside a 200 body as a failure', async () => {
    fetchMock.mockResolvedValue(
      respond({ error: { message: 'Provider returned error', code: 429 } })
    );
    const err = await failure(ask);
    expect(err.kind).toBe('rate');
    expect(err.message).toContain('Provider returned error');
  });

  it('treats a choice whose finish_reason is error as a failure', async () => {
    fetchMock.mockResolvedValue(
      respond({
        choices: [
          { message: { content: '' }, finish_reason: 'error', error: { message: 'upstream died' } },
        ],
      })
    );
    const err = await failure(ask);
    expect(err.message).toContain('upstream died');
  });

  it('says so when the model spent its tokens thinking', async () => {
    fetchMock.mockResolvedValue(
      respond({ choices: [{ message: { content: '' }, finish_reason: 'length' }] })
    );
    const err = await failure(ask);
    expect(err.kind).toBe('length');
    expect(err.message).toContain('raise Max tokens');
  });

  it('never puts the key in the message', async () => {
    fetchMock.mockResolvedValue(respond({ error: { message: 'User not found.' } }, 401));
    const err = await failure(ask);
    expect(err.message).not.toContain('sk-or-test');
  });
});

describe('what a call costs', () => {
  async function cost(response: Response, request = ask): Promise<ChatResponse> {
    fetchMock.mockResolvedValue(response);
    return chat(request);
  }

  it('uses the provider’s own figure when it sends one', async () => {
    const result = await cost(
      respond({
        choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1000, completion_tokens: 200, cost: 0.0042 },
      })
    );
    expect(result.costUsd).toBe(0.0042);
    expect(result.costEstimated).toBe(false);
  });

  it('uses the catalogue price when the provider sends no cost', async () => {
    registerModelPrices(OPENROUTER, [
      { id: 'openai/gpt-4o-mini', priceInPerM: 0.15, priceOutPerM: 0.6 },
    ]);
    expect(cataloguePrice(OPENROUTER, 'openai/gpt-4o-mini')).toEqual({ input: 0.15, output: 0.6 });

    const result = await cost(ok('hi'));
    // 1000 input at $0.15/M plus 200 output at $0.60/M.
    expect(result.costUsd).toBeCloseTo(0.00015 + 0.00012, 10);
    expect(result.costEstimated).toBe(false);
  });

  it('flags an unknown model’s cost as an estimate', async () => {
    const result = await cost(ok('hi', {}), { ...ask, model: 'someone/unknown-model' });
    expect(result.costEstimated).toBe(true);
    // The fallback price, not a catalogue price.
    expect(result.costUsd).toBeCloseTo((1000 / 1_000_000) * 1 + (200 / 1_000_000) * 3, 10);
  });

  it('charges nothing for a model that needs no key', async () => {
    const result = await cost(ok('hi'), { ...ask, apiKey: null, model: 'llama3.1:8b' });
    expect(result.costUsd).toBe(0);
  });
});

const LIST_PRICE: ModelMeta = {
  contextLength: 1_000_000,
  maxOutput: 384_000,
  price: {
    inputPerM: 0.3,
    cachedInputPerM: 0.006,
    outputPerM: 1.2,
    offPeak: {
      factor: 0.5,
      windowsUtc: [
        ['01:00', '04:00'],
        ['06:00', '10:00'],
      ],
      weekdaysOnly: true,
    },
  },
};

describe('the list price an operator entered', () => {
  const usage = (extra: Record<string, unknown> = {}) =>
    respond({
      choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20_079, completion_tokens: 1_265, ...extra },
    });

  it('prices a call with no cached tokens', async () => {
    fetchMock.mockResolvedValue(usage());
    const result = await chat({
      ...ask,
      modelMeta: LIST_PRICE,
      now: new Date('2026-12-10T12:00:00Z'),
    });

    // 20,079 in at $0.30/M plus 1,265 out at $1.20/M, at the off-peak factor.
    const full = (20_079 * 0.3 + 1_265 * 1.2) / 1_000_000;
    expect(result.costSource).toBe('list_price');
    expect(result.costEstimated).toBe(false);
    expect(result.costUsd).toBeCloseTo(full * 0.5, 10);
  });

  it('prices cached tokens at the cached rate', async () => {
    fetchMock.mockResolvedValue(usage({ prompt_cache_hit_tokens: 16_000 }));
    const result = await chat({
      ...ask,
      modelMeta: LIST_PRICE,
      now: new Date('2026-12-10T12:00:00Z'),
    });

    const expected = ((20_079 - 16_000) * 0.3 + 16_000 * 0.006 + 1_265 * 1.2) / 1_000_000;
    expect(result.costUsd).toBeCloseTo(expected * 0.5, 10);
    // Cheaper than the same call with nothing cached.
    expect(result.costUsd).toBeLessThan((20_079 * 0.3 + 1_265 * 1.2) / 1_000_000);
  });

  it('reads cached tokens from either field a provider uses', () => {
    expect(cachedTokens({ prompt_cache_hit_tokens: 120 })).toBe(120);
    expect(cachedTokens({ prompt_tokens_details: { cached_tokens: 80 } })).toBe(80);
    expect(cachedTokens({})).toBe(0);
  });

  it('charges full price in a peak window and half outside it', () => {
    const peak = listPriceCost(
      LIST_PRICE.price!,
      { promptTokens: 20_079, outputTokens: 1_265, cachedTokens: 0 },
      new Date('2026-12-10T02:00:00Z') // a Thursday, inside 01:00-04:00
    );
    const offPeak = listPriceCost(
      LIST_PRICE.price!,
      { promptTokens: 20_079, outputTokens: 1_265, cachedTokens: 0 },
      new Date('2026-12-10T12:00:00Z') // the same Thursday, outside both windows
    );
    expect(peak).toBeCloseTo(offPeak * 2, 10);
  });

  it('treats the whole weekend as off-peak', () => {
    const saturday = listPriceCost(
      LIST_PRICE.price!,
      { promptTokens: 1000, outputTokens: 100, cachedTokens: 0 },
      new Date('2026-12-12T02:00:00Z') // a Saturday, inside a peak window
    );
    const weekday = listPriceCost(
      LIST_PRICE.price!,
      { promptTokens: 1000, outputTokens: 100, cachedTokens: 0 },
      new Date('2026-12-10T02:00:00Z') // a Thursday, the same clock time
    );
    expect(saturday).toBeCloseTo(weekday * 0.5, 10);
    expect(isOffPeak(LIST_PRICE.price!.offPeak, new Date('2026-12-12T02:00:00Z'))).toBe(true);
  });

  it('leaves the provider figure first, then the list price, then the catalogue', async () => {
    registerModelPrices(OPENROUTER, [
      { id: 'openai/gpt-4o-mini', priceInPerM: 0.15, priceOutPerM: 0.6 },
    ]);

    fetchMock.mockResolvedValue(
      respond({
        choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1000, completion_tokens: 100, cost: 0.00042 },
      })
    );
    const reported = await chat({ ...ask, modelMeta: LIST_PRICE });
    expect(reported.costSource).toBe('provider');
    expect(reported.costUsd).toBe(0.00042);

    fetchMock.mockResolvedValue(usage());
    const listed = await chat({
      ...ask,
      modelMeta: LIST_PRICE,
      now: new Date('2026-12-10T12:00:00Z'),
    });
    expect(listed.costSource).toBe('list_price');

    fetchMock.mockResolvedValue(usage());
    const catalogued = await chat({ ...ask });
    expect(catalogued.costSource).toBe('catalogue');

    fetchMock.mockResolvedValue(usage());
    const guessed = await chat({ ...ask, model: 'someone/unknown' });
    expect(guessed.costSource).toBe('estimate');
    expect(guessed.costEstimated).toBe(true);
  });
});

describe('what is sent', () => {
  it('identifies the console to OpenRouter and asks for the cost', async () => {
    fetchMock.mockResolvedValue(ok('hi'));
    await chat(ask);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${OPENROUTER}/chat/completions`);
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Title']).toBe('GREENWAVE');
    expect(headers['HTTP-Referer']).toBeTruthy();
    expect(headers.Authorization).toBe('Bearer sk-or-test');
    expect(JSON.parse(String(init.body)).usage).toEqual({ include: true });
  });

  it('sends no OpenRouter headers to another provider', async () => {
    fetchMock.mockResolvedValue(ok('hi'));
    await chat({ ...ask, baseUrl: 'http://localhost:11434/v1', apiKey: null });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Title']).toBeUndefined();
    expect(headers.Authorization).toBeUndefined();
    expect(JSON.parse(String(init.body)).usage).toBeUndefined();
  });

  it('waits half a minute by default', async () => {
    fetchMock.mockResolvedValue(ok('hi'));
    await chat(ask);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    // The signal is an AbortSignal with a timeout; the exact object is the
    // browser's, so only its presence is asserted here.
    expect(init.signal).toBeDefined();
  });
});
