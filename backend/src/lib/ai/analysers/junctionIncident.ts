import { text } from '../../i18n/text';
import { KEYS } from '../../i18n/keys/inbox';
import { round, type AlertSample, type CommandSample, type Finding } from './types';

/**
 * Several alerts at one junction in a quarter of an hour is an incident, not a
 * series of separate events. Where the audit log shows something an operator
 * did just before, that is named as the likely cause rather than guessed at.
 */

export interface JunctionIncidentInput {
  now: Date;
  windowMinutes: number;
  alerts: AlertSample[];
  junctions: Array<{ junctionId: string; code: string; name: string }>;
  commands: CommandSample[];
}

export interface JunctionIncidentFinding extends Finding {
  junctionId: string;
  code: string;
  name: string;
  rules: string[];
  alertIds: string[];
  /** The command the audit log shows just before the alerts, when there is one. */
  cause: string | null;
}

const MIN_ALERTS = 3;
const WINDOW_MINUTES = 15;
/** How long before the first alert a command can still be the cause. */
const CAUSE_LOOKBACK_MINUTES = 10;

export function findJunctionIncidents(input: JunctionIncidentInput): JunctionIncidentFinding[] {
  const windowStart = input.now.getTime() - WINDOW_MINUTES * 60_000;
  const byJunction = new Map<string, AlertSample[]>();

  for (const alert of input.alerts) {
    if (alert.openedAt.getTime() < windowStart) continue;
    if (!byJunction.has(alert.junctionId)) byJunction.set(alert.junctionId, []);
    byJunction.get(alert.junctionId)!.push(alert);
  }

  const findings: JunctionIncidentFinding[] = [];

  for (const [junctionId, alerts] of byJunction) {
    if (alerts.length < MIN_ALERTS) continue;
    const junction = input.junctions.find((j) => j.junctionId === junctionId);
    if (!junction) continue;

    const rules = [...new Set(alerts.map((a) => a.rule))];
    const first = Math.min(...alerts.map((a) => a.openedAt.getTime()));
    const lookback = first - CAUSE_LOOKBACK_MINUTES * 60_000;
    const cause =
      input.commands.find(
        (c) => c.junctionId === junctionId && c.at.getTime() >= lookback && c.at.getTime() <= first
      ) ?? null;

    const ruleNames = rules.map((r) => r.replace(/_/g, ' ')).join(', ');
    const title = `${alerts.length} alerts at ${junction.code} in ${WINDOW_MINUTES} minutes`;
    const analysis =
      `${junction.code} ${junction.name} raised ${alerts.length} alerts in ${WINDOW_MINUTES} minutes ` +
      `(${ruleNames}). ` +
      (cause
        ? `The audit log shows "${cause.action}" on this junction just before the first one, which is the likely cause.`
        : 'The audit log shows nothing on this junction just before the first one, so the cause is not yet visible.');

    findings.push({
      key: `junction:${junctionId}`,
      junctionId,
      code: junction.code,
      name: junction.name,
      rules,
      alertIds: alerts.map((a) => a.id),
      cause: cause ? cause.action : null,
      severity: alerts.some((a) => a.severity === 'critical') ? 'critical' : 'warning',
      confidence: round(Math.min(0.95, 0.55 + alerts.length * 0.06 + (cause ? 0.15 : 0)), 2),
      title,
      titleI18n: text(KEYS.junction.title, title, {
        count: alerts.length,
        code: junction.code,
        minutes: WINDOW_MINUTES,
      }),
      analysis,
      analysisI18n: text(
        cause ? KEYS.junction.analysisCause : KEYS.junction.analysisNoCause,
        analysis,
        {
          code: junction.code,
          name: junction.name,
          count: alerts.length,
          minutes: WINDOW_MINUTES,
          rules: ruleNames,
          ...(cause ? { action: cause.action } : {}),
        }
      ),
    });
  }

  return findings.sort((a, b) => b.alertIds.length - a.alertIds.length);
}
