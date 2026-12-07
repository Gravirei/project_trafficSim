'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSession } from './SessionProvider';
import { ApiError } from '@/lib/api/client';

export function ChangePasswordForm() {
  const t = useTranslations('auth');
  const { api, refresh } = useSession();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    if (newPassword !== confirmPassword) {
      setError(t('passwordMismatch'));
      return;
    }

    setPending(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('invalidCredentials'));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="w-full max-w-sm">
      <div className="lbl">{t('operatorTitle')}</div>
      <h1 className="mt-3 text-3xl font-light tracking-[-0.02em]">{t('forcedPasswordChange')}</h1>
      <p className="mt-3 text-[13.5px] leading-relaxed text-muted">
        {t('forcedPasswordChangeBody')}
      </p>

      <form onSubmit={submit} className="mt-8 space-y-5">
        {[
          {
            id: 'current',
            label: t('currentPassword'),
            value: currentPassword,
            set: setCurrentPassword,
            auto: 'current-password',
          },
          {
            id: 'new',
            label: t('newPassword'),
            value: newPassword,
            set: setNewPassword,
            auto: 'new-password',
          },
          {
            id: 'confirm',
            label: t('confirmPassword'),
            value: confirmPassword,
            set: setConfirmPassword,
            auto: 'new-password',
          },
        ].map((field) => (
          <div key={field.id}>
            <label htmlFor={field.id} className="lbl block">
              {field.label}
            </label>
            <input
              id={field.id}
              type="password"
              autoComplete={field.auto}
              required
              minLength={8}
              value={field.value}
              onChange={(e) => field.set(e.target.value)}
              className="mt-2 h-10 w-full border-b border-hair2 bg-transparent px-0 text-[14px] outline-none transition-colors focus:border-accent"
            />
          </div>
        ))}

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
          {pending ? t('signingIn') : t('forcedPasswordChange')}
        </button>
      </form>
    </div>
  );
}
