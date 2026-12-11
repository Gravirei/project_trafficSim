'use client';

import { useEffect, useRef, useState } from 'react';
import type { ApiInviteResult, ApiZoneCoverage } from '@/lib/api/types';
import { dateLabel } from './shared';

/**
 * The invite dialog: who they are, what they cover, and how they sign in the
 * first time. The link or the temporary password is shown once, in the
 * browser, and never again — only its hash or its bcrypt digest is stored.
 */

const ROLES: Array<{ key: 'trainee' | 'technician' | 'senior'; label: string }> = [
  { key: 'trainee', label: 'Trainee — acknowledge alerts only' },
  { key: 'technician', label: 'Signal technician — control, mode, pre-empt' },
  { key: 'senior', label: 'Senior technician — plus manual control' },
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
      onToast('Copied');
    } catch {
      onToast('Copy failed — select the text and copy it');
    }
  };

  return (
    <div className="scrim" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={result ? 'Invite created' : 'Invite a maintainer'}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mh">
          <h2>{result ? 'Invite created' : 'Invite a maintainer'}</h2>
          <button type="button" className="xbtn" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </div>

        {result ? (
          <>
            <div className="mb">
              <p style={{ margin: 0, fontSize: 14 }}>
                {fullName} can sign in as <b className="num">@{username}</b>.{' '}
                {result.inviteUrl
                  ? `Send them this link. It works once and expires on ${dateLabel(
                      result.maintainer.invite?.expiresAt ?? new Date().toISOString()
                    )}.`
                  : 'Give them this temporary password. They must change it when they first sign in. It will not be shown again.'}
              </p>
              <div className="secret">
                <span>{secret}</span>
                <button type="button" className="btn ghost" onClick={() => void copy()}>
                  Copy
                </button>
              </div>
              <div className="hint">
                Recorded in the audit log. You can resend the invite from their profile.
              </div>
            </div>
            <div className="mf">
              <button type="button" className="btn solid" onClick={onClose}>
                Done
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
                  <span className="lbl">Full name</span>
                  <input
                    ref={firstField}
                    value={fullName}
                    placeholder="e.g. Sabbir Rahman"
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
                  <span className="lbl">Username</span>
                  <input
                    className="num"
                    value={username}
                    placeholder="sabbir"
                    onChange={(event) => {
                      setUsernameTouched(true);
                      setUsername(event.target.value);
                    }}
                  />
                </label>
              </div>
              <div className="two">
                <label className="fld">
                  <span className="lbl">Email</span>
                  <input
                    type="email"
                    value={email}
                    placeholder="name@greenwave.rajshahi.gov.bd"
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </label>
                <label className="fld">
                  <span className="lbl">Phone (for shift alerts)</span>
                  <input
                    value={phone}
                    placeholder="+880 1…"
                    onChange={(event) => setPhone(event.target.value)}
                  />
                </label>
              </div>
              <label className="fld">
                <span className="lbl">Role</span>
                <select
                  value={template}
                  onChange={(event) =>
                    setTemplate(event.target.value as 'trainee' | 'technician' | 'senior')
                  }
                >
                  {ROLES.map((role) => (
                    <option key={role.key} value={role.key}>
                      {role.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="fld">
                <span className="lbl">Zones</span>
                <div className="zpick">
                  {zones.map((zone) => (
                    <div className="zrow" key={zone.zoneId}>
                      <i style={{ background: zone.color ?? 'var(--ink-3)' }} aria-hidden="true" />
                      <div>
                        <b style={{ fontSize: 13 }}>{zone.name}</b>{' '}
                        <span className="hint">· {zone.junctions.length} junctions</span>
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
                            {role === 'none' ? '—' : role}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="fld">
                <span className="lbl">How they sign in the first time</span>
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
                      <b>Invite link</b>{' '}
                      <span
                        className="lock"
                        style={{ color: 'var(--good-ink)', borderColor: 'var(--mint-2)' }}
                      >
                        recommended
                      </span>
                      <span>They choose their own password. The link works once.</span>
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
                      <b>Temporary password</b>
                      <span>
                        You give it to them in person. They must change it at first sign-in.
                      </span>
                    </div>
                  </label>
                </div>
              </div>
            </div>

            <div className="mf">
              <button type="button" className="btn ghost" onClick={onClose}>
                Cancel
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
                    setError(
                      err instanceof Error ? err.message : 'The invite could not be created'
                    );
                  }
                }}
              >
                Create invite
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
