import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import app from '../src/app';
import pool from '../src/config/db';
import { env } from '../src/config/env';
import { AiModel } from '../src/models/ai.model';
import { AiChatModel } from '../src/models/aiChat.model';
import { InboxModel } from '../src/models/inbox.model';
import { PhaseTimingModel } from '../src/models/phaseTiming.model';
import { simServer } from '../src/engine/simServer';
import { controllableJunctionIds } from '../src/lib/access';
import { actionByKind } from '../src/lib/ai/actions/registry';
import { contextFor } from '../src/lib/ai/actions/service';
import { callTool, toolSpecs } from '../src/lib/ai/tools';
import type { ToolContext } from '../src/lib/ai/tools/types';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';
import type { ActionPolicy } from '../src/lib/ai/agentConfig';
import type { AgentConfig } from '../src/models/ai.model';

/**
 * The assistant reading and changing a timing plan.
 *
 * A card here is the person's own change: it is gated exactly as the desk's
 * editor is, takes the same path, and is never stepped or held back by the
 * AI's cooldown. The table below is the whole gating matrix.
 */

jest.setTimeout(900_000);

const PREFIX = 'timing-assistant';
const ACCOUNTS = ['admin', 'trainee', 'technician', 'senior', 'outsider', 'suspended'] as const;
type Account = (typeof ACCOUNTS)[number];

const PERMISSIONS: Record<Account, string[]> = {
  admin: [],
  trainee: [],
  technician: ['control', 'mode', 'preempt'],
  senior: ['control', 'mode', 'preempt', 'manual', 'timing'],
  outsider: ['control', 'mode', 'preempt', 'manual', 'timing'],
  suspended: ['control', 'mode', 'preempt', 'manual', 'timing'],
};

interface Who {
  id: number;
  token: string;
  role: 'ADMIN' | 'MAINTAINER';
  conversation: string | null;
}

const users = {} as Record<Account, Who>;
let junctionId = '';
let otherJunctionId = '';
let planAtStart: Array<{ idx: number; green: number; minGreen: number; maxGreen: number }> = [];
let configAtStart: AgentConfig | null = null;

/** Every action may be proposed, so the cards are about timing and not policy. */
const ALL_SUGGEST: ActionPolicy = {
  timing: 'suggest',
  prefer: 'suggest',
  wo: 'suggest',
  mode: 'suggest',
  wave: 'suggest',
  rule: 'suggest',
};

const tokenFor = (id: number, username: string, role: string): string =>
  jwt.sign({ id, username, role, tv: 0 }, env.JWT_SECRET, { expiresIn: '1h' });

async function ctxFor(account: Account): Promise<ToolContext> {
  const who = users[account];
  const config = await AiModel.getPublicConfig();
  if (!config) throw new Error('the test database has no AI configuration');
  return {
    userId: who.id,
    role: who.role,
    junctionIds: await controllableJunctionIds(who.id, who.role),
    config,
    conversationId: who.conversation,
    experimentRuns: 0,
  };
}

/** What the model does: call the tool. */
async function call(kind: string, ctx: ToolContext, params: unknown) {
  return callTool(kind, ctx, JSON.stringify(params));
}

// An administrator may read any card, which is how a card built for an account
// that cannot sign in is still inspected.
const read = (id: string, account: Account = 'admin') =>
  request(app).get(`/api/ai/actions/${id}`).set('Authorization', `Bearer ${users[account].token}`);
const cancel = (id: string, account: Account) =>
  request(app)
    .post(`/api/ai/actions/${id}/cancel`)
    .set('Authorization', `Bearer ${users[account].token}`);
const approve = (id: string, account: Account, body: Record<string, unknown> = {}) =>
  request(app)
    .post(`/api/ai/actions/${id}/approve`)
    .set('Authorization', `Bearer ${users[account].token}`)
    .send(body);

