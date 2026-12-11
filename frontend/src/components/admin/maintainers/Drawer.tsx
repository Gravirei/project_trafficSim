'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ApiMaintainerDetail, ApiZoneCoverage } from '@/lib/api/types';
import {
  STATUS_LABEL,
  ago,
  avatarColour,
  clock,
  dateLabel,
  dayLabel,
  initials,
  lastLine,
  mmss,
  todayDhaka,
  weekday,
} from './shared';

/**
 * The drawer: everything about one maintainer, in four tabs, with a save bar
 * that appears when the profile, the zones or the permissions have changed.
 */

type Tab = 'profile' | 'access' | 'activity' | 'security';

const TABS: Array<[Tab, string]> = [
  ['profile', 'Profile'],
  ['access', 'Zones & access'],
  ['activity', 'Activity'],
  ['security', 'Security'],
];

const PERMISSIONS: Array<{
  key: string;
  name: string;
  description: string;
  lock?: 'always' | 'admin';
}> = [
  {
    key: 'ack',
    name: 'Acknowledge alerts',
    description: 'See and acknowledge alerts at their junctions.',
    lock: 'always',
  },
  {
    key: 'control',
    name: 'Take control of a junction',
    description: 'Lock the desk so nobody else can send commands.',
  },
  {
    key: 'mode',
    name: 'Switch control mode',
    description: 'Adaptive, fixed or AI. Logged in the audit log.',
  },
  {
    key: 'manual',
    name: 'Manual control',
    description: 'Hold phases by hand. Nothing changes until they advance.',
  },
  {
    key: 'preempt',
    name: 'Emergency pre-empt',
    description: 'Give green to an approach for an emergency vehicle.',
  },
  {
    key: 'timing',
    name: 'Edit fixed timing plans',
    description: 'Admins only for now.',
    lock: 'admin',
  },
  {
    key: 'approve',
    name: 'Approve AI suggestions',
    description: 'Admins only. Maintainers can see suggestions for their junctions.',
    lock: 'admin',
  },
];

const TEMPLATES: Array<{ key: string; label: string; permissions: string[] }> = [
  { key: 'trainee', label: 'Trainee', permissions: [] },
  { key: 'technician', label: 'Signal technician', permissions: ['control', 'mode', 'preempt'] },
  {
    key: 'senior',
    label: 'Senior technician',
    permissions: ['control', 'mode', 'manual', 'preempt'],
  },
];

interface Draft {
  fullName: string;
  phone: string;
  title: string;
  zones: Record<number, 'primary' | 'backup'>;
  permissions: string[];
}

function draftOf(person: ApiMaintainerDetail): Draft {
  return {
    fullName: person.fullName ?? '',
    phone: person.phone ?? '',
    title: person.title ?? '',
    zones: Object.fromEntries(person.zones.map((zone) => [zone.zoneId, zone.role])),
    permissions: [...person.permissions],
  };
}

function sameDraft(a: Draft, b: Draft): boolean {
  return (
    a.fullName.trim() === b.fullName.trim() &&
    a.phone.trim() === b.phone.trim() &&
    a.title.trim() === b.title.trim() &&
    a.permissions.join() === b.permissions.join() &&
    JSON.stringify(a.zones) === JSON.stringify(b.zones)
  );
}

