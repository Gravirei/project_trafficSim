'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { ApiMaintainerDetail, ApiZoneCoverage } from '@/lib/api/types';
import { avatarColour, initials, todayDhaka, useMaintainerFormat } from './shared';

/**
 * The drawer: everything about one maintainer, in four tabs, with a save bar
 * that appears when the profile, the zones or the permissions have changed.
 */

type Tab = 'profile' | 'access' | 'activity' | 'security';

const TABS: Array<[Tab, string]> = [
  ['profile', 'drawer.tab.profile'],
  ['access', 'drawer.tab.access'],
  ['activity', 'drawer.tab.activity'],
  ['security', 'drawer.tab.security'],
];

const PERMISSIONS: Array<{
  key: string;
  nameKey: string;
  descriptionKey: string;
  lock?: 'always' | 'admin';
}> = [
  {
    key: 'ack',
    nameKey: 'permissions.ack.name',
    descriptionKey: 'permissions.ack.description',
    lock: 'always',
  },
  {
    key: 'control',
    nameKey: 'permissions.control.name',
    descriptionKey: 'permissions.control.description',
  },
  {
    key: 'mode',
    nameKey: 'permissions.mode.name',
    descriptionKey: 'permissions.mode.description',
  },
  {
    key: 'manual',
    nameKey: 'permissions.manual.name',
    descriptionKey: 'permissions.manual.description',
  },
  {
    key: 'preempt',
    nameKey: 'permissions.preempt.name',
    descriptionKey: 'permissions.preempt.description',
  },
  {
    key: 'timing',
    nameKey: 'permissions.timing.name',
    descriptionKey: 'permissions.timing.description',
    lock: 'admin',
  },
  {
    key: 'approve',
    nameKey: 'permissions.approve.name',
    descriptionKey: 'permissions.approve.description',
    lock: 'admin',
  },
];

