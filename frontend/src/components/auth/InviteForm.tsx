'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { createApi } from '@/lib/api/client';
import { saveToken } from '@/lib/auth/session';
import type { ApiInvite } from '@/lib/api/types';

const BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const api = createApi({ baseUrl: BASE_URL, getToken: () => null });

/**
 * Accepting an invite: the page a new maintainer lands on from the link in
 * their email. It sets a password, signs them in and sends them to the console.
 */
export function InviteForm({ token }: { token: string }) {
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
        if (!cancelled) setError(err instanceof Error ? err.message : 'This invite is not valid');
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (password !== confirm) {
      setError('The two passwords do not match');
      return;
    }
    setPending(true);
    setError(null);
    try {
      const session = await api.acceptInvite(token, password);
      saveToken(session.token);
      window.location.href = '/app';
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The invite could not be accepted');
      setPending(false);
    }
  }

  if (error && !invite) {
    return (
      <div className="invite">
        <div className="lbl">Greenwave</div>
        <h1>This invite cannot be used</h1>
        <p className="msg">{error}</p>
        <Link className="btn" href="/app/login">
          Go to sign in
        </Link>
      </div>
    );
  }

  if (!invite) {
    return (
      <div className="invite">
        <div className="lbl">Greenwave</div>
        <p className="msg">Checking the invite…</p>
      </div>
    );
  }

  return (
    <div className="invite">
      <div className="lbl">Greenwave · Rajshahi network</div>
      <h1>You have been invited</h1>
      <p className="msg">
        {invite.fullName}, an administrator has invited you to maintain junctions. Choose a password
        to finish setting up <b>{invite.username}</b>.
      </p>

      <form onSubmit={submit}>
        <label htmlFor="invite-password">Password</label>
        <input
          id="invite-password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="new-password"
          minLength={8}
          required
        />
        <label htmlFor="invite-confirm">Confirm password</label>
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
          {pending ? 'Setting up…' : 'Set password and sign in'}
        </button>
      </form>

      <p className="foot">
        The invite expires {new Date(invite.expiresAt).toLocaleDateString('en-GB')}.
      </p>
    </div>
  );
}