export function Drawer({
  person,
  zones,
  totalJunctions,
  busy,
  onClose,
  onSave,
  onSuspend,
  onReactivate,
  onSignOut,
  onResetPassword,
  onResendInvite,
  onDelete,
  onAddLeave,
  onRemoveLeave,
  onSeeAllActivity,
  onToast,
}: {
  person: ApiMaintainerDetail;
  zones: ApiZoneCoverage[];
  totalJunctions: number;
  busy: boolean;
  onClose: () => void;
  onSave: (patch: {
    fullName: string | null;
    phone: string | null;
    title: string | null;
    zones: Array<{ zoneId: number; role: 'primary' | 'backup' }>;
    permissions: string[];
  }) => Promise<void>;
  onSuspend: () => Promise<void>;
  onReactivate: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onResetPassword: () => Promise<string | null>;
  onResendInvite: () => Promise<string | null>;
  onDelete: (confirm: string) => Promise<void>;
  onAddLeave: (input: { fromDay: string; toDay: string; note: string | null }) => Promise<void>;
  onRemoveLeave: (id: string) => Promise<void>;
  onSeeAllActivity: () => void;
  onToast: (message: string) => void;
}) {
  const [tab, setTab] = useState<Tab>('profile');
  const [draft, setDraft] = useState<Draft>(() => draftOf(person));
  const [secret, setSecret] = useState<{ label: string; value: string } | null>(null);
  const [confirming, setConfirming] = useState<'suspend' | 'delete' | null>(null);
  const [typed, setTyped] = useState('');
  const [leave, setLeave] = useState({ fromDay: '', toDay: '', note: '' });

  const firstTab = useRef<HTMLButtonElement>(null);
  const saved = useMemo(() => draftOf(person), [person]);
  const dirty = !sameDraft(draft, saved);
  const suspended = person.status === 'suspended';
  const invited = person.status === 'invited';

  // Focus moves into the drawer and back to whatever opened it.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    firstTab.current?.focus();
    return () => previous?.focus?.();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const today = todayDhaka();
  const weekDays = useMemo(() => {
    const at = new Date(`${today}T00:00:00Z`);
    const monday = new Date(at.getTime() - ((at.getUTCDay() + 6) % 7) * 86_400_000);
    return Array.from({ length: 7 }, (_, index) =>
      new Date(monday.getTime() + index * 86_400_000).toISOString().slice(0, 10)
    );
  }, [today]);

  const bars = useMemo(
    () =>
      weekDays.map((day) => ({
        day,
        acks: person.acksPerDay.find((entry) => entry.day === day)?.acks ?? 0,
      })),
    [weekDays, person.acksPerDay]
  );
  const tallest = Math.max(1, ...bars.map((bar) => bar.acks));
  const reachable = zones
    .filter((zone) => draft.zones[zone.zoneId])
    .reduce((sum, zone) => sum + zone.junctions.length, 0);

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      onToast('Copied');
    } catch {
      onToast('Copy failed — select the text and copy it');
    }
  };

  const showSecret = (label: string, value: string | null) => {
    if (value) setSecret({ label, value });
  };

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" aria-label="Maintainer details">
        <div className="dh">
          <span
            className={`av lg ${person.status === 'on' || person.status === 'off' ? '' : 'muted'}`}
            style={{ background: avatarColour(person.id) }}
            aria-hidden="true"
          >
            {initials(person.fullName)}
          </span>
          <div>
            <h2>{person.fullName}</h2>
            <div className="sub">
              @{person.username}
              {person.title ? ` · ${person.title}` : ''}
            </div>
            <div style={{ marginTop: 6 }}>
              <span className={`st ${person.status}`}>
                <i aria-hidden="true" />
                {STATUS_LABEL[person.status]}
              </span>
            </div>
          </div>
          <span className="sp" />
          <button type="button" className="xbtn" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </div>

        <nav className="subtabs dtabs" role="tablist">
          {TABS.map(([key, label], index) => (
            <button
              key={key}
              ref={index === 0 ? firstTab : undefined}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </nav>

        <div className="dbody">
          {tab === 'profile' && (
            <>
              <div className="sec">
                <div className="lbl">Contact</div>
                <div className="kv">
                  <span>Full name</span>
                  <input
                    value={draft.fullName}
                    onChange={(event) => setDraft({ ...draft, fullName: event.target.value })}
                    aria-label="Full name"
                  />
                  <span>Phone</span>
                  <input
                    value={draft.phone}
                    onChange={(event) => setDraft({ ...draft, phone: event.target.value })}
                    aria-label="Phone"
                  />
                  <span>Title</span>
                  <input
                    value={draft.title}
                    onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                    aria-label="Title"
                  />
                  <span>Email</span>
                  <span style={{ color: 'var(--ink)' }}>{person.email ?? '—'}</span>
                  <span>Member since</span>
                  <span style={{ color: 'var(--ink)' }}>{dateLabel(person.createdAt)}</span>
                </div>
              </div>

              <div className="sec">
                <div className="lbl">Leave</div>
                {person.leaves.length === 0 && <div className="hint">No leave booked.</div>}
                {person.leaves.map((entry) => (
                  <div className="kv" key={entry.id}>
                    <span>
                      {dayLabel(entry.fromDay)} – {dayLabel(entry.toDay)}
                    </span>
                    <span style={{ color: 'var(--ink)', display: 'flex', gap: 8 }}>
                      {entry.note ?? '—'}
                      <span className="sp" style={{ flex: 1 }} />
                      <button
                        type="button"
                        className="linkbtn"
                        onClick={() => void onRemoveLeave(entry.id)}
                      >
                        Remove
                      </button>
                    </span>
                  </div>
                ))}
                <div className="leaveform">
                  <input
                    type="date"
                    value={leave.fromDay}
                    onChange={(event) => setLeave({ ...leave, fromDay: event.target.value })}
                    aria-label="First day of leave"
                  />
                  <input
                    type="date"
                    value={leave.toDay}
                    onChange={(event) => setLeave({ ...leave, toDay: event.target.value })}
                    aria-label="Last day of leave"
                  />
                  <input
                    value={leave.note}
                    onChange={(event) => setLeave({ ...leave, note: event.target.value })}
                    placeholder="Note (optional)"
                    aria-label="Note"
                  />
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={busy || !leave.fromDay || !leave.toDay}
                    onClick={async () => {
                      await onAddLeave({
                        fromDay: leave.fromDay,
                        toDay: leave.toDay,
                        note: leave.note.trim() || null,
                      });
                      setLeave({ fromDay: '', toDay: '', note: '' });
                    }}
                  >
                    Add leave
                  </button>
                </div>
              </div>

              <div className="sec">
                <div className="lbl">Last 7 days</div>
                <div className="perfs">
                  <div className="perf">
                    <b>{person.acks7d}</b>
                    <span>alerts acknowledged</span>
                  </div>
                  <div className="perf">
                    <b>{mmss(person.medianAckSeconds)}</b>
                    <span>median time to acknowledge</span>
                  </div>
                  <div className="perf">
                    <b>{person.commands7d}</b>
                    <span>commands sent</span>
                  </div>
                </div>
                <div className="bars" aria-label="Alerts acknowledged per day">
                  {bars.map((bar) => (
                    <div key={bar.day}>
                      <i style={{ height: `${(bar.acks / tallest) * 44}px` }} />
                      {weekday(bar.day)}
                    </div>
                  ))}
                </div>
              </div>

              <div className="sec">
                <div className="lbl">Right now</div>
                <div className="kv">
                  <span>Open items</span>
                  <span style={{ color: 'var(--ink)' }}>{person.openItems} in their zones</span>
                  <span>Last activity</span>
                  <span style={{ color: 'var(--ink)' }}>{lastLine(person)}</span>
                  <span>This week</span>
                  <span style={{ color: 'var(--ink)' }}>
                    {weekDays
                      .map((day) => {
                        const kind = person.shifts.find((shift) => shift.day === day)?.kind;
                        return `${weekday(day)} ${kind ?? '–'}`;
                      })
                      .join(' · ')}
                  </span>
                </div>
              </div>
            </>
          )}

          {tab === 'access' && (
            <>
              <div className="sec">
                <div className="lbl">Zones</div>
                <div className="hint">
                  Primary looks after the zone on their shifts; backup steps in when the primary is
                  away.
                </div>
                <div className="zpick">
                  {zones.map((zone) => (
                    <div className="zrow" key={zone.zoneId}>
                      <i style={{ background: zone.color ?? 'var(--ink-3)' }} aria-hidden="true" />
                      <div>
                        <b style={{ fontSize: 13.5 }}>{zone.name}</b>{' '}
                        <span className="hint">· {zone.junctions.length} junctions</span>
                        <div className="zd">{zone.junctions.join(' ')}</div>
                      </div>
                      <div className="mini-seg" role="radiogroup" aria-label={zone.name}>
                        {(['none', 'primary', 'backup'] as const).map((role) => (
                          <button
                            key={role}
                            type="button"
                            aria-pressed={(draft.zones[zone.zoneId] ?? 'none') === role}
                            onClick={() => {
                              const next = { ...draft.zones };
                              if (role === 'none') delete next[zone.zoneId];
                              else next[zone.zoneId] = role;
                              setDraft({ ...draft, zones: next });
                            }}
                          >
                            {role === 'none' ? '—' : role}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="hint">
                  Can act on{' '}
                  <b style={{ color: 'var(--ink)' }}>
                    {reachable} of {totalJunctions}
                  </b>{' '}
                  junctions. They can&apos;t see the others.
                </div>
              </div>

              <div className="sec">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div className="lbl" style={{ flex: 1 }}>
                    What they can do
                  </div>
                  <select
                    value=""
                    aria-label="Apply a role template"
                    onChange={(event) => {
                      const template = TEMPLATES.find((entry) => entry.key === event.target.value);
                      if (template) setDraft({ ...draft, permissions: [...template.permissions] });
                    }}
                  >
                    <option value="">Apply a template…</option>
                    {TEMPLATES.map((template) => (
                      <option key={template.key} value={template.key}>
                        {template.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  {PERMISSIONS.map((permission) => (
                    <div className="tg" key={permission.key}>
                      <div>
                        <div className="n">
                          {permission.name}
                          {permission.lock === 'always' && <span className="lock">always on</span>}
                          {permission.lock === 'admin' && <span className="lock">admin only</span>}
                        </div>
                        <div className="d">{permission.description}</div>
                      </div>
                      <button
                        type="button"
                        className="sw"
                        role="switch"
                        aria-label={permission.name}
                        aria-checked={
                          permission.lock === 'always' || draft.permissions.includes(permission.key)
                        }
                        disabled={Boolean(permission.lock)}
                        onClick={() =>
                          setDraft({
                            ...draft,
                            permissions: draft.permissions.includes(permission.key)
                              ? draft.permissions.filter((key) => key !== permission.key)
                              : [...draft.permissions, permission.key],
                          })
                        }
                      />
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {tab === 'activity' && (
            <>
              <div className="sec">
                <div className="lbl">Today</div>
                {person.todayActivity.length === 0 ? (
                  <div className="hint">Nothing today.</div>
                ) : (
                  <div className="tl">
                    {person.todayActivity.map((entry, index) => (
                      <div key={`${entry.at}-${index}`}>
                        <span className="t">{clock(entry.at)}</span>
                        <span>{entry.text}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <button type="button" className="btn ghost" onClick={onSeeAllActivity}>
                  See all activity →
                </button>
              </div>
            </>
          )}

          {tab === 'security' && (
            <>
              <div className="sec">
                <div className="lbl">Sign-in</div>
                <div className="kv">
                  <span>Password</span>
                  <span style={{ color: 'var(--ink)' }}>
                    {invited && person.invite
                      ? `Not set — invite pending (expires ${dateLabel(person.invite.expiresAt)})`
                      : person.mustChangePassword
                        ? 'Set · must be changed at the next sign-in'
                        : 'Set'}
                  </span>
                  <span>Last sign-in</span>
                  <span style={{ color: 'var(--ink)' }}>
                    {person.lastLoginAt
                      ? `${clock(person.lastLoginAt)} · ${ago(person.lastLoginAt)}`
                      : 'never'}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {invited ? (
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={async () => showSecret('Invite link', await onResendInvite())}
                    >
                      Resend invite
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={async () =>
                        showSecret('Temporary password', await onResetPassword())
                      }
                    >
                      Reset password
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={busy}
                    onClick={() => void onSignOut()}
                  >
                    Sign out everywhere
                  </button>
                </div>
                {secret && (
                  <div className="once">
                    <div className="lbl">{secret.label} · shown once</div>
                    <div className="secret">
                      <span>{secret.value}</span>
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() => void copy(secret.value)}
                      >
                        Copy
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="danger-zone">
                <div className="lbl" style={{ color: 'var(--hot-ink)' }}>
                  Danger zone
                </div>
                <div className="row2">
                  <div>
                    {suspended ? 'Reactivate account' : 'Suspend account'}
                    <span>
                      {suspended
                        ? 'Restores sign-in and the zones they cover.'
                        : 'Blocks sign-in immediately and releases any junction they control. Reversible.'}
                    </span>
                  </div>
                  {confirming === 'suspend' ? (
                    <span style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="btn danger"
                        disabled={busy}
                        onClick={async () => {
                          setConfirming(null);
                          if (suspended) await onReactivate();
                          else await onSuspend();
                        }}
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() => setConfirming(null)}
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="btn danger-ghost"
                      onClick={() => setConfirming('suspend')}
                    >
                      {suspended ? 'Reactivate' : 'Suspend'}
                    </button>
                  )}
                </div>
                <div className="row2">
                  <div>
                    Delete account
                    <span>
                      Removes the account. Their actions stay in the audit log, shown as a deleted
                      user.
                    </span>
                  </div>
                  {confirming === 'delete' ? (
                    <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <input
                        value={typed}
                        onChange={(event) => setTyped(event.target.value)}
                        placeholder={`Type ${person.username}`}
                        aria-label={`Type ${person.username} to confirm`}
                      />
                      <button
                        type="button"
                        className="btn danger"
                        disabled={busy || typed !== person.username}
                        onClick={() => void onDelete(typed)}
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() => {
                          setConfirming(null);
                          setTyped('');
                        }}
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="btn danger"
                      onClick={() => setConfirming('delete')}
                    >
                      Delete…
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {dirty && (
          <div className="dfoot">
            <b>Unsaved changes</b>
            <span className="sp" />
            <button type="button" className="btn ghost" onClick={() => setDraft(saved)}>
              Discard
            </button>
            <button
              type="button"
              className="btn solid"
              disabled={busy}
              onClick={() =>
                void onSave({
                  fullName: draft.fullName.trim() || null,
                  phone: draft.phone.trim() || null,
                  title: draft.title.trim() || null,
                  zones: Object.entries(draft.zones).map(([zoneId, role]) => ({
                    zoneId: Number(zoneId),
                    role,
                  })),
                  permissions: draft.permissions,
                })
              }
            >
              Save
            </button>
          </div>
        )}
      </aside>
    </>
  );
}
