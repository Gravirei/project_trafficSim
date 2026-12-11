'use client';

import { useState } from 'react';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiAssistantAction } from '@/lib/api/types';
import { levelOf, undoOpen } from './levels';

/**
 * The confirmation card: what the server says will change, what it checked,
 * and the button that applies it. Everything on it comes from the action the
 * server built; the model's words never reach this component.
 */

const EMAIL = /.+@.+\..+/;

export function ConfirmCard({
  action,
  onChange,
  onToast,
}: {
  action: ApiAssistantAction;
  onChange: (next: ApiAssistantAction) => void;
  onToast: (message: string) => void;
}) {
  const { api } = useSession();
  const [typed, setTyped] = useState('');
  const [fields, setFields] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (action.preview.fields ?? []).map((field) => [field.name, field.value ?? ''])
    )
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ kind: string; value: string } | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const preview = action.preview;
  const level = levelOf(action.level);
  const pending = action.status === 'pending';
  const blocked = preview.checks.some((check) => check.level === 'bad');
  const missingField = (preview.fields ?? []).some((field) => {
    const value = (fields[field.name] ?? '').trim();
    return value === '' || (field.type === 'email' && !EMAIL.test(value));
  });
  const typedOk = !preview.typed || typed === preview.typed;
  const canApprove = pending && !blocked && !missingField && typedOk && !busy;

  const reason = blocked
    ? 'Fix the problem first'
    : missingField
      ? 'Fill in the missing field'
      : !typedOk
        ? 'Waiting for confirmation'
        : 'Runs as you · logged';

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'That could not be done.';
      setError(message);
      setAnnouncement(`Refused: ${message}`);
    } finally {
      setBusy(false);
    }
  };

  const approve = () =>
    run(async () => {
      const approval = await api.approveAiAction(action.id, {
        ...(preview.typed ? { typed } : {}),
        ...(Object.keys(fields).length > 0 ? { fields } : {}),
      });
      onChange(approval.action);
      if (approval.secret) setSecret(approval.secret);
      setAnnouncement(`Done. ${preview.title}.`);
      onToast('Done · recorded in the audit log');
    });

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      onToast('Copied');
    } catch {
      onToast('Copy failed — select the text and copy it');
    }
  };

  return (
    <section
      className={`axc-card c${action.level}`}
      role="region"
      aria-labelledby={`axc-title-${action.id}`}
    >
      <div className="axc-ch">
        <span className={`risk ${level.className}`}>{level.label}</span>
        <b id={`axc-title-${action.id}`}>{preview.title}</b>
      </div>

      <div className="axc-cb">
        {preview.lead && <div>{preview.lead}</div>}

        {preview.rows.length > 0 && (
          <div className="axc-diff">
            {preview.rows.map((row, index) => (
              <div className="axc-drow" key={`${row.label}-${index}`}>
                <span className="w">{row.label}</span>
                <span className="a">{row.before}</span>
                <span className="arr" aria-hidden="true">
                  →
                </span>
                <span className="b">{row.after}</span>
              </div>
            ))}
          </div>
        )}

        {pending &&
          (preview.fields ?? []).map((field) => (
            <label className="axc-typed" key={field.name}>
              <span>{field.label}</span>
              <input
                type={field.type === 'email' ? 'email' : 'text'}
                value={fields[field.name] ?? ''}
                placeholder={field.placeholder}
                onChange={(event) =>
                  setFields((current) => ({ ...current, [field.name]: event.target.value }))
                }
              />
            </label>
          ))}

        {preview.checks.length > 0 && (
          <div className="axc-checks">
            {preview.checks.map((check, index) => (
              <div className={`axc-chk ${check.level}`} key={index}>
                <span>{check.text}</span>
              </div>
            ))}
          </div>
        )}

        {pending && blocked && (preview.fixes ?? []).length > 0 && (
          <div>
            {(preview.fixes ?? []).map((fix) => (
              <button
                type="button"
                className="btn"
                key={fix.id}
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    onChange(await api.fixAiAction(action.id, fix.id));
                    setAnnouncement('The card was rebuilt with the fix applied.');
                  })
                }
              >
                {fix.label}
              </button>
            ))}
          </div>
        )}

        {pending && preview.typed && (
          <label className="axc-typed">
            <span>
              Type <b className="num">{preview.typed}</b> to confirm
            </span>
            <input
              value={typed}
              autoComplete="off"
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
        )}

        {secret && (
          <>
            <div className="axc-secret">
              <span>{secret.value}</span>
              <button type="button" className="btn ghost" onClick={() => void copy(secret.value)}>
                Copy
              </button>
            </div>
            <div className="axc-priv">
              Shown only on your screen. The AI never sees invite links or passwords.
            </div>
          </>
        )}

        {error && (
          <div className="axc-error" role="alert">
            {error}
          </div>
        )}
      </div>

      <div className="axc-cf">
        {pending && (
          <>
            <button
              type="button"
              className="btn solid"
              disabled={!canApprove}
              onClick={() => void approve()}
            >
              {preview.verb}
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  onChange(await api.cancelAiAction(action.id));
                  setAnnouncement('Cancelled. Nothing was changed.');
                })
              }
            >
              Cancel
            </button>
            <span className="sp" />
            <span className="hint">{reason}</span>
          </>
        )}

        {action.status === 'executed' && (
          <>
            <div className="axc-done">
              <b>✓ Done</b>
              <span className="hint">{preview.doneNote ?? 'Recorded in the audit log.'}</span>
            </div>
            <span className="sp" />
            {undoOpen(action) && (
              <button
                type="button"
                className="btn ghost"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    onChange(await api.undoAiAction(action.id));
                    setAnnouncement('Undone. Restored and logged.');
                    onToast('Undone · recorded in the audit log');
                  })
                }
              >
                Undo
              </button>
            )}
          </>
        )}

        {(action.status === 'cancelled' ||
          action.status === 'undone' ||
          action.status === 'expired' ||
          action.status === 'failed') && (
          <div className="axc-done cancel">
            <b>
              {action.status === 'undone'
                ? '↶ Undone'
                : action.status === 'expired'
                  ? 'Expired'
                  : action.status === 'failed'
                    ? 'Could not be applied'
                    : 'Cancelled'}
            </b>
            <span className="hint">
              {action.status === 'undone'
                ? 'Restored and logged.'
                : action.status === 'expired'
                  ? 'This card was not approved in time. Ask again.'
                  : 'Nothing was changed.'}
            </span>
          </div>
        )}
      </div>

      <p className="sr-only" role="status">
        {announcement}
      </p>
    </section>
  );
}
