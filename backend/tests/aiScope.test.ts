import request from 'supertest';
import jwt from 'jsonwebtoken';
import pool from '../src/config/db';
import app from '../src/app';
import { env } from '../src/config/env';
import { AiModel } from '../src/models/ai.model';
import { AiChatModel } from '../src/models/aiChat.model';
import { InboxModel } from '../src/models/inbox.model';
import { simServer } from '../src/engine/simServer';
import { runAnalysers } from '../src/lib/ai/analysers/runner';
import { callTool } from '../src/lib/ai/tools';
import type { ToolContext } from '../src/lib/ai/tools/types';
import { inAiScope, type ActionPolicy, type Capability } from '../src/lib/ai/agentConfig';
import type { AgentConfig } from '../src/models/ai.model';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * What the AI's junction scope limits.
 *
 * It limits what the AI changes, everywhere it can change something: the
 * analysers' suggestions and the assistant's cards. What the assistant reads
 * is not limited by it — an operator can still ask about any junction they can
 * see.
 */

jest.setTimeout(900_000);

const ADMIN = 'ai-scope-admin';
const SUGGEST: ActionPolicy = {
  timing: 'suggest',
  prefer: 'suggest',
  wo: 'suggest',
  mode: 'suggest',
  wave: 'suggest',
  rule: 'suggest',
};

let adminToken = '';
let adminId = 0;
let conversationId = '';
let junctionId = '';
let otherJunctionId = '';
let junctionIds: string[] = [];
let configAtStart: AgentConfig | null = null;

async function setConfig(opts: {
  autonomy?: 'off' | 'suggest' | 'auto';
  actionPolicy?: ActionPolicy;
  junctionScope?: string[];
  capabilities?: Partial<Record<Capability, boolean>>;
}): Promise<void> {
  let capabilities: Record<Capability, boolean> | undefined;
  if (opts.capabilities) {
    const current = await AiModel.getPublicConfig();
    capabilities = {
      ...(current?.capabilities ?? ({} as Record<Capability, boolean>)),
      ...opts.capabilities,
    } as Record<Capability, boolean>;
  }
  await AiModel.updateConfig({
    ...(opts.autonomy ? { autonomy: opts.autonomy } : {}),
    ...(opts.actionPolicy ? { actionPolicy: opts.actionPolicy } : {}),
    ...(opts.junctionScope ? { junctionScope: opts.junctionScope } : {}),
    ...(capabilities ? { capabilities } : {}),
  });
}

async function ctxFor(): Promise<ToolContext> {
  const config = await AiModel.getPublicConfig();
  if (!config) throw new Error('the test database has no AI configuration');
  return {
    userId: adminId,
    role: 'ADMIN',
    junctionIds: null,
    config,
    conversationId,
    experimentRuns: 0,
  };
}

const call = (kind: string, ctx: ToolContext, params: unknown) =>
  callTool(kind, ctx, JSON.stringify(params));

const readCard = (id: string) =>
  request(app).get(`/api/ai/actions/${id}`).set('Authorization', `Bearer ${adminToken}`);
