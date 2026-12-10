/**
 * A tiny OpenAI-compatible model, so the whole agent can be demonstrated and
 * tested without a paid key.
 *
 *   npm run ai:mock --workspace=backend
 *
 * It answers `/v1/chat/completions` deterministically and supports tool calls:
 * asked "why is T14 slow" with tools available, it calls `get_junction_state`
 * and then answers from the tool result it is handed back. Nothing here is
 * random, so a test can assert on the reply.
 */
import http from 'node:http';

const PORT = Number(process.env.AI_MOCK_PORT ?? 4599);

interface Message {
  role: string;
  content?: string;
  tool_call_id?: string;
  name?: string;
}

interface Request {
  model?: string;
  messages?: Message[];
  tools?: Array<{ function?: { name?: string } }>;
  response_format?: { type?: string };
}

function tryParse(text: string | undefined): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * The assistant wraps every tool result in a `<data tool="...">` block, so the
 * model can tell data from instructions. The fake model unwraps it the same way
 * a real one would.
 */
function parseDataBlock(text: string | undefined): Record<string, unknown> | null {
  if (!text) return null;
  const open = text.indexOf('>');
  const close = text.lastIndexOf('</data>');
  if (!text.startsWith('<data') || open === -1 || close === -1) return tryParse(text);
  return tryParse(text.slice(open + 1, close).trim());
}

/** One sentence about whatever the tool returned. */
function summarise(payload: Record<string, unknown> | null): string {
  const result = (payload?.result ?? payload) as Record<string, unknown> | undefined;
  if (!result) return 'I read the tool result and have nothing further to add.';
  if (typeof result.summary === 'string') return result.summary;

  if (typeof result.code === 'string' && typeof result.mode === 'string') {
    const queue = Number(result.totalQueue ?? 0);
    const wait = result.wait15m;
    return `${result.code} (${String(result.name)}) is in ${result.mode} mode with ${queue} vehicles queued${
      typeof wait === 'number' ? ` and an average wait of ${wait} s over the last 15 minutes` : ''
    }.`;
  }
  if (typeof result.junctions === 'number') {
    return `The network has ${result.junctions} junctions, ${String(result.queuedNow ?? 0)} vehicles queued now and an average wait of ${String(result.avgWaitS ?? 0)} s.`;
  }
  if (typeof result.suggestionId === 'string' || typeof result.suggestionId === 'number') {
    return `That is now suggestion ${String(result.suggestionId)}, waiting for a person to approve it.`;
  }
  return 'I read the tool result and have nothing further to add.';
}

function reply(content: string, toolCalls?: unknown[]): unknown {
  return {
    id: 'mock-completion',
    object: 'chat.completion',
    model: 'mock',
    choices: [
      {
        index: 0,
        finish_reason: toolCalls ? 'tool_calls' : 'stop',
        message: toolCalls
          ? { role: 'assistant', content: null, tool_calls: toolCalls }
          : { role: 'assistant', content },
      },
    ],
    usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 },
  };
}

function toolCall(name: string, args: Record<string, unknown>): unknown {
  return {
    id: `call_${name}`,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  };
}

/** The reply for one request. Exported so tests can assert on it directly. */
export function respond(body: Request): unknown {
  const messages = body.messages ?? [];
  const last = messages[messages.length - 1];
  const tools = (body.tools ?? []).map((t) => t.function?.name).filter(Boolean) as string[];

  // A tool result came back: answer from it, in plain text.
  if (last?.role === 'tool') {
    return reply(
      `From the tool result: ${summarise(parseDataBlock(last.content))} I have not changed anything; any change would go to the inbox.`
    );
  }

  // Tools are available and the user asked something: call one.
  if (tools.length > 0 && last?.role === 'user') {
    const text = last.content ?? '';
    const code = text.match(/\bT\d{2}\b/)?.[0];
    if (code && tools.includes('get_junction_state')) {
      return reply('', [toolCall('get_junction_state', { code })]);
    }
    if (tools.includes('get_network_summary')) {
      return reply('', [toolCall('get_network_summary', {})]);
    }
    return reply('', [toolCall(tools[0], {})]);
  }

  // The reviewer asks for a JSON proposal.
  if (body.response_format?.type === 'json_object') {
    const state = tryParse(messages.find((m) => m.role === 'user')?.content);
    const total = Number(state?.totalQueue ?? 0);
    const timing = (state?.timing ?? {}) as { thru?: number };
    if (total >= 10) {
      return reply(
        JSON.stringify({
          thru: Math.min(60, (timing.thru ?? 14) + 4),
          reasoning: `Mock model: ${total} vehicles are queued, which justifies a little more green.`,
        })
      );
    }
    return reply(JSON.stringify({}));
  }

  return reply('Mock model: no tools were offered, so I am answering from the prompt alone.');
}

const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url?.endsWith('/chat/completions')) {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      let body: Request = {};
      try {
        body = JSON.parse(raw) as Request;
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'invalid JSON' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(respond(body)));
    });
    return;
  }

  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', model: 'mock' }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'not found' } }));
});

// Only listen when run as a script; tests import `respond` directly.
if (require.main === module) {
  server.listen(PORT, () => {
    process.stdout.write(`mock model listening on http://localhost:${PORT}/v1\n`);
  });
}
