import { MaintainerModel, type MaintainerRow } from '../../models/maintainer.model';
import { derivedStatus, type MaintainerStatus } from './status';
import { dhakaParts, shiftCovering } from './time';

/**
 * The maintainer roster: who they are, what they cover, what they may do, and
 * the numbers the page shows about them.
 *
 * The derived status is computed once here and used by every view, so the
 * header, the cards and the coverage map cannot disagree.
 */

export interface MaintainerZoneSummary {
  zoneId: number;
  slug: string;
  name: string;
  color: string | null;
  role: 'primary' | 'backup';
  junctions: string[];
}

export interface MaintainerSummary {
  id: number;
  username: string;
  email: string | null;
  fullName: string;
  phone: string | null;
  title: string | null;
  status: MaintainerStatus;
  createdAt: string;
  zones: MaintainerZoneSummary[];
  junctionCount: number;
  permissions: string[];
  openItems: number;
  medianAckSeconds: number | null;
  acks7d: number;
  commands7d: number;
  lastActivity: { text: string; at: string } | null;
  /** The open invite, for the "not accepted yet" line. */
  invite: { expiresAt: string; sentAt: string } | null;
  /** The leave covering today, when there is one. */
  leave: { fromDay: string; toDay: string; note: string | null } | null;
}

export interface MaintainerDetail extends MaintainerSummary {
  lastLoginAt: string | null;
  tokenVersion: number;
  mustChangePassword: boolean;
  suspendedAt: string | null;
  acksPerDay: Array<{ day: string; acks: number }>;
  leaves: Array<{ id: string; fromDay: string; toDay: string; note: string | null }>;
  /** The shifts this person works this week. */
  shifts: Array<{ day: string; kind: 'M' | 'E' | 'N' }>;
  todayActivity: Array<{ action: string; text: string; at: string }>;
}

/** What an audit action reads like in the last-activity line. */
export function describeAction(action: string, junctionCode: string | null): string {
  const at = junctionCode ? ` at ${junctionCode}` : '';
  if (action === 'auth.login') return 'signed in';
  if (action === 'control.taken') return `took control${at}`;
  if (action === 'control.released') return `released control${at}`;
  if (action === 'command.setMode') return `switched mode${at}`;
  if (action === 'command.preempt') return `pre-empted${at}`;
  if (action === 'command.forcePhase' || action === 'command.advancePhase') {
    return `changed phase${at}`;
  }
  if (action === 'command.pedCall') return `called a pedestrian phase${at}`;
  if (action === 'command.reset') return `reset the junction${at}`;
  if (action.startsWith('admin.')) return 'an administrator changed their account';
  if (action.startsWith('ai.')) return 'the assistant acted on their behalf';
  return `${action.replace('.', ' ')}${at}`;
}

function name(row: MaintainerRow): string {
  return row.full_name?.trim() || row.username;
}

