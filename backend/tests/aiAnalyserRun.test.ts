import pool from '../src/config/db';
import { InboxModel } from '../src/models/inbox.model';
import { AiModel } from '../src/models/ai.model';
import { runAnalysers } from '../src/lib/ai/analysers/runner';
import { simServer } from '../src/engine/simServer';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';
import type { ActionPolicy } from '../src/lib/ai/agentConfig';
import type { AgentConfig } from '../src/models/ai.model';

/** The suites that share the database take a lock, so a hook may wait for another suite. */
jest.setTimeout(900_000);

/**
 * The analyser sweep against a real database, because the things that matter —
 * deduplication, muting, and not drowning the inbox — only show up when it runs
 * twice.
 */

const JUNCTIONS = 28;
let junctionIds: string[] = [];
let configAtStart: AgentConfig | null = null;

/** Every action may be proposed, so the sweep is about what it finds. */
const ALL_SUGGEST: ActionPolicy = {
  timing: 'suggest',
  prefer: 'suggest',
  wo: 'suggest',
  mode: 'suggest',
  wave: 'suggest',
  rule: 'suggest',
};

beforeAll(async () => {
  await acquireDbLock();
  const rows = await pool.query<{ id: string }>('SELECT id FROM junction_def ORDER BY id');
  junctionIds = rows.rows.map((r) => r.id);
  if (junctionIds.length < JUNCTIONS) throw new Error('junction seed missing; run db:test:prepare');

  await simServer.initialize();
  configAtStart = await AiModel.getPublicConfig();
  await AiModel.updateConfig({ autonomy: 'suggest', actionPolicy: ALL_SUGGEST });
});

beforeEach(async () => {
  await pool.query('UPDATE alerts SET incident_id = NULL, muted = FALSE');
  await pool.query('DELETE FROM alerts');
  await pool.query('DELETE FROM suggestion');
  await pool.query('DELETE FROM incident');
  await pool.query('DELETE FROM ai_applied');
});

afterAll(async () => {
  releaseDbLock();
  simServer.stop();
  if (configAtStart) {
    await AiModel.updateConfig({
      autonomy: configAtStart.autonomy,
      actionPolicy: configAtStart.actionPolicy,
    });
  }
  await pool.end();
});

/** A rule that opens on every junction and clears itself within seconds. */
async function seedFlapping(rule: string, perJunction: number, openSeconds: number): Promise<void> {
  const now = Date.now();
  for (let i = 0; i < perJunction; i++) {
    for (const junctionId of junctionIds) {
      const opened = new Date(now - (i + 1) * 120_000);
      const resolved = new Date(opened.getTime() + openSeconds * 1000);
      await pool.query(
        `INSERT INTO alerts (junction_id, rule, severity, title, detail, state, opened_at, resolved_at)
         VALUES ($1,$2,'critical','flapping test','detail','resolved',$3,$4)`,
        [junctionId, rule, opened, resolved]
      );
    }
  }
}

describe('the analyser sweep', () => {
  it('turns a flapping rule into one incident, mutes its alerts and proposes a debounce', async () => {
    await seedFlapping('detector_fault', 6, 20);

    const result = await runAnalysers();
    expect(result.incidents).toBeGreaterThanOrEqual(1);
    expect(result.suggestions).toBeGreaterThanOrEqual(1);

    const incidents = await InboxModel.listIncidents(null, 20);
    const flapping = incidents.find((i) => i.kind === 'flapping');
    expect(flapping).toBeDefined();
    expect(flapping!.junction_ids).toHaveLength(JUNCTIONS);

    const muted = await pool.query<{ n: string }>(
      'SELECT COUNT(*)::text AS n FROM alerts WHERE muted'
    );
    expect(Number(muted.rows[0].n)).toBe(6 * JUNCTIONS);

    const suggestions = await InboxModel.listSuggestions(null, 20);
    const rule = suggestions.find((s) => s.kind === 'rule');
    expect(rule).toBeDefined();
    expect(rule!.action.rule).toBe('detector_fault');
    expect(Number(rule!.action.debounceS)).toBeGreaterThanOrEqual(20);
    expect(rule!.test).toBeNull();
    expect(rule!.test_reason).toContain('nothing to simulate');
  });

  it('does not add a second copy when it runs again', async () => {
    await seedFlapping('detector_fault', 6, 20);
    await runAnalysers();
    const first = await InboxModel.listIncidents(null, 50);
    const firstSuggestions = await InboxModel.listSuggestions(null, 50);

    await runAnalysers();
    const second = await InboxModel.listIncidents(null, 50);
    const secondSuggestions = await InboxModel.listSuggestions(null, 50);

    expect(second.filter((i) => i.kind === 'flapping')).toHaveLength(
      first.filter((i) => i.kind === 'flapping').length
    );
    expect(secondSuggestions).toHaveLength(firstSuggestions.length);
  });

  it('says nothing when no rule is flapping', async () => {
    const result = await runAnalysers();
    expect(result.incidents).toBe(0);
    expect(result.suggestions).toBe(0);
  });

  it('does not count muted alerts as separate junction incidents', async () => {
    await seedFlapping('detector_fault', 6, 20);
    await runAnalysers();

    const incidents = await InboxModel.listIncidents(null, 100);
    expect(incidents.filter((i) => i.kind === 'junction')).toEqual([]);
  });

  it('does not count alerts that already belong to an incident', async () => {
    // Linked to an incident but not muted: the hardware pattern is network
    // wide, so these say nothing about this junction.
    const incident = await InboxModel.upsertIncident({
      key: 'test:linked',
      kind: 'flapping',
      title: 'Hardware alerts flapping',
      severity: 'warning',
      rules: ['detector_fault'],
      junctionIds,
      analysis: 'noise, not a fault',
      confidence: 0.9,
    });

    const now = Date.now();
    for (let i = 0; i < 4; i++) {
      await pool.query(
        `INSERT INTO alerts (junction_id, rule, severity, title, detail, state, opened_at, resolved_at, muted, incident_id)
         VALUES ($1, 'detector_fault', 'critical', 'linked test', 'detail', 'resolved', $2, $2, FALSE, $3)`,
        [junctionIds[0], new Date(now - (i + 1) * 60_000), incident.id]
      );
    }

    await runAnalysers();
    const incidents = await InboxModel.listIncidents(null, 100);
    expect(incidents.filter((i) => i.kind === 'junction')).toEqual([]);
  });

  it('closes an incident and stops muting its alerts', async () => {
    await seedFlapping('detector_fault', 6, 20);
    await runAnalysers();

    const [incident] = await InboxModel.listIncidents(null, 20);
    await InboxModel.closeIncident(incident.id);

    const muted = await pool.query<{ n: string }>(
      'SELECT COUNT(*)::text AS n FROM alerts WHERE muted'
    );
    expect(Number(muted.rows[0].n)).toBe(0);
    expect((await InboxModel.getIncident(incident.id))?.status).toBe('closed');
  });
});
