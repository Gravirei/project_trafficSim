import { respond } from '../src/scripts/aiMockServer';

/**
 * The fake model the whole agent can be demonstrated and tested against. It
 * has to behave like a real one in the ways that matter: deterministic replies,
 * a tool-calling round trip, and JSON when JSON is asked for.
 */

describe('the mock model', () => {
  it('answers a ping with valid JSON', () => {
    const reply = respond({
      messages: [
        { role: 'system', content: 'Reply with a JSON object of the form {"ok": true}.' },
        { role: 'user', content: 'ping' },
      ],
      response_format: { type: 'json_object' },
    }) as { choices: Array<{ message: { content: string } }> };

    expect(JSON.parse(reply.choices[0].message.content)).toEqual({});
  });

  it('proposes a change only when the queue justifies one', () => {
    const ask = (totalQueue: number) =>
      JSON.parse(
        (
          respond({
            messages: [
              { role: 'user', content: JSON.stringify({ totalQueue, timing: { thru: 14 } }) },
            ],
            response_format: { type: 'json_object' },
          }) as { choices: Array<{ message: { content: string } }> }
        ).choices[0].message.content
      ) as { thru?: number; reasoning?: string };

    expect(ask(2)).toEqual({});
    expect(ask(12).thru).toBe(18);
    expect(ask(12).reasoning).toContain('12 vehicles');
  });

  it('calls get_junction_state for a question about a junction', () => {
    const reply = respond({
      messages: [{ role: 'user', content: 'Why is T14 slow?' }],
      tools: [{ function: { name: 'get_junction_state' } }, { function: { name: 'list_alerts' } }],
    }) as {
      choices: Array<{
        message: { tool_calls: Array<{ function: { name: string; arguments: string } }> };
      }>;
    };

    const call = reply.choices[0].message.tool_calls[0];
    expect(call.function.name).toBe('get_junction_state');
    expect(JSON.parse(call.function.arguments)).toEqual({ code: 'T14' });
  });

  it('falls back to the network summary when no junction is named', () => {
    const reply = respond({
      messages: [{ role: 'user', content: 'What needs my attention?' }],
      tools: [{ function: { name: 'get_network_summary' } }],
    }) as { choices: Array<{ message: { tool_calls: Array<{ function: { name: string } }> } }> };

    expect(reply.choices[0].message.tool_calls[0].function.name).toBe('get_network_summary');
  });

  it('answers from the tool result it is handed back', () => {
    const reply = respond({
      messages: [
        { role: 'user', content: 'Why is T14 slow?' },
        { role: 'assistant', content: '' },
        {
          role: 'tool',
          tool_call_id: 'call_1',
          content: JSON.stringify({ summary: 'T14 is in fixed mode.' }),
        },
      ],
      tools: [{ function: { name: 'get_junction_state' } }],
    }) as { choices: Array<{ message: { content: string } }> };

    const content = reply.choices[0].message.content;
    expect(content).toContain('T14 is in fixed mode.');
    // The system prompt's rule, restated by the mock so a test can see it.
    expect(content).toContain('have not changed anything');
  });

  it('is deterministic', () => {
    const request = {
      messages: [{ role: 'user', content: 'Why is T14 slow?' }],
      tools: [{ function: { name: 'get_junction_state' } }],
    };
    expect(respond(request)).toEqual(respond(request));
  });

  it('answers in plain text when no tools are offered', () => {
    const reply = respond({
      messages: [{ role: 'user', content: 'hello' }],
    }) as { choices: Array<{ message: { content: string } }> };
    expect(reply.choices[0].message.content).toContain('no tools were offered');
  });
});
