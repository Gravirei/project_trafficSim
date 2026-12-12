'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { createApi } from '@/lib/api/client';
import { saveToken } from '@/lib/auth/session';
import { applySavedPreferences, preferencesApi } from '@/lib/preferences/account';
import type { ApiInvite } from '@/lib/api/types';

const BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const api = createApi({ baseUrl: BASE_URL, getToken: () => null });

/** The network runs on Bangladesh time. */
const NETWORK_TIME_ZONE = 'Asia/Dhaka';

/**
 * Accepting an invite: the page a new maintainer lands on from the link in
 * their email. It sets a password, signs them in and sends them to the console.
 */
export function InviteForm({ token }: { token: string }) {
  const t = useTranslations('invite');
  const format = useFormatter();
  const [invite, setInvite] = useState<ApiInvite | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .getInvite(token)
      .then((next) => {
        if (!cancelled) setInvite(next);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : t('invalid'));
      });
    return () => {
      cancelled = true;
    };
  }, [token, t]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (password !== confirm) {
      setError(t('passwordMismatch'));
      return;
    }
    setPending(true);
    setError(null);
    try {
      const session = await api.acceptInvite(token, password);
      saveToken(session.token);
      // Accepting an invite is a sign-in: the account's saved language and
      // theme are applied before the console opens.
      await applySavedPreferences(preferencesApi);
      window.location.href = '/app';
    } catch (err) {
      setError(err instanceof Error ? err.message : t('acceptFailed'));
      setPending(false);
    }
  }

  if (error && !invite) {
    return (
      <div className="invite">
        <div className="lbl">Greenwave</div>
        <h1>{t('unusable')}</h1>
        <p className="msg">{error}</p>
        <Link className="btn" href="/app/login">
          {t('goToSignIn')}
        </Link>
      </div>
    );
  }

  if (!invite) {
    return (
      <div className="invite">
        <div className="lbl">Greenwave</div>
        <p className="msg">{t('checking')}</p>
      </div>
    );
  }

  return (
    <div className="invite">
      <div className="lbl">{t('brandLine')}</div>
      <h1>{t('invited')}</h1>
      <p className="msg">
        {t.rich('body', {
          name: invite.fullName,
          username: invite.username,
          b: (chunks) => <b>{chunks}</b>,
        })}
      </p>

      <form onSubmit={submit}>
        <label htmlFor="invite-password">{t('password')}</label>
        <input
          id="invite-password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="new-password"
          minLength={8}
          required
        />
        <label htmlFor="invite-confirm">{t('confirmPassword')}</label>
        <input
          id="invite-confirm"
          type="password"
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
          autoComplete="new-password"
          minLength={8}
          required
        />
        {error && <p className="err">{error}</p>}
        <button className="btn solid" type="submit" disabled={pending || password.length < 8}>
          {pending ? t('submitting') : t('submit')}
        </button>
      </form>

      <p className="foot">
        {t('expires', {
          date: format.dateTime(new Date(invite.expiresAt), {
            timeZone: NETWORK_TIME_ZONE,
            dateStyle: 'medium',
          }),
        })}
      </p>
    </div>
  );
}
