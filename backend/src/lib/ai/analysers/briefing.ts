import { round } from './types';

/**
 * The briefing is a templated summary of the last eight hours. A model may
 * rephrase it when one is configured; it may not add a number, because every
 * figure here is read straight from the database.
 */

export interface BriefingInput {
  windowFrom: Date;
  windowTo: Date;
  avgWait: number;
  served: number;
  busiest: { code: string; name: string; p95Queue: number } | null;
  openIncidents: Array<{ title: string; severity: string }>;
  pendingSuggestions: number;
  spendUsd: number;
  alertsOpened: number;
  mutedAlerts: number;
}

export function buildBriefing(input: BriefingInput): string {
  const lines: string[] = [];
  const hours = round((input.windowTo.getTime() - input.windowFrom.getTime()) / 3_600_000, 1);

  lines.push(
    `## Last ${hours} hours`,
    '',
    `Average wait across the network was **${round(input.avgWait)} s**, with **${input.served.toLocaleString('en-US')}** vehicles served.`
  );

  if (input.busiest) {
    lines.push(
      `The busiest junction was **${input.busiest.code} ${input.busiest.name}** with a P95 queue of ${input.busiest.p95Queue} vehicles.`
    );
  } else {
    lines.push('No junction had a queue worth reporting.');
  }

  lines.push('', '### Alerts', '');
  if (input.alertsOpened === 0) {
    lines.push('No alerts were opened.');
  } else {
    lines.push(
      `${input.alertsOpened.toLocaleString('en-US')} alerts were opened, of which ${input.mutedAlerts.toLocaleString('en-US')} were muted as part of an incident.`
    );
  }

  lines.push('', '### Needs a decision', '');
  if (input.openIncidents.length === 0 && input.pendingSuggestions === 0) {
    lines.push('Nothing is waiting for you.');
  } else {
    for (const incident of input.openIncidents) {
      lines.push(`- Incident: **${incident.title}** (${incident.severity})`);
    }
    if (input.pendingSuggestions > 0) {
      lines.push(
        `- ${input.pendingSuggestions} suggestion${input.pendingSuggestions === 1 ? '' : 's'} waiting for approval.`
      );
    }
  }

  lines.push('', `The AI spent **$${input.spendUsd.toFixed(2)}** in this window.`);

  return lines.join('\n');
}