const checksOf = (card: {
  body: {
    data: { preview: { checks: Array<{ level: string; text: { text?: string } | string }> } };
  };
}) => card.body.data.preview.checks;
const badChecks = (card: Parameters<typeof checksOf>[0]) =>
  checksOf(card)
    .filter((check) => check.level === 'bad')
    .map((check) => (typeof check.text === 'string' ? check.text : (check.text?.text ?? '')));

async function setPolicy(overrides: Partial<ActionPolicy> = {}) {
  await AiModel.updateConfig({ actionPolicy: { ...ALL_SUGGEST, ...overrides } });
}

beforeAll(async () => {
  await acquireDbLock();

  const hash = await bcrypt.hash('irrelevant', 10);
  const names = ACCOUNTS.map((account) => `${PREFIX}-${account}`);
  await pool.query('DELETE FROM users WHERE username = ANY($1::text[])', [names]);

  const junction = await pool.query<{ id: string }>(
    "SELECT id FROM junction_def WHERE code = 'T14'"
  );
  junctionId = junction.rows[0].id;
  const other = await pool.query<{ id: string }>("SELECT id FROM junction_def WHERE code = 'T01'");
  otherJunctionId = other.rows[0].id;

  // The zone T14 is in, and one that is not.
  const own = await pool.query<{ subsystem_id: number }>(
    'SELECT subsystem_id FROM junction_subsystem WHERE junction_id = $1 LIMIT 1',
    [junctionId]
  );
  const elsewhere = await pool.query<{ id: number }>(
    `SELECT id FROM subsystems
      WHERE id NOT IN (SELECT subsystem_id FROM junction_subsystem WHERE junction_id = $1)
      ORDER BY id LIMIT 1`,
    [junctionId]
  );

  for (const account of ACCOUNTS) {
    const role = account === 'admin' ? 'ADMIN' : 'MAINTAINER';
    const created = await pool.query<{ id: number }>(
      `INSERT INTO users (username, email, password_hash, role, must_change_password, status)
       VALUES ($1, $2, $3, $4, FALSE, $5) RETURNING id`,
      [
        `${PREFIX}-${account}`,
        `${PREFIX}-${account}@example.com`,
        hash,
        role,
        account === 'suspended' ? 'suspended' : 'active',
      ]
    );
    const id = created.rows[0].id;
    if (account !== 'admin') {
      await pool.query(
        `INSERT INTO maintainer_subsystem (user_id, subsystem_id, role)
         VALUES ($1, $2, 'primary') ON CONFLICT DO NOTHING`,
        [id, account === 'outsider' ? elsewhere.rows[0].id : own.rows[0].subsystem_id]
      );
      await pool.query(
        `INSERT INTO maintainer_permission (user_id, perm)
         SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
        [id, PERMISSIONS[account]]
      );
    }
    users[account] = {
      id,
      token: tokenFor(id, `${PREFIX}-${account}`, role),
      role,
      conversation: await AiChatModel.create(id, 'timing assistant tests'),
    };
  }

  // Traffic the suggestion can be measured from when the live controller has
  // not seen any arrivals yet: a week of snapshots with a few hundred vehicles
  // an hour on every approach.
  for (let i = 0; i < 40; i += 1) {
    await pool.query(
      `INSERT INTO metrics_snapshots (junction_id, recorded_at, sim_t, phase, interval, queues,
                                      queue_max, queue_avg, wait_avg, wait_max, served, mode,
                                      served_delta, wait_interval)
       VALUES ($1, NOW() - ($2 || ' hours')::interval, 0, 0, 'G', '[1,2]'::jsonb, 5, 1, 10, 20, 100, 'fixed', 5000, 10)`,
      [junctionId, String(i * 4)]
    );
  }

  planAtStart = (await PhaseTimingModel.list(junctionId)).map((row) => ({
    idx: row.phase_idx,
    green: row.green,
    minGreen: row.min_green,
    maxGreen: row.max_green,
  }));
  configAtStart = await AiModel.getPublicConfig();
  await AiModel.updateConfig({ autonomy: 'suggest', actionPolicy: ALL_SUGGEST });

  await simServer.initialize();
});

afterAll(async () => {
  if (configAtStart) {
    await AiModel.updateConfig({
      autonomy: configAtStart.autonomy,
      actionPolicy: configAtStart.actionPolicy,
    });
  }
  for (const account of ACCOUNTS) {
    await pool.query('DELETE FROM ai_action WHERE user_id = $1', [users[account].id]);
  }
  await pool.query("DELETE FROM incident WHERE kind IN ('timing_changed', 'timing_undone')");
  await pool.query('DELETE FROM ai_applied WHERE junction_id = $1', [junctionId]);
  await pool.query('DELETE FROM suggestion WHERE junction_ids @> ARRAY[$1]::text[]', [junctionId]);
  await pool.query('DELETE FROM metrics_snapshots WHERE junction_id = $1', [junctionId]);
  for (const row of planAtStart) {
    await PhaseTimingModel.update(junctionId, row.idx, {
      green: row.green,
      min_green: row.minGreen,
      max_green: row.maxGreen,
      ai_min_green: null,
      ai_max_green: null,
    });
  }
  await pool.query('DELETE FROM users WHERE username = ANY($1::text[])', [
    ACCOUNTS.map((account) => `${PREFIX}-${account}`),
  ]);
  simServer.stop();
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  // Cards a test left waiting would stop the next one being built.
  await pool.query('DELETE FROM ai_action WHERE user_id = ANY($1::int[])', [
    ACCOUNTS.map((account) => users[account].id),
  ]);
  await pool.query("DELETE FROM incident WHERE kind IN ('timing_changed', 'timing_undone')");
  await pool.query('DELETE FROM ai_applied WHERE junction_id = $1', [junctionId]);
  await pool.query('DELETE FROM suggestion WHERE junction_ids @> ARRAY[$1]::text[]', [junctionId]);
});

/* ------------------------------------------------------------- the matrix */

interface Row {
  account: Account;
  /** The junction is in this account's zones, so it can read and act. */
  inZone: boolean;
  /** It holds Edit timing plans, so the cards are offered at all. */
  mayEdit: boolean;
}

const MATRIX: Row[] = [
  { account: 'trainee', inZone: true, mayEdit: false },
  { account: 'technician', inZone: true, mayEdit: false },
  { account: 'senior', inZone: true, mayEdit: true },
  { account: 'outsider', inZone: false, mayEdit: true },
  { account: 'admin', inZone: true, mayEdit: true },
  { account: 'suspended', inZone: false, mayEdit: true },
];

describe.each(MATRIX)('$account', (row) => {
  it('reads the plan and the suggestion, or is told the junction is not available', async () => {
    const ctx = await ctxFor(row.account);

    for (const kind of ['get_timing', 'suggest_timing']) {
      const result = await call(kind, ctx, { code: 'T14' });
      if (row.inZone) {
        expect(result.ok).toBe(true);
      } else {
        expect(result.ok).toBe(false);
        expect(result.error).toMatch(/No junction .* is available to you/);
      }
    }
  });

  it('is offered the three timing cards only with Edit timing plans', async () => {
    const ctx = await ctxFor(row.account);
    const offered = (await toolSpecs(ctx)).map((spec) => spec.function.name);

    for (const kind of ['set_timing', 'respond_to_limit_request', 'undo_timing_change']) {
      expect(offered.includes(kind)).toBe(row.mayEdit);
    }
  });

  it('cannot approve a card for a junction outside its zones', async () => {
    const ctx = await ctxFor(row.account);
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

    const setTiming = await call('set_timing', ctx, {
      code: 'T14',
      phases: [{ phase: 'P1', green: 20 }],
    });
    const respond = await call('respond_to_limit_request', ctx, {
      id: suggestion.id,
      answer: 'widen',
    });
    const undo = await call('undo_timing_change', ctx, { code: 'T14' });

    if (!row.mayEdit) {
      for (const result of [setTiming, respond, undo]) {
        expect(result.ok).toBe(false);
        expect(result.error).toContain('not one this account may make');
      }
      return;
    }

    for (const result of [setTiming, respond, undo]) {
      expect(result.ok).toBe(true);
      const card = await read(result.action!.id);
      const bad = badChecks(card as never).join(' ');
      if (row.inZone) {
        // Nothing here is refused for an account that may edit this junction.
        expect(bad).not.toMatch(/available to you/);
        continue;
      }
      expect(bad).toMatch(/No junction .* is available to you|not available to you/);
      const decided = await approve(result.action!.id, row.account);
      // A suspended account cannot sign in at all, so it decides nothing.
      expect([401, 403, 409]).toContain(decided.status);
    }
  });

  it('applies a change only when it may edit a junction in its zones', async () => {
    if (!row.mayEdit || !row.inZone) return;
    const ctx = await ctxFor(row.account);

    const proposed = await call('set_timing', ctx, {
      code: 'T14',
      phases: [{ phase: 'P1', green: 20 }],
    });
    expect(proposed.ok).toBe(true);
    const card = await read(proposed.action!.id, row.account);
    expect(badChecks(card as never)).toEqual([]);

    const decided = await approve(proposed.action!.id, row.account);
    expect(decided.status).toBe(200);
    const saved = await pool.query<{ green: string }>(
      'SELECT green FROM phase_timing WHERE junction_id = $1 AND phase_idx = 0',
      [junctionId]
    );
    expect(Number(saved.rows[0].green)).toBe(20);

    // Put it back, so the next row of the matrix starts from the same plan.
    await pool.query(
      'UPDATE phase_timing SET green = $2 WHERE junction_id = $1 AND phase_idx = 0',
      [junctionId, planAtStart[0].green]
    );
  });
});

/* ------------------------------------------------------- naming a phase */

describe('naming a phase', () => {
  it('takes a P-number, a number, an approach or a phase name', async () => {
    const ctx = await ctxFor('admin');

    for (const [phase, idx] of [
      ['P2', 1],
      [2, 1],
      ['east', 1],
      ['S ALL MOVEMENTS', 2],
    ] as const) {
      const proposed = await call('set_timing', ctx, {
        code: 'T14',
        phases: [{ phase, green: 22 }],
      });
      expect(proposed.ok).toBe(true);
      const card = await read(proposed.action!.id, 'admin');
      expect(badChecks(card as never)).toEqual([]);
      const row = card.body.data.preview.rows[0];
      expect(row.label.text).toContain(`P${idx + 1}`);
      expect(row.label.text).toContain(`${['N', 'E', 'S', 'W'][idx]} · all movements`);
      expect(row.after.text).toBe('22 s');
      // A conversation holds three cards at a time, so each one is closed.
      await cancel(proposed.action!.id, 'admin');
    }
  });

  it('refuses a word that is not a phase, and lists the phases', async () => {
    const ctx = await ctxFor('admin');
    const proposed = await call('set_timing', ctx, {
      code: 'T14',
      phases: [{ phase: 'banana', green: 22 }],
    });

    const card = await read(proposed.action!.id, 'admin');
    const bad = badChecks(card as never).join(' ');
    expect(bad).toContain('banana');
    expect(bad).toContain('P1 N · all movements');
    expect(bad).toContain('P4 W · all movements');
    expect((await approve(proposed.action!.id, 'admin')).status).toBe(409);
  });

  it('refuses a word that could be two phases rather than guessing', async () => {
    const ctx = await ctxFor('admin');
    const proposed = await call('set_timing', ctx, {
      code: 'T01',
      phases: [{ phase: 'east', green: 22 }],
    });

    const card = await read(proposed.action!.id, 'admin');
    const bad = badChecks(card as never).join(' ');
    expect(bad).toContain('P1');
    expect(bad).toContain('P2');
  });
});

/* ------------------------------------------------------------ the checks */

describe('what a timing card checks', () => {
  it('refuses a value outside the limits in the preview and at execution', async () => {
    const ctx = await ctxFor('admin');
    // Six seconds is inside the outer bound the arguments carry and outside the
    // limit for a through phase, so the card itself has to refuse it.
    const proposed = await call('set_timing', ctx, {
      code: 'T14',
      phases: [{ phase: 'P1', green: 6 }],
    });

    const card = await read(proposed.action!.id, 'admin');
    expect(badChecks(card as never).join(' ')).toContain('outside the safety limits (7–120 s)');
    expect((await approve(proposed.action!.id, 'admin')).status).toBe(409);

    // The path that applies it refuses as well, not only the card.
    const definition = actionByKind('set_timing')!;
    const actionCtx = await contextFor({
      userId: users.admin.id,
      role: 'ADMIN',
      junctionIds: null,
      config: ctx.config,
      conversationId: null,
    });
    await expect(
      definition.execute(actionCtx, { code: 'T14', phases: [{ phase: 'P1', green: 6 }] })
    ).rejects.toThrow(/outside the safety limits/);

    // A value beyond the outer bound is refused before a card exists at all, so
    // the model is told the limit rather than shown a card it cannot approve.
    const beyond = await call('set_timing', ctx, {
      code: 'T14',
      phases: [{ phase: 'P1', green: 200 }],
    });
    expect(beyond.ok).toBe(false);
    expect(beyond.error).toMatch(/Invalid arguments.*green/);
  });

  it('refuses a range whose longest is not above its shortest', async () => {
    const ctx = await ctxFor('admin');
    const proposed = await call('set_timing', ctx, {
      code: 'T14',
      phases: [{ phase: 'P1', minGreen: 50, maxGreen: 50 }],
    });
    const card = await read(proposed.action!.id, 'admin');
    expect(badChecks(card as never).join(' ')).toContain('shortest');
  });

  it('warns about a short green, a long cycle and the mode the junction is in', async () => {
    const ctx = await ctxFor('admin');
    const proposed = await call('set_timing', ctx, {
      code: 'T14',
      phases: [
        { phase: 'P1', green: 8 },
        { phase: 'P2', green: 100 },
        { phase: 'P3', green: 100 },
        { phase: 'P4', green: 100 },
      ],
    });
    const card = await read(proposed.action!.id, 'admin');
    const warnings = checksOf(card as never)
      .filter((check) => check.level === 'warn')
      .map((check) => (typeof check.text === 'string' ? check.text : (check.text?.text ?? '')))
      .join(' ');
    expect(warnings).toContain('pedestrians');
    expect(warnings).toContain('cycle is long');
  });

  it('refuses switching to fixed mode without the mode permission', async () => {
    await pool.query("DELETE FROM maintainer_permission WHERE user_id = $1 AND perm = 'mode'", [
      users.senior.id,
    ]);
    const ctx = await ctxFor('senior');
    const proposed = await call('set_timing', ctx, {
      code: 'T14',
      phases: [{ phase: 'P1', green: 20 }],
      alsoSetFixed: true,
    });
    const card = await read(proposed.action!.id, 'senior');
    expect(badChecks(card as never).join(' ')).toContain('mode permission');
    expect((await approve(proposed.action!.id, 'senior')).status).toBe(409);

    await pool.query('INSERT INTO maintainer_permission (user_id, perm) VALUES ($1, $2)', [
      users.senior.id,
      'mode',
    ]);
  });

  it('refuses a change when the permission is gone by the time it is approved', async () => {
    const ctx = await ctxFor('senior');
    const proposed = await call('set_timing', ctx, {
      code: 'T14',
      phases: [{ phase: 'P1', green: 20 }],
    });
    expect(proposed.ok).toBe(true);

    await pool.query("DELETE FROM maintainer_permission WHERE user_id = $1 AND perm = 'timing'", [
      users.senior.id,
    ]);
    const decided = await approve(proposed.action!.id, 'senior');
    expect(decided.status).toBe(403);

    await pool.query('INSERT INTO maintainer_permission (user_id, perm) VALUES ($1, $2)', [
      users.senior.id,
      'timing',
    ]);
  });

  it('is never stepped, and never held back by the AI cooldown', async () => {
    // The AI changed this junction a moment ago, which holds its own changes back.
    await AiModel.recordApplied({
      junctionId,
      param: 'green:0',
      before: 14,
      after: 20,
    });

    const ctx = await ctxFor('admin');
    const proposed = await call('set_timing', ctx, {
      code: 'T14',
      phases: [{ phase: 'P1', green: 60 }],
    });
    const card = await read(proposed.action!.id, 'admin');
    const texts = checksOf(card as never).map((check) =>
      typeof check.text === 'string' ? check.text : (check.text?.text ?? '')
    );
    expect(texts.join(' ')).not.toMatch(/cooldown|step/i);
    expect(card.body.data.preview.rows[0].after.text).toBe('60 s');

    const decided = await approve(proposed.action!.id, 'admin');
    expect(decided.status).toBe(200);
    const saved = await pool.query<{ green: string }>(
      'SELECT green FROM phase_timing WHERE junction_id = $1 AND phase_idx = 0',
      [junctionId]
    );
    expect(Number(saved.rows[0].green)).toBe(60);
  });

  it('is refused when Timing is off in AI control', async () => {
    await setPolicy({ timing: 'off' });
    try {
      for (const [kind, params] of [
        ['set_timing', { code: 'T14', phases: [{ phase: 'P1', green: 20 }] }],
        ['undo_timing_change', { code: 'T14' }],
      ] as const) {
        const ctx = await ctxFor('admin');
        const proposed = await call(kind, ctx, params);
        const card = await read(proposed.action!.id, 'admin');
        expect(badChecks(card as never).join(' ')).toContain('switched off in AI control');
        expect((await approve(proposed.action!.id, 'admin')).status).toBe(409);
      }
    } finally {
      await setPolicy();
    }
  });

  it('is refused while autonomy is off, whatever the action’s policy says', async () => {
    await AiModel.updateConfig({ autonomy: 'off' });
    try {
      const ctx = await ctxFor('admin');
      const proposed = await call('set_timing', ctx, {
        code: 'T14',
        phases: [{ phase: 'P1', green: 20 }],
      });
      const card = await read(proposed.action!.id, 'admin');
      expect(badChecks(card as never).join(' ')).toContain('switched off in AI control');
      expect((await approve(proposed.action!.id, 'admin')).status).toBe(409);
    } finally {
      await AiModel.updateConfig({ autonomy: 'suggest' });
    }
  });
});

/* ------------------------------------------------ the suggestion and undo */

describe('the suggestion from traffic', () => {
  it('fills a card with the suggested greens, and says where the flow came from', async () => {
    const ctx = await ctxFor('admin');
    const read_ = await call('suggest_timing', ctx, { code: 'T14' });
    expect(read_.ok).toBe(true);
    const output = JSON.parse(read_.content) as {
      flowSource: string;
      phases: Array<{ phase: string; fromS: number; toS: number }>;
      effect: { cycleBeforeS: number; cycleAfterS: number };
    };
    expect(output.flowSource).toMatch(/controller|days/);
    expect(output.phases).toHaveLength(4);
    expect(output.effect.cycleAfterS).toBeGreaterThan(0);

    const proposed = await call('set_timing', ctx, { code: 'T14', useSuggestion: true });
    const card = await read(proposed.action!.id, 'admin');
    expect(badChecks(card as never)).toEqual([]);
    const after = card.body.data.preview.rows
      .filter((row: { label: { text?: string } }) => row.label.text?.includes('green'))
      .map((row: { after: { text?: string } }) => row.after.text);
    expect(after).toEqual(output.phases.map((phase) => `${phase.toS} s`));
  });
});

describe('a maintainer’s change from chat', () => {
  it('notifies the administrators, and their Undo puts the plan back', async () => {
    const before = simServer.plan(junctionId)!;
    const ctx = await ctxFor('senior');
    const proposed = await call('set_timing', ctx, {
      code: 'T14',
      phases: [{ phase: 'P1', green: 33 }],
      reason: 'Evening peak',
    });
    const decided = await approve(proposed.action!.id, 'senior');
    expect(decided.status).toBe(200);

    const notices = await pool.query<{
      steps: { actor?: string; reason?: string; via?: string };
      junction_ids: string[];
    }>("SELECT steps, junction_ids FROM incident WHERE kind = 'timing_changed'");
    expect(notices.rows).toHaveLength(1);
    expect(notices.rows[0].steps.actor).toBe(`${PREFIX}-senior`);
    expect(notices.rows[0].steps.reason).toBe('Evening peak');
    expect(notices.rows[0].steps.via).toBe('assistant');

    const audit = await pool.query<{ after: { via?: string; conversationId?: string } }>(
      "SELECT after FROM audit_log WHERE action = 'command.setTiming' AND junction_id = $1 ORDER BY id DESC LIMIT 1",
      [junctionId]
    );
    expect(audit.rows[0].after.via).toBe('assistant');
    expect(audit.rows[0].after.conversationId).toBe(users.senior.conversation);

    const undo = await request(app)
      .post(`/api/junctions/${junctionId}/timing/undo`)
      .set('Authorization', `Bearer ${users.admin.token}`);
    expect(undo.status).toBe(200);
    const saved = await pool.query<{ green: string }>(
      'SELECT green FROM phase_timing WHERE junction_id = $1 AND phase_idx = 0',
      [junctionId]
    );
    expect(Number(saved.rows[0].green)).toBe(before.greens[0]);
  });

  it('can be put back from the assistant as well', async () => {
    const before = simServer.plan(junctionId)!;
    const ctx = await ctxFor('admin');
    const change = await call('set_timing', ctx, {
      code: 'T14',
      phases: [{ phase: 'P1', green: 41 }],
    });
    expect((await approve(change.action!.id, 'admin')).status).toBe(200);

    const undo = await call('undo_timing_change', ctx, { code: 'T14' });
    const card = await read(undo.action!.id, 'admin');
    expect(badChecks(card as never)).toEqual([]);
    const decided = await approve(undo.action!.id, 'admin');
    expect(decided.status).toBe(200);

    const saved = await pool.query<{ green: string }>(
      'SELECT green FROM phase_timing WHERE junction_id = $1 AND phase_idx = 0',
      [junctionId]
    );
    expect(Number(saved.rows[0].green)).toBe(before.greens[0]);
  });

  it('answers the AI’s request to widen a limit, and closes it for everyone', async () => {
    await pool.query(
      'UPDATE phase_timing SET max_green = 35 WHERE junction_id = $1 AND phase_idx = 1',
      [junctionId]
    );
    const suggestion = await InboxModel.upsertSuggestion({
      key: `widen:${junctionId}:1`,
      kind: 'timing',
      junctionIds: [junctionId],
      title: 'Widen P2’s longest-green limit 35 → 45 s',
      why: ['The phase keeps maxing out'],
      action: { phases: [{ idx: 1, maxGreen: 45 }] },
      safety: { ok: true, text: 'inside the limits' },
      confidence: 0.7,
      risk: 'medium',
      source: 'review',
    });

    const ctx = await ctxFor('senior');
    const proposed = await call('respond_to_limit_request', ctx, {
      id: suggestion.id,
      answer: 'widen',
    });
    const card = await read(proposed.action!.id, 'senior');
    expect(badChecks(card as never)).toEqual([]);
    expect((await approve(proposed.action!.id, 'senior')).status).toBe(200);

    const saved = await pool.query<{ max_green: string; status: string }>(
      `SELECT max_green, (SELECT status FROM suggestion WHERE id = $2) AS status
         FROM phase_timing WHERE junction_id = $1 AND phase_idx = 1`,
      [junctionId, suggestion.id]
    );
    expect(Number(saved.rows[0].max_green)).toBe(45);
    expect(saved.rows[0].status).toBe('applied');

    // The administrator was told, as for any maintainer's timing change.
    const notices = await pool.query<{ steps: { via?: string } }>(
      "SELECT steps FROM incident WHERE kind = 'timing_changed'"
    );
    expect(notices.rows[0].steps.via).toBe(`suggestion:${suggestion.id}`);
  });

  it('keeps the limit when the answer is to keep it', async () => {
    const suggestion = await InboxModel.upsertSuggestion({
      key: `widen:${junctionId}:2`,
      kind: 'timing',
      junctionIds: [junctionId],
      title: 'Widen P3’s longest-green limit 35 → 45 s',
      why: ['The phase keeps maxing out'],
      action: { phases: [{ idx: 2, maxGreen: 45 }] },
      safety: { ok: true, text: 'inside the limits' },
      confidence: 0.7,
      risk: 'medium',
      source: 'review',
    });

    const ctx = await ctxFor('senior');
    const proposed = await call('respond_to_limit_request', ctx, {
      id: suggestion.id,
      answer: 'keep',
    });
    expect((await approve(proposed.action!.id, 'senior')).status).toBe(200);

    const status = await pool.query<{ status: string }>(
      'SELECT status FROM suggestion WHERE id = $1',
      [suggestion.id]
    );
    expect(status.rows[0].status).toBe('rejected');
  });
});

/* ---------------------------------------------------------------- reading */

describe('what the assistant reads', () => {
  it('reports the plan, what the mode means, the load and the caller’s rights', async () => {
    const ctx = await ctxFor('senior');
    const result = await call('get_timing', ctx, { code: 'T14' });
    const output = JSON.parse(result.content) as {
      mode: string;
      modeMeaning: string;
      cycleS: number;
      phases: Array<{
        phase: string;
        approaches: string[];
        greenS: number;
        rangeS: number[];
        loadPct: number;
      }>;
      canEdit: boolean;
      whyNot: string | null;
      lastChange: unknown;
    };

    expect(output.modeMeaning).toMatch(/mode/);
    expect(output.cycleS).toBeGreaterThan(0);
    expect(output.phases).toHaveLength(4);
    expect(output.phases[0]).toMatchObject({ phase: 'P1', approaches: ['North'] });
    expect(output.canEdit).toBe(true);
    expect(output.whyNot).toBeNull();
  });

  it('says who can change a plan this account may not', async () => {
    const ctx = await ctxFor('technician');
    const result = await call('get_timing', ctx, { code: 'T14' });
    const output = JSON.parse(result.content) as { canEdit: boolean; whyNot: string };

    expect(output.canEdit).toBe(false);
    expect(output.whyNot).toContain('Edit timing plans');
  });

  it('mentions timing in the general state of a junction', async () => {
    const ctx = await ctxFor('admin');
    const result = await call('get_junction_state', ctx, { code: 'T14' });
    const output = JSON.parse(result.content) as {
      timing: { cycleS: number | null; busiestPhase: { phase: string; loadPct: number } | null };
    };

    expect(output.timing.cycleS).toBeGreaterThan(0);
    expect(output.timing.busiestPhase?.phase).toMatch(/^P\d$/);
  });
});
