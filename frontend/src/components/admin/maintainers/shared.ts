'use client';

import { useFormatter, useTranslations } from 'next-intl';
import type { ApiMaintainer, ApiMaintainerStatus } from '@/lib/api/types';

/**
 * What every tab of the Maintainers page shares: the status labels, the avatar
 * colours, and the small formatters the demo used. The labels and the
 * formatters depend on the active locale, so they live in a hook; the constants
 * hold message keys, never words.
 */

export const STATUS_KEY: Record<ApiMaintainerStatus, string> = {
  on: 'status.on',
  off: 'status.off',
  leave: 'status.leave',
  invited: 'status.invited',
  suspended: 'status.suspended',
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

/** The activity filter chips, and the label each row carries. */
export const ACTIVITY_KINDS: Array<[string, string]> = [
  ['all', 'activity.kind.all'],
  ['control', 'activity.kind.control'],
  ['mode', 'activity.kind.mode'],
  ['preempt', 'activity.kind.preempt'],
  ['ack', 'activity.kind.ack'],
  ['login', 'activity.kind.login'],
  ['admin', 'activity.kind.admin'],
];

const DHAKA = 'Asia/Dhaka';
const DAY_MS = 86_400_000;

/** The network runs on Bangladesh time, so every clock on the page uses it. */
export function todayDhaka(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: DHAKA });
}

export function dhakaDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: DHAKA });
}

/** A `YYYY-MM-DD` day read as midnight UTC, so a day never shifts zone. */
function utcDay(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

/**
 * Every formatter the page needs, in the active locale. The names are the ones
 * the tabs already call; `num` and `hour` were added for the figures that used
 * to be printed raw.
 */
export function useMaintainerFormat() {
  const t = useTranslations('maintainers');
  const format = useFormatter();

  const num = (value: number): string => format.number(value);

  const statusLabel = (status: ApiMaintainerStatus): string => t(STATUS_KEY[status]);

  /** An activity row's kind, falling back to the raw value the API sent. */
  const kindLabel = (kind: string): string => {
    const entry = ACTIVITY_KINDS.find(([key]) => key === kind);
    return entry ? t(entry[1]) : kind;
  };

  /** 185 seconds reads as "3m 05s", the demo's format. */
  const mmss = (seconds: number | null): string => {
    if (seconds === null || !Number.isFinite(seconds)) return '—';
    const whole = Math.max(0, Math.round(seconds));
    return t('duration.mmss', {
      minutes: format.number(Math.floor(whole / 60)),
      seconds: format.number(whole % 60, { minimumIntegerDigits: 2 }),
    });
  };

  /** "4 minutes ago", "3 days ago", "just now". */
  const ago = (iso: string | null): string => {
    if (!iso) return '';
    const at = new Date(iso);
    if ((Date.now() - at.getTime()) / 1000 < 60) return t('time.justNow');
    return format.relativeTime(at, { now: Date.now() });
  };

  /** The line under a card: the leave, the invite, or what they last did. */
  const lastLine = (person: ApiMaintainer): string => {
    if (person.status === 'leave' && person.leave) {
      return t('lastLine.leave', { date: dayLabel(person.leave.toDay) });
    }
    if (person.status === 'invited' && person.invite) {
      return t('lastLine.invited', { when: ago(person.invite.sentAt) });
    }
    if (person.status === 'suspended') return t('lastLine.suspended');
    if (!person.lastActivity) return t('lastLine.none');
    return `${ago(person.lastActivity.at)} · ${person.lastActivity.text}`;
  };

  const dayLabel = (day: string): string =>
    format.dateTime(utcDay(day), { timeZone: 'UTC', day: 'numeric', month: 'short' });

  const clock = (iso: string): string =>
    format.dateTime(new Date(iso), {
      timeZone: DHAKA,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });

  /** The heading above a day's entries: "Today · Thursday 10 December". */
  const dayHeading = (day: string, today: string): string => {
    const date = format.dateTime(utcDay(day), {
      timeZone: 'UTC',
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    });
    if (day === today) return t('time.headingToday', { date });
    const yesterday = new Date(utcDay(today).getTime() - DAY_MS).toISOString().slice(0, 10);
    return day === yesterday ? t('time.headingYesterday', { date }) : date;
  };

  const weekday = (day: string): string =>
    format.dateTime(utcDay(day), { timeZone: 'UTC', weekday: 'short' });

  const dateLabel = (iso: string): string =>
    format.dateTime(new Date(iso), {
      timeZone: DHAKA,
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });

  /** An hour of the day on its own, for the shift legend. */
  const hour = (value: number): string =>
    format.dateTime(new Date(Date.UTC(2024, 0, 1, value)), {
      timeZone: 'UTC',
      hour: '2-digit',
      hour12: false,
    });

  return {
    num,
    statusLabel,
    kindLabel,
    mmss,
    ago,
    lastLine,
    dayLabel,
    clock,
    dayHeading,
    weekday,
    dateLabel,
    hour,
  };
}
