import pool from '../src/config/db';
import { AiModel } from '../src/models/ai.model';
import { InboxModel } from '../src/models/inbox.model';
import { AuditModel } from '../src/models/audit.model';
import { simServer } from '../src/engine/simServer';
import { callTool, toolSpecs } from '../src/lib/ai/tools';
import type { ToolContext } from '../src/lib/ai/tools/types';
import { controllableJunctionIds } from '../src/lib/access';
import type { AgentConfig } from '../src/models/ai.model';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * What the chat assistant offers each kind of account.
 *
 * The table below is the decision, tool by tool: a tool that is not in it has
 * not been decided yet, and adding one without deciding shows up here. The
 * checks after it are the parts a table cannot hold — what a maintainer is
 * told about the AI, which proposals they may make, and what the audit log
 * shows them.
 */

jest.setTimeout(900_000);

const PREFIX = 'assistant-gating';
const ACCOUNTS = ['trainee', 'technician', 'senior', 'admin'] as const;
type Account = (typeof ACCOUNTS)[number];

const PERMISSIONS: Record<Account, string[]> = {
  trainee: [],
  technician: ['control', 'mode', 'preempt'],
  senior: ['control', 'mode', 'preempt', 'manual', 'timing'],
  admin: [],
};

/** What every account may be offered, whatever it holds. */
const EVERYONE = [
  'acknowledge_alert',
  'cannot_do',
  'get_ai_status',
  'get_analytics',
  'get_audit',
  'get_device_status',
  'get_history',
  'get_junction_state',
  'get_network_summary',
  'get_timing',
  'list_alerts',
  'list_inbox',
  'list_incidents',
  'list_experiments',
  'list_zones',
  'navigate',
  'set_preferences',
  'show_preferences',
  'suggest_timing',
  'summarize_period',
];

/** What only an administrator may be offered. */
const ADMIN_ONLY = [
  'assign_zone',
  'delete_maintainer',
  'emergency_stop',
  'get_coverage',
  'get_maintainer',
  'get_schedule',
  'invite_maintainer',
  'list_leave',
  'list_maintainers',
  'reactivate_maintainer',
  'resend_invite',
  'set_leave',
  'set_shifts',
  'sign_out_everywhere',
  'suspend_maintainer',
  'update_maintainer',
];

/** What a maintainer needs "Take control and operate" or the mode permission for. */
const WITH_CONTROL = [
  'create_work_order',
  'draft_work_order',
  'propose_change',
  'run_experiment',
  'set_mode',
];
/** What a maintainer needs "Edit timing plans" for. */
const WITH_TIMING = ['respond_to_limit_request', 'set_timing', 'undo_timing_change'];

const EXPECTED: Record<Account, string[]> = {
  trainee: [...EVERYONE].sort(),
  technician: [...EVERYONE, ...WITH_CONTROL].sort(),
  senior: [...EVERYONE, ...WITH_CONTROL, ...WITH_TIMING].sort(),
  admin: [...EVERYONE, ...ADMIN_ONLY, ...WITH_CONTROL, ...WITH_TIMING].sort(),
};

let junctionId = '';
let configAtStart: AgentConfig | null = null;
const ids = {} as Record<Account, number>;

async function ctxFor(account: Account): Promise<ToolContext> {
  const config = await AiModel.getPublicConfig();
  if (!config) throw new Error('the test database has no AI configuration');
  const admin = account === 'admin';
  return {
    userId: ids[account],
    role: admin ? 'ADMIN' : 'MAINTAINER',
    junctionIds: admin ? null : await controllableJunctionIds(ids[account], 'MAINTAINER'),
    permissions: PERMISSIONS[account],
    config,
    conversationId: null,
    experimentRuns: 0,
  };
}

const call = (name: string, ctx: ToolContext, args: unknown = {}) =>
  callTool(name, ctx, JSON.stringify(args));

