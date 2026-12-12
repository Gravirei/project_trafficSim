import pool from '../config/db';
import { MANUAL_IDLE_REVERT_MIN, MANUAL_IDLE_WARN_MIN } from '../config/manualIdle';
import { KEYS } from '../lib/i18n/keys/alerts';
import type { DeviceRow } from './deviceSimulator';

/**
 * The alert rule engine.
 *
 * Rules are evaluated over real telemetry on a fixed cadence. Each rule is a
 * pure predicate over a junction's state, so an alert can be explained and
 * reproduced: the same telemetry always raises the same alert.
 *
 * A rule may only have one live alert per junction. When its condition
 * persists, the existing alert is left alone; when it clears, the alert
 * resolves without operator action.
 *
 * Every rule writes two things: the English sentence, which the audit log, the
 * CSV and the model read, and the message key with its parameters, which the
 * console renders in the reader's language.
 */

export type Severity = 'info' | 'warning' | 'critical';

export interface RuleInput {
  junctionId: string;
  code: string;
  device: DeviceRow | null;
  queues: number[];
  /** Longest wait among vehicles in the system right now. */
  currentMaxWait: number;
  /** Longest wait ever recorded since the junction started. */
  waitMax: number;
  served: number;
  phase: number;
  interval: string;
  mode: string;
  /** Seconds since the controller last changed phase. */
  phaseAge: number;
  /** Seconds since the last AI fallback, or null if none. */
  aiFallbackAge: number | null;
  /** Seconds since the cabinet last reported. */
  heartbeatAge: number;
  /** Minutes the junction has sat in manual mode with no operator command, or null. */
  manualIdleMinutes: number | null;
}

export interface Rule {
  name: string;
  severity: Severity;
  title: (input: RuleInput) => string;
  detail: (input: RuleInput) => string;
  /** The message key the console renders the title with. */
  titleKey: string;
  /**
   * The message key the console renders the detail with. A rule whose detail
   * has more than one shape picks the key that matches the sentence `detail`
   * wrote, so a word such as a comms state is translated rather than passed in
   * as an English parameter.
   */
  detailKey: (input: RuleInput) => string;
  /** The parameters those two keys are rendered with. */
  params: (input: RuleInput) => Record<string, string | number>;
  fires: (input: RuleInput) => boolean;
}

const QUEUE_OVERFLOW = 18;
const LONG_WAIT_SECONDS = 120;
const COMMS_LOSS_SECONDS = 60;
const PHASE_STUCK_SECONDS = 180;

