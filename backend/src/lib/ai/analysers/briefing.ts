import { round } from './types';

/**
 * The briefing is a templated summary of the last eight hours. A model may
 * rephrase it when one is configured; it may not add a number, because every
 * figure here is read straight from the database.
 *
 * An administrator reads the network briefing, spend included. A maintainer
 * reads one for their own zones and their shift: what waited, what is still
 * open there, and one line about the network as a whole. It never says what
 * the AI spent.
 */

export interface BriefingInput {
  windowFrom: Date;
  windowTo: Date;
  avgWait: number;
  served: number;
  busiest: { code: string; name: string; p95Queue: number } | null;
  openIncidents: Array<{ title: string; severity: string }>;
  pendingSuggestions: number;
  alertsOpened: number;
  mutedAlerts: number;
  /** The network briefing; a maintainer's is for their own zones. */
  scope?: 'network' | 'zones';
  /** What the AI spent, for the network briefing only. */
  spendUsd?: number;
  /** A maintainer's shift today, when they have one. */
  shift?: 'M' | 'E' | 'N' | null;
  /** The whole network's average wait, as the one line a maintainer gets about it. */
  networkAvgWait?: number;
}

const SHIFT_NAME: Record<'M' | 'E' | 'N', string> = {
  M: 'morning',
  E: 'evening',
  N: 'night',
};

export function buildBriefing(input: BriefingInput): string {
  const lines: string[] = [];
  const hours = round((input.windowTo.getTime() - input.windowFrom.getTime()) / 3_600_000, 1);
  const zones = input.scope === 'zones';

  lines.push(
    `## Last ${hours} hours${zones ? ' · your zones' : ''}`,
    '',
    `Average wait ${zones ? 'in your zones' : 'across the network'} was **${round(input.avgWait)} s**, with **${input.served.toLocaleString('en-US')}** vehicles served.`
  );

  if (input.shift) {
    lines.push(`Your shift today is the ${SHIFT_NAME[input.shift]}.`);
  }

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

  if (zones) {
    if (input.networkAvgWait !== undefined) {
      lines.push(
        '',
        `Network at a glance: average wait across the network was ${round(input.networkAvgWait)} s.`
      );
    }
  } else {
    lines.push('', `The AI spent **$${(input.spendUsd ?? 0).toFixed(2)}** in this window.`);
  }

  return lines.join('\n');
}