/** Every maintainer, with everything the Team tab shows. */
export async function listMaintainers(): Promise<MaintainerSummary[]> {
  const rows = await MaintainerModel.list();
  if (rows.length === 0) return [];

  const today = dhakaParts(new Date()).day;
  const covering = shiftCovering(new Date());

  const [zones, invites, leave, shifts, acks, commands, lastActivity, openAlerts, pending] =
    await Promise.all([
      Promise.all(rows.map((row) => MaintainerModel.zones(row.id))),
      MaintainerModel.openInvites(),
      MaintainerModel.leaveOnDay(today),
      MaintainerModel.shiftsOn(covering.day),
      MaintainerModel.ackStats(),
      MaintainerModel.commandCounts(),
      MaintainerModel.lastActivity(),
      MaintainerModel.openAlertsByJunction(),
      MaintainerModel.pendingSuggestionsByJunction(),
    ]);

  const codes = await junctionCodes();
  const permissions = await Promise.all(rows.map((row) => MaintainerModel.permissions(row.id)));

  return rows.map((row, index) => {
    const mine = zones[index];
    const junctionIds = mine.flatMap((zone) => zone.junctionIds ?? []);
    const openItems = junctionIds.reduce(
      (sum, id) => sum + (openAlerts.get(id) ?? 0) + (pending.get(id) ?? 0),
      0
    );
    const activity = lastActivity.get(row.id);
    const invite = invites.get(row.id);
    const onLeave = leave.get(row.id);

    return {
      id: row.id,
      username: row.username,
      email: row.email,
      fullName: name(row),
      phone: row.phone,
      title: row.title,
      status: derivedStatus({
        suspended: row.status === 'suspended',
        openInvite: Boolean(invite),
        onLeave: Boolean(onLeave),
        onShift: shifts.get(row.id) === covering.kind,
      }),
      createdAt: row.created_at.toISOString(),
      zones: mine.map((zone) => ({
        zoneId: zone.zoneId,
        slug: zone.slug,
        name: zone.name,
        color: zone.color,
        role: zone.role,
        junctions: zone.junctions,
      })),
      junctionCount: mine.reduce((sum, zone) => sum + zone.junctions.length, 0),
      permissions: permissions[index],
      openItems,
      medianAckSeconds: acks.get(row.id)?.medianSeconds ?? null,
      acks7d: acks.get(row.id)?.acks ?? 0,
      commands7d: commands.get(row.id) ?? 0,
      lastActivity: activity
        ? {
            text: describeAction(activity.action, codes.get(activity.junctionId ?? '') ?? null),
            at: activity.at.toISOString(),
          }
        : null,
      invite: invite
        ? { expiresAt: invite.expires_at.toISOString(), sentAt: invite.created_at.toISOString() }
        : null,
      leave: onLeave
        ? { fromDay: onLeave.from_day, toDay: onLeave.to_day, note: onLeave.note }
        : null,
    };
  });
}

/** One maintainer, with everything the drawer shows. */
export async function maintainerDetail(id: number): Promise<MaintainerDetail | null> {
  const row = await MaintainerModel.findById(id);
  if (!row) return null;

  const summary = (await listMaintainers()).find((entry) => entry.id === id);
  if (!summary) return null;

  const monday = weekMonday();
  const today = dhakaParts(new Date()).day;
  const from = new Date(`${today}T00:00:00+06:00`);
  const [acksPerDay, leaves, shifts, todayActivity, codes] = await Promise.all([
    MaintainerModel.acksPerDay(id),
    MaintainerModel.leaves(id),
    MaintainerModel.shiftsBetween(monday, addWeek(monday)),
    MaintainerModel.activityFor(id, from, new Date()),
    junctionCodes(),
  ]);

  return {
    ...summary,
    lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : null,
    tokenVersion: row.token_version,
    mustChangePassword: row.must_change_password,
    suspendedAt: row.suspended_at ? row.suspended_at.toISOString() : null,
    acksPerDay,
    leaves: leaves.map((entry) => ({
      id: entry.id,
      fromDay: entry.from_day,
      toDay: entry.to_day,
      note: entry.note,
    })),
    shifts: shifts
      .filter((shift) => shift.userId === id)
      .map((shift) => ({ day: shift.day, kind: shift.kind })),
    todayActivity: todayActivity.map((entry) => ({
      action: entry.action,
      text: describeAction(entry.action, codes.get(entry.junctionId ?? '') ?? null),
      at: entry.at.toISOString(),
    })),
  };
}

async function junctionCodes(): Promise<Map<string, string>> {
  const { default: pool } = await import('../../config/db');
  const result = await pool.query<{ id: string; code: string }>(
    'SELECT id, code FROM junction_def'
  );
  return new Map(result.rows.map((row) => [row.id, row.code]));
}

function weekMonday(): string {
  const day = dhakaParts(new Date()).day;
  const at = new Date(`${day}T00:00:00Z`);
  const weekday = (at.getUTCDay() + 6) % 7;
  return new Date(at.getTime() - weekday * 86_400_000).toISOString().slice(0, 10);
}

function addWeek(monday: string): string {
  return new Date(new Date(`${monday}T00:00:00Z`).getTime() + 6 * 86_400_000)
    .toISOString()
    .slice(0, 10);
}