export const RULES: Rule[] = [
  {
    name: 'queue_overflow',
    severity: 'warning',
    title: (i) => `Queue overflow on ${i.code}`,
    detail: (i) =>
      `An approach is holding ${Math.max(...i.queues)} vehicles, above the ${QUEUE_OVERFLOW} threshold.`,
    titleKey: KEYS.queueOverflow.title,
    detailKey: () => KEYS.queueOverflow.detail,
    params: (i) => ({
      code: i.code,
      queue: Math.max(...i.queues),
      threshold: QUEUE_OVERFLOW,
    }),
    fires: (i) => i.queues.length > 0 && Math.max(...i.queues) > QUEUE_OVERFLOW,
  },
  {
    name: 'long_wait',
    severity: 'warning',
    title: (i) => `Long wait at ${i.code}`,
    detail: (i) =>
      `A vehicle has waited ${Math.round(i.currentMaxWait)}s, above ${LONG_WAIT_SECONDS}s.`,
    titleKey: KEYS.longWait.title,
    detailKey: () => KEYS.longWait.detail,
    params: (i) => ({
      code: i.code,
      seconds: Math.round(i.currentMaxWait),
      threshold: LONG_WAIT_SECONDS,
    }),
    // Deliberately the current wait, not the lifetime maximum: a maximum that
    // only ever rises would open this alert once and never resolve it.
    fires: (i) => i.currentMaxWait > LONG_WAIT_SECONDS,
  },
  {
    name: 'detector_fault',
    severity: 'critical',
    title: (i) => `Detector fault at ${i.code}`,
    detail: (i) =>
      `${i.device?.detector_faults ?? 0} of ${i.device?.detector_total ?? 0} detector loops report a fault. Actuated phasing is degraded.`,
    titleKey: KEYS.detectorFault.title,
    detailKey: () => KEYS.detectorFault.detail,
    params: (i) => ({
      code: i.code,
      faults: i.device?.detector_faults ?? 0,
      total: i.device?.detector_total ?? 0,
    }),
    fires: (i) => (i.device?.detector_faults ?? 0) > 0,
  },
  {
    name: 'comms_loss',
    severity: 'critical',
    title: (i) => `Comms loss at ${i.code}`,
    detail: (i) =>
      `The cabinet has not reported for ${Math.round(i.heartbeatAge)}s and is ${i.device?.comms_state ?? 'unknown'}.`,
    titleKey: KEYS.commsLoss.title,
    detailKey: (i) => {
      switch (i.device?.comms_state) {
        case 'online':
          return KEYS.commsLoss.detailOnline;
        case 'degraded':
          return KEYS.commsLoss.detailDegraded;
        case 'offline':
          return KEYS.commsLoss.detailOffline;
        default:
          return KEYS.commsLoss.detailUnknown;
      }
    },
    params: (i) => ({ code: i.code, seconds: Math.round(i.heartbeatAge) }),
    // Pure: the heartbeat age is supplied rather than read from the clock, so
    // the same input always produces the same verdict.
    fires: (i) => {
      if (!i.device) return false;
      if (i.device.comms_state === 'offline') return true;
      return i.heartbeatAge > COMMS_LOSS_SECONDS;
    },
  },
  {
    name: 'battery_power',
    severity: 'warning',
    title: (i) => `${i.code} running on battery`,
    detail: () => 'Mains power is not detected; the cabinet is on battery backup.',
    titleKey: KEYS.batteryPower.title,
    detailKey: () => KEYS.batteryPower.detail,
    params: (i) => ({ code: i.code }),
    fires: (i) => i.device?.power_state === 'battery',
  },
  {
    name: 'phase_drift',
    severity: 'warning',
    title: (i) => `Phase stuck at ${i.code}`,
    detail: (i) => `The controller has held the same phase for ${Math.round(i.phaseAge)}s.`,
    titleKey: KEYS.phaseDrift.title,
    detailKey: () => KEYS.phaseDrift.detail,
    params: (i) => ({ code: i.code, seconds: Math.round(i.phaseAge) }),
    fires: (i) => i.phaseAge > PHASE_STUCK_SECONDS && i.mode !== 'manual',
  },
  {
    name: 'manual_idle',
    severity: 'warning',
    title: (i) => `${i.code} left in manual`,
    detail: (i) =>
      `Manual mode has had no operator command for ${Math.round(i.manualIdleMinutes ?? 0)} min. It reverts to adaptive control after ${MANUAL_IDLE_REVERT_MIN} min.`,
    titleKey: KEYS.manualIdle.title,
    detailKey: () => KEYS.manualIdle.detail,
    params: (i) => ({
      code: i.code,
      minutes: Math.round(i.manualIdleMinutes ?? 0),
      revert: MANUAL_IDLE_REVERT_MIN,
    }),
    fires: (i) => i.manualIdleMinutes !== null && i.manualIdleMinutes >= MANUAL_IDLE_WARN_MIN,
  },
  {
    name: 'ai_fallback',
    severity: 'info',
    title: (i) => `AI fallback at ${i.code}`,
    detail: (i) =>
      i.aiFallbackAge === null
        ? 'The AI layer is not active for this junction.'
        : 'The AI review did not apply and the controller kept its previous parameters.',
    titleKey: KEYS.aiFallback.title,
    detailKey: (i) =>
      i.aiFallbackAge === null ? KEYS.aiFallback.detailInactive : KEYS.aiFallback.detailKept,
    params: (i) => ({ code: i.code }),
    fires: (i) => i.aiFallbackAge !== null && i.aiFallbackAge < 300,
  },
];

export interface AlertRow {
  id: string;
  junction_id: string;
  rule: string;
  severity: Severity;
  title: string;
  detail: string | null;
  /** The message key the console renders the title with; null before V029. */
  title_key: string | null;
  /** The message key the console renders the detail with; null before V029. */
  detail_key: string | null;
  /** The parameters those keys are rendered with; empty for a backfilled row. */
  params: Record<string, string | number> | null;
  state: 'open' | 'acknowledged' | 'resolved';
  opened_at: string;
  acknowledged_by: number | null;
  acknowledged_at: string | null;
  ack_note: string | null;
  resolved_at: string | null;
  incident_id: string | null;
  muted: boolean;
}

export interface RuleConfig {
  rule: string;
  debounce_s: number;
  enabled: boolean;
}

export class AlertEngine {
  /**
   * When each rule's condition started holding, per junction. A rule with a
   * debounce only opens once its condition has held for that long, so a
   * hardware rule that clears itself in seconds stops opening alerts at all.
   */
  private readonly heldSince = new Map<string, number>();

  async ruleConfig(): Promise<Map<string, RuleConfig>> {
    const result = await pool.query<RuleConfig>(
      'SELECT rule, debounce_s, enabled FROM alert_rule_config'
    );
    return new Map(result.rows.map((row) => [row.rule, row]));
  }

  async setDebounce(rule: string, debounceS: number): Promise<void> {
    await pool.query(
      `INSERT INTO alert_rule_config (rule, debounce_s) VALUES ($1, $2)
       ON CONFLICT (rule) DO UPDATE SET debounce_s = EXCLUDED.debounce_s, updated_at = NOW()`,
      [rule, debounceS]
    );
  }