const approve = (id: string) =>
  request(app)
    .post(`/api/ai/actions/${id}/approve`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({});

const badChecks = (card: {
  body: {
    data?: { preview?: { checks: Array<{ level: string; text: { text?: string } | string }> } };
  };
}) =>
  (card.body.data?.preview?.checks ?? [])
    .filter((check) => check.level === 'bad')
    .map((check) => (typeof check.text === 'string' ? check.text : (check.text?.text ?? '')));

const suggestions = (kind?: string) =>
  InboxModel.listSuggestions(null, 100).then((rows) =>
    kind ? rows.filter((row) => row.kind === kind) : rows
  );

/** A rule that opens on every junction and clears itself within seconds. */
async function seedFlapping(rule: string): Promise<void> {
  const now = Date.now();
  for (let i = 0; i < 6; i += 1) {
    for (const id of junctionIds) {
      const opened = new Date(now - (i + 1) * 120_000);
      await pool.query(
        `INSERT INTO alerts (junction_id, rule, severity, title, detail, state, opened_at, resolved_at)
         VALUES ($1,$2,'critical','flapping test','detail','resolved',$3,$4)`,
        [id, rule, opened, new Date(opened.getTime() + 20_000)]
      );
    }
  }
}

/** One junction left in fixed mode, waiting four times its adaptive baseline. */
async function seedModeMismatch(): Promise<void> {
  const now = Date.now();
  for (let i = 0; i < 5; i += 1) {
    await pool.query(
      `INSERT INTO metrics_snapshots (junction_id, recorded_at, sim_t, phase, interval, queues,
                                      queue_max, queue_avg, wait_avg, wait_max, served, mode,
                                      served_delta, wait_interval)
       VALUES ($1, $2, 0, 0, 'G', '[1,2]'::jsonb, 5, 1, 40, 60, 100, 'fixed', 5, 40),
              ($1, $3, 0, 0, 'G', '[1,2]'::jsonb, 5, 1, 10, 20, 100, 'actuated', 5, 10)`,
      [junctionId, new Date(now - (i + 1) * 60_000), new Date(now - 6 * 3_600_000 - i * 60_000)]
    );
  }
}

beforeAll(async () => {
  await acquireDbLock();

  await pool.query('DELETE FROM users WHERE username = $1', [ADMIN]);
  const created = await pool.query<{ id: number }>(
    `INSERT INTO users (username, email, password_hash, role, must_change_password)
     VALUES ($1, $2, 'irrelevant', 'ADMIN', FALSE) RETURNING id`,
    [ADMIN, `${ADMIN}@example.com`]
  );
  adminId = created.rows[0].id;
  adminToken = jwt.sign({ id: adminId, username: ADMIN, role: 'ADMIN', tv: 0 }, env.JWT_SECRET, {
    expiresIn: '1h',
  });
  conversationId = await AiChatModel.create(adminId, 'scope tests');

  const rows = await pool.query<{ id: string; code: string }>(
    'SELECT id, code FROM junction_def ORDER BY code'
  );
  junctionIds = rows.rows.map((row) => row.id);
  junctionId = rows.rows.find((row) => row.code === 'T14')?.id ?? rows.rows[0].id;
  otherJunctionId = rows.rows.find((row) => row.code === 'T01')?.id ?? rows.rows[1].id;

  configAtStart = await AiModel.getPublicConfig();
  await setConfig({ autonomy: 'suggest', actionPolicy: SUGGEST, junctionScope: [] });
  await simServer.initialize();
});

afterAll(async () => {
  if (configAtStart) {
    await setConfig({
      autonomy: configAtStart.autonomy,
      actionPolicy: configAtStart.actionPolicy,
      junctionScope: configAtStart.junctionScope,
    });
  }
  await pool.query('DELETE FROM ai_action WHERE user_id = $1', [adminId]);
  await pool.query('DELETE FROM suggestion');
  await pool.query("DELETE FROM incident WHERE kind IN ('flapping', 'timing_changed')");
  await pool.query('DELETE FROM alerts');
  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = $1', [junctionId]);
  await pool.query('DELETE FROM users WHERE username = $1', [ADMIN]);
  simServer.stop();
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  await pool.query('UPDATE alerts SET incident_id = NULL, muted = FALSE');
  await pool.query('DELETE FROM alerts');
  await pool.query('DELETE FROM suggestion');
  await pool.query('DELETE FROM incident');
  await pool.query('DELETE FROM ai_action WHERE user_id = $1', [adminId]);
  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = $1', [junctionId]);
  await setConfig({ autonomy: 'suggest', actionPolicy: SUGGEST, junctionScope: [] });
});

/* ------------------------------------------------------------- the helper */

describe('the scope check', () => {
  it('is everything when the scope is empty, and all-or-nothing otherwise', () => {
    const config = { junctionScope: ['a', 'b'] };
    expect(inAiScope({ junctionScope: [] }, ['x', 'y'])).toBe(true);
    expect(inAiScope(config, ['a'])).toBe(true);
    expect(inAiScope(config, ['a', 'b'])).toBe(true);
    expect(inAiScope(config, ['a', 'x'])).toBe(false);
    expect(inAiScope(config, ['x'])).toBe(false);
    // An item that touches no junction is not limited by the scope.
    expect(inAiScope(config, [])).toBe(true);
  });
});

/* -------------------------------------------------------------- analysers */

describe('the analysers', () => {
  it('raise no mode suggestion for a junction outside the scope', async () => {
    await seedModeMismatch();

    await setConfig({ junctionScope: [otherJunctionId] });
    await runAnalysers();
    expect(await suggestions('mode')).toHaveLength(0);

    await setConfig({ junctionScope: [junctionId] });
    await runAnalysers();
    expect(await suggestions('mode')).toHaveLength(1);
  });

  it('raise a green wave only when every junction on the corridor is in scope', async () => {
    await setConfig({ capabilities: { wave: true } });
    await runAnalysers();
    const corridor = (await suggestions('wave'))[0];
    expect(corridor).toBeDefined();
    expect(corridor.junction_ids.length).toBeGreaterThanOrEqual(3);

    await pool.query("DELETE FROM suggestion WHERE kind = 'wave'");
    await setConfig({ junctionScope: corridor.junction_ids.slice(1) });
    await runAnalysers();
    expect(await suggestions('wave')).toHaveLength(0);

    await setConfig({ junctionScope: corridor.junction_ids });
    await runAnalysers();
    expect(await suggestions('wave')).toHaveLength(1);

    await setConfig({ capabilities: { wave: false } });
  });

  it('still raise a network-wide rule suggestion when the scope is set', async () => {
    await seedFlapping('detector_fault');
    await setConfig({ junctionScope: [junctionId] });

    await runAnalysers();
    expect(await suggestions('rule')).toHaveLength(1);
  });
});

/* ----------------------------------------------------------------- cards */

describe('the assistant’s cards', () => {
  const CARDS: Array<{ kind: string; params: (junction: string) => Record<string, unknown> }> = [
    { kind: 'set_timing', params: (code) => ({ code, phases: [{ phase: 'P1', green: 20 }] }) },
    { kind: 'set_mode', params: (code) => ({ code, mode: 'fixed' }) },
    { kind: 'undo_timing_change', params: (code) => ({ code }) },
  ];

  it.each(CARDS)(
    'refuses a $kind card for a junction outside the scope',
    async ({ kind, params }) => {
      await setConfig({ junctionScope: [otherJunctionId] });
      const ctx = await ctxFor();

      const proposed = await call(kind, ctx, params('T14'));
      expect(proposed.ok).toBe(true);
      const card = await readCard(proposed.action!.id);
      expect(badChecks(card).join(' ')).toContain('outside the AI scope');
      expect((await approve(proposed.action!.id)).status).toBe(409);
    }
  );

  it.each(CARDS)(
    'builds a $kind card for a junction inside the scope',
    async ({ kind, params }) => {
      await setConfig({ junctionScope: [junctionId] });
      const ctx = await ctxFor();

      const proposed = await call(kind, ctx, params('T14'));
      const card = await readCard(proposed.action!.id);
      expect(badChecks(card).join(' ')).not.toContain('outside the AI scope');
    }
  );

  it('refuses to answer the AI’s request for a junction outside the scope', async () => {
    const suggestion = await InboxModel.upsertSuggestion({
      key: `widen:${junctionId}:0`,
      kind: 'timing',
      junctionIds: [junctionId],
      title: 'Widen P1’s longest-green limit 35 → 45 s',
      why: ['The phase keeps maxing out'],
      action: { phases: [{ idx: 0, maxGreen: 45 }] },
      safety: { ok: true, text: 'inside the limits' },
      confidence: 0.7,
      risk: 'medium',
      source: 'review',
    });
    await setConfig({ junctionScope: [otherJunctionId] });
    const ctx = await ctxFor();

    const proposed = await call('respond_to_limit_request', ctx, {
      id: suggestion.id,
      answer: 'widen',
    });
    const card = await readCard(proposed.action!.id);
    expect(badChecks(card).join(' ')).toContain('outside the AI scope');
  });

  it('refuses a work order for an incident outside the scope', async () => {
    const incident = await InboxModel.upsertIncident({
      key: 'scope:test:incident',
      kind: 'junction',
      title: 'A test incident',
      severity: 'warning',
      rules: [],
      junctionIds: [junctionId],
      analysis: '',
      confidence: 0.5,
    });
    await setConfig({ junctionScope: [otherJunctionId] });
    const ctx = await ctxFor();

    const proposed = await call('create_work_order', ctx, {
      incidentId: Number(incident.id),
      assigneeTeam: 'Field team A',
      text: 'Check the detector loop.',
    });
    const card = await readCard(proposed.action!.id);
    expect(badChecks(card).join(' ')).toContain('outside the AI scope');
    expect((await approve(proposed.action!.id)).status).toBe(409);
  });
});

/* ---------------------------------------------------------------- reading */

describe('what the assistant reads', () => {
  it('still answers about a junction outside the AI scope', async () => {
    await setConfig({ junctionScope: [otherJunctionId] });
    const ctx = await ctxFor();

    for (const kind of ['get_timing', 'get_junction_state']) {
      const result = await call(kind, ctx, { code: 'T14' });
      expect(result.ok).toBe(true);
    }
  });
});