const TEMPLATES: Array<{ key: string; labelKey: string; permissions: string[] }> = [
  { key: 'trainee', labelKey: 'templates.trainee', permissions: [] },
  {
    key: 'technician',
    labelKey: 'templates.technician',
    permissions: ['control', 'mode', 'preempt'],
  },
  {
    key: 'senior',
    labelKey: 'templates.senior',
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
  const t = useTranslations('maintainers');
  const { ago, clock, dateLabel, dayLabel, lastLine, mmss, num, statusLabel, weekday } =
    useMaintainerFormat();

  const [tab, setTab] = useState<Tab>('profile');
  const [draft, setDraft] = useState<Draft>(() => draftOf(person));
  const [secret, setSecret] = useState<{ kind: 'invite' | 'password'; value: string } | null>(null);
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
      onToast(t('toast.copied'));
    } catch {
      onToast(t('toast.copyFailed'));
    }
  };

  const showSecret = (kind: 'invite' | 'password', value: string | null) => {
    if (value) setSecret({ kind, value });
  };

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" aria-label={t('drawer.label')}>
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
                {statusLabel(person.status)}
              </span>
            </div>
          </div>
          <span className="sp" />
          <button type="button" className="xbtn" aria-label={t('common.close')} onClick={onClose}>
            ✕
          </button>
        </div>

        <nav className="subtabs dtabs" role="tablist">
          {TABS.map(([key, labelKey], index) => (
            <button
              key={key}
              ref={index === 0 ? firstTab : undefined}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
            >
              {t(labelKey)}
            </button>
          ))}
        </nav>

        <div className="dbody">
          {tab === 'profile' && (
            <>
              <div className="sec">
                <div className="lbl">{t('drawer.contact')}</div>
                <div className="kv">
                  <span>{t('drawer.field.fullName')}</span>
                  <input
                    value={draft.fullName}
                    onChange={(event) => setDraft({ ...draft, fullName: event.target.value })}
                    aria-label={t('drawer.field.fullName')}
                  />
                  <span>{t('drawer.field.phone')}</span>
                  <input
                    value={draft.phone}
                    onChange={(event) => setDraft({ ...draft, phone: event.target.value })}
                    aria-label={t('drawer.field.phone')}
                  />
                  <span>{t('drawer.field.title')}</span>
                  <input
                    value={draft.title}
                    onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                    aria-label={t('drawer.field.title')}
                  />
                  <span>{t('drawer.field.email')}</span>
                  <span style={{ color: 'var(--ink)' }}>{person.email ?? '—'}</span>
                  <span>{t('drawer.field.memberSince')}</span>
                  <span style={{ color: 'var(--ink)' }}>{dateLabel(person.createdAt)}</span>
                </div>
              </div>

              <div className="sec">
                <div className="lbl">{t('drawer.leave')}</div>
                {person.leaves.length === 0 && <div className="hint">{t('drawer.noLeave')}</div>}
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
                        {t('common.remove')}
                      </button>
                    </span>
                  </div>
                ))}
                <div className="leaveform">
                  <input
                    type="date"
                    value={leave.fromDay}
                    onChange={(event) => setLeave({ ...leave, fromDay: event.target.value })}
                    aria-label={t('drawer.leaveFrom')}
                  />
                  <input
                    type="date"
                    value={leave.toDay}
                    onChange={(event) => setLeave({ ...leave, toDay: event.target.value })}
                    aria-label={t('drawer.leaveTo')}
                  />
                  <input
                    value={leave.note}
                    onChange={(event) => setLeave({ ...leave, note: event.target.value })}
                    placeholder={t('drawer.notePlaceholder')}
                    aria-label={t('drawer.note')}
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
                    {t('drawer.addLeave')}
                  </button>
                </div>
              </div>

              <div className="sec">
                <div className="lbl">{t('drawer.last7Days')}</div>
                <div className="perfs">
                  <div className="perf">
                    <b>{num(person.acks7d)}</b>
                    <span>{t('drawer.perfAcks')}</span>
                  </div>
                  <div className="perf">
                    <b>{mmss(person.medianAckSeconds)}</b>
                    <span>{t('drawer.perfMedian')}</span>
                  </div>
                  <div className="perf">
                    <b>{num(person.commands7d)}</b>
                    <span>{t('drawer.perfCommands')}</span>
                  </div>
                </div>
                <div className="bars" aria-label={t('drawer.barsLabel')}>
                  {bars.map((bar) => (
                    <div key={bar.day}>
                      <i style={{ height: `${(bar.acks / tallest) * 44}px` }} />
                      {weekday(bar.day)}
                    </div>
                  ))}
                </div>
              </div>

              <div className="sec">
                <div className="lbl">{t('drawer.rightNow')}</div>
                <div className="kv">
                  <span>{t('drawer.openItems')}</span>
                  <span style={{ color: 'var(--ink)' }}>
                    {t('drawer.inTheirZones', { count: person.openItems })}
                  </span>
                  <span>{t('drawer.lastActivity')}</span>
                  <span style={{ color: 'var(--ink)' }}>{lastLine(person)}</span>
                  <span>{t('drawer.thisWeek')}</span>
                  <span style={{ color: 'var(--ink)' }}>
                    {weekDays.map((day, index) => {
                      const kind = person.shifts.find((shift) => shift.day === day)?.kind;
                      return (
                        <Fragment key={day}>
                          {index > 0 && ' · '}
                          {weekday(day)} {kind ? t(`schedule.kind.${kind}`) : '–'}
                        </Fragment>
                      );
                    })}
                  </span>
                </div>
              </div>
            </>
          )}

          {tab === 'access' && (
            <>
              <div className="sec">
                <div className="lbl">{t('drawer.zones')}</div>
                <div className="hint">{t('drawer.zonesHint')}</div>
                <div className="zpick">
                  {zones.map((zone) => (
                    <div className="zrow" key={zone.zoneId}>
                      <i style={{ background: zone.color ?? 'var(--ink-3)' }} aria-hidden="true" />
                      <div>
                        <b style={{ fontSize: 13.5 }}>{zone.name}</b>{' '}
                        <span className="hint">
                          · {t('coverage.junctionCount', { count: zone.junctions.length })}
                        </span>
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
                            {role === 'none' ? '—' : t(`roles.${role}`)}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="hint">
                  {t.rich('drawer.reach', {
                    reachable: num(reachable),
                    total: num(totalJunctions),
                    b: (chunks) => <b style={{ color: 'var(--ink)' }}>{chunks}</b>,
                  })}
                </div>
              </div>

              <div className="sec">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div className="lbl" style={{ flex: 1 }}>
                    {t('drawer.permissions')}
                  </div>
                  <select
                    value=""
                    aria-label={t('drawer.applyTemplateLabel')}
                    onChange={(event) => {
                      const template = TEMPLATES.find((entry) => entry.key === event.target.value);
                      if (template) setDraft({ ...draft, permissions: [...template.permissions] });
                    }}
                  >
                    <option value="">{t('drawer.applyTemplate')}</option>
                    {TEMPLATES.map((template) => (
                      <option key={template.key} value={template.key}>
                        {t(template.labelKey)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  {PERMISSIONS.map((permission) => (
                    <div className="tg" key={permission.key}>
                      <div>
                        <div className="n">
                          {t(permission.nameKey)}
                          {permission.lock === 'always' && (
                            <span className="lock">{t('permissions.lock.always')}</span>
                          )}
                          {permission.lock === 'admin' && (
                            <span className="lock">{t('permissions.lock.admin')}</span>
                          )}
                        </div>
                        <div className="d">{t(permission.descriptionKey)}</div>
                      </div>
                      <button
                        type="button"
                        className="sw"
                        role="switch"
                        aria-label={t(permission.nameKey)}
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
                <div className="lbl">{t('drawer.today')}</div>
                {person.todayActivity.length === 0 ? (
                  <div className="hint">{t('drawer.nothingToday')}</div>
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
                  {t('drawer.seeAllActivity')}
                </button>
              </div>
            </>
          )}

          {tab === 'security' && (
            <>
              <div className="sec">
                <div className="lbl">{t('drawer.signIn')}</div>
                <div className="kv">
                  <span>{t('drawer.password')}</span>
                  <span style={{ color: 'var(--ink)' }}>
                    {invited && person.invite
                      ? t('drawer.passwordPending', { date: dateLabel(person.invite.expiresAt) })
                      : person.mustChangePassword
                        ? t('drawer.passwordMustChange')
                        : t('drawer.passwordSet')}
                  </span>
                  <span>{t('drawer.lastSignIn')}</span>
                  <span style={{ color: 'var(--ink)' }}>
                    {person.lastLoginAt ? (
                      <>
                        {clock(person.lastLoginAt)}
                        {' · '}
                        {ago(person.lastLoginAt)}
                      </>
                    ) : (
                      t('drawer.never')
                    )}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {invited ? (
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={async () => showSecret('invite', await onResendInvite())}
                    >
                      {t('drawer.resendInvite')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={async () => showSecret('password', await onResetPassword())}
                    >
                      {t('drawer.resetPassword')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={busy}
                    onClick={() => void onSignOut()}
                  >
                    {t('drawer.signOutEverywhere')}
                  </button>
                </div>
                {secret && (
                  <div className="once">
                    <div className="lbl">
                      {t('drawer.shownOnce', {
                        label: t(
                          secret.kind === 'invite'
                            ? 'drawer.secretInviteLink'
                            : 'drawer.secretTempPassword'
                        ),
                      })}
                    </div>
                    <div className="secret">
                      <span>{secret.value}</span>
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() => void copy(secret.value)}
                      >
                        {t('common.copy')}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="danger-zone">
                <div className="lbl" style={{ color: 'var(--hot-ink)' }}>
                  {t('drawer.dangerZone')}
                </div>
                <div className="row2">
                  <div>
                    {suspended ? t('drawer.reactivateAccount') : t('drawer.suspendAccount')}
                    <span>{suspended ? t('drawer.reactivateHint') : t('drawer.suspendHint')}</span>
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
                        {t('drawer.confirm')}
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() => setConfirming(null)}
                      >
                        {t('common.cancel')}
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="btn danger-ghost"
                      onClick={() => setConfirming('suspend')}
                    >
                      {suspended ? t('drawer.reactivate') : t('drawer.suspend')}
                    </button>
                  )}
                </div>
                <div className="row2">
                  <div>
                    {t('drawer.deleteAccount')}
                    <span>{t('drawer.deleteHint')}</span>
                  </div>
                  {confirming === 'delete' ? (
                    <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <input
                        value={typed}
                        onChange={(event) => setTyped(event.target.value)}
                        placeholder={t('drawer.typeToConfirm', { username: person.username })}
                        aria-label={t('drawer.typeToConfirmLabel', { username: person.username })}
                      />
                      <button
                        type="button"
                        className="btn danger"
                        disabled={busy || typed !== person.username}
                        onClick={() => void onDelete(typed)}
                      >
                        {t('drawer.delete')}
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() => {
                          setConfirming(null);
                          setTyped('');
                        }}
                      >
                        {t('common.cancel')}
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="btn danger"
                      onClick={() => setConfirming('delete')}
                    >
                      {t('drawer.deleteEllipsis')}
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {dirty && (
          <div className="dfoot">
            <b>{t('common.unsaved')}</b>
            <span className="sp" />
            <button type="button" className="btn ghost" onClick={() => setDraft(saved)}>
              {t('common.discard')}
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
              {t('common.save')}
            </button>
          </div>
        )}
      </aside>
    </>
  );
}