  /**
   * Evaluates every rule for one junction and reconciles its alerts.
   * Returns the rules that fired, for logging and tests.
   */
  async evaluate(input: RuleInput): Promise<string[]> {
    const fired: string[] = [];
    const config = await this.ruleConfig();
    const now = Date.now();

    for (const rule of RULES) {
      const cfg = config.get(rule.name);
      const key = `${input.junctionId}:${rule.name}`;

      if (cfg && !cfg.enabled) {
        this.heldSince.delete(key);
        await pool.query(
          `UPDATE alerts SET state = 'resolved', resolved_at = NOW()
            WHERE junction_id = $1 AND rule = $2 AND state <> 'resolved'`,
          [input.junctionId, rule.name]
        );
        continue;
      }

      if (!rule.fires(input)) {
        this.heldSince.delete(key);
        // The condition cleared: resolve without operator action.
        await pool.query(
          `UPDATE alerts SET state = 'resolved', resolved_at = NOW()
            WHERE junction_id = $1 AND rule = $2 AND state <> 'resolved'`,
          [input.junctionId, rule.name]
        );
        continue;
      }

      if (!this.heldSince.has(key)) this.heldSince.set(key, now);
      const heldS = (now - this.heldSince.get(key)!) / 1000;
      if (heldS < (cfg?.debounce_s ?? 0)) continue;

      fired.push(rule.name);
      await pool.query(
        `INSERT INTO alerts (junction_id, rule, severity, title, detail, title_key, detail_key, params)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         ON CONFLICT (junction_id, rule) WHERE state <> 'resolved'
         DO UPDATE SET title = EXCLUDED.title, detail = EXCLUDED.detail,
                       title_key = EXCLUDED.title_key, detail_key = EXCLUDED.detail_key,
                       params = EXCLUDED.params`,
        [
          input.junctionId,
          rule.name,
          rule.severity,
          rule.title(input),
          rule.detail(input),
          rule.titleKey,
          rule.detailKey(input),
          JSON.stringify(rule.params(input)),
        ]
      );
    }

    return fired;
  }

  /** Resolves one rule's alert for one junction without waiting for the next sweep. */
  async resolve(junctionId: string, rule: string): Promise<void> {
    await pool.query(
      `UPDATE alerts SET state = 'resolved', resolved_at = NOW()
        WHERE junction_id = $1 AND rule = $2 AND state <> 'resolved'`,
      [junctionId, rule]
    );
  }

  async list(options: { junctionIds: string[] | null; state?: string }): Promise<AlertRow[]> {
    const params: unknown[] = [];
    const where: string[] = [];

    if (options.junctionIds !== null) {
      params.push(options.junctionIds);
      where.push(`junction_id = ANY($${params.length}::text[])`);
    }
    if (options.state) {
      params.push(options.state);
      where.push(`state = $${params.length}`);
    }

    const result = await pool.query<AlertRow>(
      `SELECT id, junction_id, rule, severity, title, detail, title_key, detail_key, params,
              state, opened_at,
              acknowledged_by, acknowledged_at, ack_note, resolved_at,
              incident_id, muted
         FROM alerts
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY opened_at DESC
        LIMIT 200`,
      params
    );
    return result.rows;
  }

  async findById(alertId: string): Promise<AlertRow | null> {
    const result = await pool.query<AlertRow>(
      `SELECT id, junction_id, rule, severity, title, detail, title_key, detail_key, params,
              state, opened_at,
              acknowledged_by, acknowledged_at, ack_note, resolved_at,
              incident_id, muted
         FROM alerts WHERE id = $1`,
      [alertId]
    );
    return result.rows[0] ?? null;
  }

  /** Resolved alerts are kept for a week, then dropped. */
  async purgeResolvedOlderThan(days: number): Promise<number> {
    const result = await pool.query(
      `DELETE FROM alerts
        WHERE state = 'resolved' AND resolved_at < NOW() - ($1 || ' days')::interval`,
      [days]
    );
    return result.rowCount ?? 0;
  }

  async acknowledge(
    alertId: string,
    userId: number,
    note: string | null
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const existing = await pool.query<{ severity: Severity; state: string }>(
      'SELECT severity, state FROM alerts WHERE id = $1',
      [alertId]
    );
    const alert = existing.rows[0];
    if (!alert) return { ok: false, reason: 'Alert not found' };
    if (alert.state === 'resolved') return { ok: false, reason: 'Alert is already resolved' };

    // Strip invisible characters as well as whitespace, so a zero-width space
    // cannot stand in for a note.
    const cleaned = (note ?? '').replace(/[\u200B-\u200D\uFEFF\s]/g, '');
    if (alert.severity === 'critical' && cleaned.length === 0) {
      return { ok: false, reason: 'A critical alert needs a note to acknowledge' };
    }

    await pool.query(
      `UPDATE alerts
          SET state = 'acknowledged', acknowledged_by = $2, acknowledged_at = NOW(), ack_note = $3
        WHERE id = $1`,
      [alertId, userId, (note ?? '').trim() || null]
    );
    return { ok: true };
  }
}

export const alertEngine = new AlertEngine();
