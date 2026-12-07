'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSession } from './SessionProvider';
import { ApiError } from '@/lib/api/client';

interface DemoAccount {
  label: string;
  email: string;
  password: string;
}

/**
 * Demo credentials are read from the environment and are compiled out of
 * production builds by the NODE_ENV guard, so the hosted instance can never
 * offer them.
 */
function demoAccounts(): DemoAccount[] {
  if (process.env.NODE_ENV === 'production') return [];
  if (process.env.NEXT_PUBLIC_DEMO_ACCOUNTS !== 'true') return [];
  const raw = process.env.NEXT_PUBLIC_DEMO_CREDENTIALS;
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as DemoAccount[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const DEMO = demoAccounts();

export function LoginForm() {
  const t = useTranslations('auth');
  const { login } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      await login(email, password);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 401
          ? t('invalidCredentials')
          : err instanceof Error
            ? err.message
            : t('invalidCredentials')
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="w-full max-w-sm">
      <div className="lbl">{t('operatorTitle')}</div>
      <h1 className="mt-3 text-3xl font-light tracking-[-0.02em]">{t('signIn')}</h1>
      <p className="mt-3 text-[13.5px] leading-relaxed text-muted">{t('operatorSubtitle')}</p>

      <form onSubmit={submit} className="mt-8 space-y-5">
        <div>
          <label htmlFor="email" className="lbl block">
            {t('email')}
          </label>
          <input
            id="email"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t('emailPlaceholder')}
            className="mt-2 h-10 w-full border-b border-hair2 bg-transparent px-0 text-[14px] outline-none transition-colors focus:border-accent"
          />
        </div>

        <div>
          <label htmlFor="password" className="lbl block">
            {t('password')}
          </label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t('passwordPlaceholder')}
            className="mt-2 h-10 w-full border-b border-hair2 bg-transparent px-0 text-[14px] outline-none transition-colors focus:border-accent"
          />
        </div>

        {error && (
          <p role="alert" className="text-[13px] text-fault">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={pending}
          className="h-10 w-full rounded-md bg-accent-solid text-[13px] font-medium text-accent-on transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {pending ? t('signingIn') : t('signIn')}
        </button>
      </form>

      {DEMO.length > 0 && (
        <div className="mt-10 border-t border-hair pt-6">
          <div className="lbl">{t('demoAccounts')}</div>
          <p className="mt-2 text-[12px] text-faint">{t('demoAccountsHint')}</p>
          <div className="mt-4 space-y-2">
            {DEMO.map((account) => (
              <button
                key={account.email}
                type="button"
                onClick={() => {
                  setEmail(account.email);
                  setPassword(account.password);
                }}
                className="flex w-full items-center justify-between border-b border-hair py-2 text-left text-[13px] text-muted transition-colors hover:text-fg"
              >
                <span>{account.label}</span>
                <span className="mono text-[11.5px] text-faint">{account.email}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