beforeAll(async () => {
  await acquireDbLock();

  const junction = await pool.query<{ id: string }>(
    "SELECT id FROM junction_def WHERE code = 'T14'"
  );
  junctionId = junction.rows[0].id;
  const zone = await pool.query<{ subsystem_id: number }>(
    'SELECT subsystem_id FROM junction_subsystem WHERE junction_id = $1 LIMIT 1',
    [junctionId]
  );

  await pool.query('DELETE FROM users WHERE username = ANY($1::text[])', [
    ACCOUNTS.map((account) => `${PREFIX}-${account}`),
  ]);
  for (const account of ACCOUNTS) {
    const created = await pool.query<{ id: number }>(
      `INSERT INTO users (username, email, password_hash, role, must_change_password, full_name)
       VALUES ($1, $2, 'irrelevant', $3, FALSE, $4) RETURNING id`,
      [
        `${PREFIX}-${account}`,
        `${PREFIX}-${account}@example.com`,
        account === 'admin' ? 'ADMIN' : 'MAINTAINER',
        account === 'senior' ? 'Salma Senior' : null,
      ]
    );
    ids[account] = created.rows[0].id;
    if (account !== 'admin') {
      await pool.query(
        `INSERT INTO maintainer_subsystem (user_id, subsystem_id, role)
         VALUES ($1, $2, 'primary') ON CONFLICT DO NOTHING`,
        [ids[account], zone.rows[0].subsystem_id]
      );
      await pool.query(
        `INSERT INTO maintainer_permission (user_id, perm)
         SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
        [ids[account], PERMISSIONS[account]]
      );
    }
  }

  configAtStart = await AiModel.getPublicConfig();
  await AiModel.updateConfig({
    autonomy: 'suggest',
    actionPolicy: {
      timing: 'suggest',
      prefer: 'suggest',
      wo: 'suggest',
      mode: 'suggest',
      wave: 'suggest',
      rule: 'suggest',
    },
    capabilities: {
      orb: true,
      review: true,
      incidents: true,
      brief: true,
      test: true,
      wave: true,
      chatActions: true,
    },
  });
  await simServer.initialize();
});

afterAll(async () => {
  if (configAtStart) {
    await AiModel.updateConfig({
      autonomy: configAtStart.autonomy,
      actionPolicy: configAtStart.actionPolicy,
      capabilities: configAtStart.capabilities,
    });
  }
  await pool.query('DELETE FROM suggestion');
  await pool.query('DELETE FROM audit_log WHERE action = $1', ['gating.test']);
  await pool.query('DELETE FROM users WHERE username = ANY($1::text[])', [
    ACCOUNTS.map((account) => `${PREFIX}-${account}`),
  ]);
  simServer.stop();
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  await pool.query('DELETE FROM suggestion');
});

/* ------------------------------------------------------------- the table */

describe('the tools each account is offered', () => {
  it.each(ACCOUNTS)('matches the table for a %s', async (account) => {
    const ctx = await ctxFor(account);
    const names = (await toolSpecs(ctx)).map((spec) => spec.function.name).sort();
    expect(names).toEqual(EXPECTED[account]);
  });
});

/* ----------------------------------------------------------- what it says */

describe('what a maintainer is told about the AI', () => {
  it('is whether it is on, its autonomy and whether it covers their junctions', async () => {
    const ctx = await ctxFor('senior');
    const result = await call('get_ai_status', ctx);
    expect(result.ok).toBe(true);
    const output = result.output as Record<string, unknown>;

    expect(output).toMatchObject({ configured: true, autonomy: 'suggest', aiOn: true });
    // With no scope set the AI covers every junction they hold.
    expect(output.myJunctions).toBeGreaterThan(0);
    expect(output.myJunctionsInScope).toBe(output.myJunctions);
    // Nothing an administrator's AI control page shows.
    for (const key of [
      'spentTodayUsd',
      'dailyCapUsd',
      'model',
      'provider',
      'limits',
      'actionPolicy',
      'capabilities',
    ]) {
      expect(output).not.toHaveProperty(key);
    }
  });

  it('is the whole configuration for an administrator', async () => {
    const ctx = await ctxFor('admin');
    const output = (await call('get_ai_status', ctx)).output as Record<string, unknown>;
    expect(output).toHaveProperty('spentTodayUsd');
    expect(output).toHaveProperty('dailyCapUsd');
    expect(output).toHaveProperty('model');
    expect(output).toHaveProperty('provider');
    expect(output).toHaveProperty('actionPolicy');
  });
});

/* ---------------------------------------------------------- what it proposes */

describe('what a maintainer may put in the inbox', () => {
  const proposal = (kind: string, action: Record<string, string | number>) => ({
    code: 'T14',
    kind,
    title: `A ${kind} proposal`,
    why: ['Something is wrong'],
    action,
  });

  it('needs Edit timing plans for a timing change or a phase preference', async () => {
    const technician = await ctxFor('technician');
    for (const kind of ['timing', 'prefer']) {
      const refused = await call(
        'propose_change',
        technician,
        proposal(kind, { preferredPhase: 1 })
      );
      expect(refused.ok).toBe(false);
      expect(refused.error).toContain('Edit timing plans');
    }

    const senior = await ctxFor('senior');
    const allowed = await call('propose_change', senior, proposal('prefer', { preferredPhase: 1 }));
    expect(allowed.ok).toBe(true);
  });

  it('needs the mode permission, and manual for Manual', async () => {
    const trainee = await ctxFor('trainee');
    const refused = await call('propose_change', trainee, proposal('mode', { mode: 'fixed' }));
    expect(refused.ok).toBe(false);

    const technician = await ctxFor('technician');
    expect((await call('propose_change', technician, proposal('mode', { mode: 'fixed' }))).ok).toBe(
      true
    );
    const manual = await call('propose_change', technician, proposal('mode', { mode: 'manual' }));
    expect(manual.ok).toBe(false);
    expect(manual.error).toContain('manual');

    const senior = await ctxFor('senior');
    expect((await call('propose_change', senior, proposal('mode', { mode: 'manual' }))).ok).toBe(
      true
    );
  });

  it('keeps a rule change and a green wave for an administrator', async () => {
    // A trainee is not offered the tool at all; the others are told why.
    const trainee = await ctxFor('trainee');
    expect(
      (await call('propose_change', trainee, proposal('wave', { wave: 'corridor' }))).error
    ).toContain('not available to this account');

    for (const account of ['technician', 'senior'] as const) {
      const ctx = await ctxFor(account);
      const rule = await call('propose_change', ctx, {
        kind: 'rule',
        title: 'Debounce the detector fault',
        why: ['It flaps'],
        action: { rule: 'detector_fault', debounceS: 30 },
      });
      expect(rule.ok).toBe(false);
      expect(rule.error).toContain('administrator');

      const wave = await call('propose_change', ctx, proposal('wave', { wave: 'corridor' }));
      expect(wave.ok).toBe(false);
      expect(wave.error).toContain('administrator');
    }

    const admin = await ctxFor('admin');
    const allowed = await call('propose_change', admin, {
      kind: 'rule',
      title: 'Debounce the detector fault',
      why: ['It flaps'],
      action: { rule: 'detector_fault', debounceS: 30 },
    });
    expect(allowed.ok).toBe(true);
  });

  it('says who asked for it, so the administrator sees a maintainer’s request', async () => {
    const senior = await ctxFor('senior');
    const result = await call('propose_change', senior, proposal('prefer', { preferredPhase: 1 }));
    expect(result.ok).toBe(true);

    const rows = await InboxModel.listSuggestions([junctionId], 10, ['pending']);
    expect(rows).toHaveLength(1);
    expect(rows[0].why[rows[0].why.length - 1]).toBe('Proposed via the assistant by Salma Senior.');
  });

  it('does not offer the proposal tools to a trainee at all', async () => {
    const ctx = await ctxFor('trainee');
    for (const name of ['propose_change', 'draft_work_order', 'run_experiment']) {
      const result = await call(name, ctx, { code: 'T14' });
      expect(result.ok).toBe(false);
      expect(result.error).toContain('not available to this account');
    }
  });
});

/* ------------------------------------------------------------- the audit log */

describe('the audit log a maintainer reads', () => {
  it('holds only their junctions, and a line rather than the raw payload', async () => {
    await AuditModel.append({
      actorId: ids.senior,
      actorRole: 'MAINTAINER',
      junctionId,
      action: 'gating.test',
      after: { via: 'console', reason: 'Evening peak', phases: [{ idx: 0, green: 20 }] },
    });
    await AuditModel.append({
      actorId: ids.admin,
      actorRole: 'ADMIN',
      junctionId: null,
      action: 'gating.test',
      after: { secret: 'an account-level event' },
    });

    const from = new Date(Date.now() - 3_600_000).toISOString();
    const mine = (entries: Array<Record<string, unknown>>) =>
      entries.filter((entry) => entry.action === 'gating.test');

    const ctx = await ctxFor('senior');
    const result = await call('get_audit', ctx, { from });
    const entries = (result.output as { entries: Array<Record<string, unknown>> }).entries;

    // Nothing without a junction reaches a maintainer, whatever else the hour holds.
    expect(entries.every((entry) => entry.junction !== null)).toBe(true);
    expect(mine(entries)).toHaveLength(1);
    expect(mine(entries)[0].junction).toBe('T14');
    expect(mine(entries)[0]).not.toHaveProperty('after');
    expect(mine(entries)[0].summary).toContain('via console');
    expect(mine(entries)[0].summary).toContain('Evening peak');

    const admin = await ctxFor('admin');
    const all = (await call('get_audit', admin, { from })).output as {
      entries: Array<Record<string, unknown>>;
    };
    expect(mine(all.entries)).toHaveLength(2);
    expect(mine(all.entries).every((entry) => 'after' in entry)).toBe(true);
  });
});
