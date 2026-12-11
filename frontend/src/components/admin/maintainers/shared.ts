import type { ApiMaintainer, ApiMaintainerStatus } from '@/lib/api/types';

/**
 * What every tab of the Maintainers page shares: the status labels, the avatar
 * colours, and the small formatters the demo used.
 */

export const STATUS_LABEL: Record<ApiMaintainerStatus, string> = {
  on: 'On shift',
  off: 'Off shift',
  leave: 'On leave',
  invited: 'Invited',
  suspended: 'Suspended',
};

/** Whether this person can be counted on to cover a zone right now. */
export function available(person: { status: ApiMaintainerStatus }): boolean {
  return person.status === 'on' || person.status === 'off';
}

const AVATAR_COLOURS = ['#a6f0e6', '#dcd9fa', '#f5c6e4', '#f2d06b', '#b9d4ff', '#ffd3b0'];

export function avatarColour(id: number): string {
  return AVATAR_COLOURS[id % AVATAR_COLOURS.length];
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[parts.length - 1][0] ?? ''}`.toUpperCase();
}

/** 185 seconds reads as "3m 05s", the demo's format. */
export function mmss(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—';
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}m ${String(whole % 60).padStart(2, '0')}s`;
}

/** "4 min ago", "3 days ago", "just now". */
export function ago(iso: string | null): string {
  if (!iso) return '';
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  const days = Math.floor(seconds / 86_400);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

/** The line under a card: the leave, the invite, or what they last did. */
export function lastLine(person: ApiMaintainer): string {
  if (person.status === 'leave' && person.leave) {
    return `On leave until ${dayLabel(person.leave.toDay)}`;
  }
  if (person.status === 'invited' && person.invite) {
    return `Invite sent ${ago(person.invite.sentAt)} · not accepted yet`;
  }
  if (person.status === 'suspended') return 'Suspended · access revoked';
  if (!person.lastActivity) return 'No activity yet';
  return `${ago(person.lastActivity.at)} · ${person.lastActivity.text}`;
}

export function dayLabel(day: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  return at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** The activity filter chips, and the label each row carries. */
export const ACTIVITY_KINDS: Array<[string, string]> = [
  ['all', 'All'],
  ['control', 'Control'],
  ['mode', 'Mode changes'],
  ['preempt', 'Pre-empts'],
  ['ack', 'Alerts'],
  ['login', 'Sign-ins'],
  ['admin', 'Admin'],
];

const DHAKA = 'Asia/Dhaka';

/** The network runs on Bangladesh time, so every clock on the page uses it. */
export function todayDhaka(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: DHAKA });
}

export function dhakaDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: DHAKA });
}

export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', {
    timeZone: DHAKA,
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** "Today · Thursday 10 December", the heading above a day's entries. */
export function dayHeading(day: string, today: string): string {
  const label = new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
  if (day === today) return `Today · ${label}`;
  const yesterday = new Date(new Date(`${today}T00:00:00Z`).getTime() - 86_400_000)
    .toISOString()
    .slice(0, 10);
  return day === yesterday ? `Yesterday · ${label}` : label;
}

export function weekday(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'short',
    timeZone: 'UTC',
  });
}

export function dateLabel(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: DHAKA,
  });
}
