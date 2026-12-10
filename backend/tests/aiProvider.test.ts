import { chat, cataloguePrice, registerModelPrices, ProviderError } from '../src/lib/ai/provider';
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
