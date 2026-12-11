'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { ApiInviteResult, ApiZoneCoverage } from '@/lib/api/types';
import { useMaintainerFormat } from './shared';

/**
 * The invite dialog: who they are, what they cover, and how they sign in the
 * first time. The link or the temporary password is shown once, in the
 * browser, and never again — only its hash or its bcrypt digest is stored.
 */

const ROLES: Array<{ key: 'trainee' | 'technician' | 'senior'; labelKey: string }> = [
  { key: 'trainee', labelKey: 'invite.roleOptions.trainee' },
  { key: 'technician', labelKey: 'invite.roleOptions.technician' },
  { key: 'senior', labelKey: 'invite.roleOptions.senior' },
];

const EMAIL = /.+@.+\..+/;

export function InviteDialog({
  zones,
  busy,
  onClose,
  onCreate,
  onToast,
}: {
  zones: ApiZoneCoverage[];
  busy: boolean;
  onClose: () => void;
  onCreate: (input: {
    fullName: string;
    username: string;
    email: string;
    phone: string | null;
    template: 'trainee' | 'technician' | 'senior';
    zones: Array<{ zoneId: number; role: 'primary' | 'backup' }>;
    method: 'link' | 'temp';
  }) => Promise<ApiInviteResult>;
  onToast: (message: string) => void;
}) {
  const t = useTranslations('maintainers');
  const { dateLabel } = useMaintainerFormat();

  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [template, setTemplate] = useState<'trainee' | 'technician' | 'senior'>('technician');
  const [picked, setPicked] = useState<Record<number, 'primary' | 'backup'>>({});
  const [method, setMethod] = useState<'link' | 'temp'>('link');
  const [result, setResult] = useState<ApiInviteResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const firstField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    firstField.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const ready = fullName.trim() !== '' && username.trim() !== '' && EMAIL.test(email);
  const secret = result?.inviteUrl ?? result?.temporaryPassword ?? null;

  const copy = async () => {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      onToast(t('toast.copied'));
    } catch {
      onToast(t('toast.copyFailed'));
    }
  };

  const heading = result ? t('invite.titleCreated') : t('invite.title');

  return (
    <div className="scrim" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={heading}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mh">
          <h2>{heading}</h2>
          <button type="button" className="xbtn" aria-label={t('common.close')} onClick={onClose}>
            ✕
          </button>
        </div>

        {result ? (
          <>
            <div className="mb">
              <p style={{ margin: 0, fontSize: 14 }}>
                {result.inviteUrl
                  ? t.rich('invite.linkResult', {
                      name: fullName,
                      username,
                      date: dateLabel(
                        result.maintainer.invite?.expiresAt ?? new Date().toISOString()
                      ),
                      b: (chunks) => <b className="num">{chunks}</b>,
                    })
                  : t.rich('invite.passwordResult', {
                      name: fullName,
                      username,
                      b: (chunks) => <b className="num">{chunks}</b>,
                    })}
              </p>
              <div className="secret">
                <span>{secret}</span>
                <button type="button" className="btn ghost" onClick={() => void copy()}>
                  {t('common.copy')}
                </button>
              </div>
              <div className="hint">{t('invite.auditHint')}</div>
            </div>
            <div className="mf">
              <button type="button" className="btn solid" onClick={onClose}>
                {t('common.done')}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="mb">
              {error && (
                <div className="warnline bad" role="alert">
                  {error}
                </div>
              )}
              <div className="two">
                <label className="fld">
                  <span className="lbl">{t('invite.fullName')}</span>
                  <input
                    ref={firstField}
                    value={fullName}
                    placeholder={t('invite.fullNamePlaceholder')}
                    onChange={(event) => {
                      const next = event.target.value;
                      setFullName(next);
                      if (!usernameTouched) {
                        setUsername(
                          next
                            .trim()
                            .split(' ')[0]
                            .toLowerCase()
                            .replace(/[^a-z0-9]/g, '')
                        );
                      }
                    }}
                  />
                </label>
                <label className="fld">
                  <span className="lbl">{t('invite.username')}</span>
                  <input
                    className="num"
                    value={username}
                    placeholder={t('invite.usernamePlaceholder')}
                    onChange={(event) => {
                      setUsernameTouched(true);
                      setUsername(event.target.value);
                    }}
                  />
                </label>
              </div>
              <div className="two">
                <label className="fld">
                  <span className="lbl">{t('invite.email')}</span>
                  <input
                    type="email"
                    value={email}
                    placeholder={t('invite.emailPlaceholder')}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </label>
                <label className="fld">
                  <span className="lbl">{t('invite.phone')}</span>
                  <input
                    value={phone}
                    placeholder="+880 1…"
                    onChange={(event) => setPhone(event.target.value)}
                  />
                </label>
              </div>
              <label className="fld">
                <span className="lbl">{t('invite.role')}</span>
                <select
                  value={template}
                  onChange={(event) =>
                    setTemplate(event.target.value as 'trainee' | 'technician' | 'senior')
                  }
                >
                  {ROLES.map((role) => (
                    <option key={role.key} value={role.key}>
                      {t(role.labelKey)}
                    </option>
                  ))}
                </select>
              </label>

              <div className="fld">
                <span className="lbl">{t('invite.zones')}</span>
                <div className="zpick">
                  {zones.map((zone) => (
                    <div className="zrow" key={zone.zoneId}>
                      <i style={{ background: zone.color ?? 'var(--ink-3)' }} aria-hidden="true" />
                      <div>
                        <b style={{ fontSize: 13 }}>{zone.name}</b>{' '}
                        <span className="hint">
                          · {t('coverage.junctionCount', { count: zone.junctions.length })}
                        </span>
                      </div>
                      <div className="mini-seg" role="radiogroup" aria-label={zone.name}>
                        {(['none', 'primary', 'backup'] as const).map((role) => (
                          <button
                            key={role}
                            type="button"
                            aria-pressed={(picked[zone.zoneId] ?? 'none') === role}
                            onClick={() => {
                              const next = { ...picked };
                              if (role === 'none') delete next[zone.zoneId];
                              else next[zone.zoneId] = role;
                              setPicked(next);
                            }}
                          >
                            {role === 'none' ? '—' : t(`roles.${role}`)}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="fld">
                <span className="lbl">{t('invite.method')}</span>
                <div className="method">
                  <label>
                    <input
                      type="radio"
                      name="method"
                      value="link"
                      checked={method === 'link'}
                      onChange={() => setMethod('link')}
                    />
                    <div>
                      <b>{t('invite.linkTitle')}</b>{' '}
                      <span
                        className="lock"
                        style={{ color: 'var(--good-ink)', borderColor: 'var(--mint-2)' }}
                      >
                        {t('invite.recommended')}
                      </span>
                      <span>{t('invite.linkHint')}</span>
                    </div>
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="method"
                      value="temp"
                      checked={method === 'temp'}
                      onChange={() => setMethod('temp')}
                    />
                    <div>
                      <b>{t('invite.passwordTitle')}</b>
                      <span>{t('invite.passwordHint')}</span>
                    </div>
                  </label>
                </div>
              </div>
            </div>

            <div className="mf">
              <button type="button" className="btn ghost" onClick={onClose}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn solid"
                disabled={!ready || busy}
                onClick={async () => {
                  setError(null);
                  try {
                    setResult(
                      await onCreate({
                        fullName: fullName.trim(),
                        username: username.trim(),
                        email: email.trim(),
                        phone: phone.trim() || null,
                        template,
                        zones: Object.entries(picked).map(([zoneId, role]) => ({
                          zoneId: Number(zoneId),
                          role,
                        })),
                        method,
                      })
                    );
                  } catch (err) {
                    setError(err instanceof Error ? err.message : t('invite.createFailed'));
                  }
                }}
              >
                {t('invite.create')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
