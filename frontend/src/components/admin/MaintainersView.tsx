'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiAdminUser, ApiSubsystem } from '@/lib/api/types';

export function MaintainersView() {
  const t = useTranslations('admin');
  const tc = useTranslations('common');
  const { api, session } = useSession();
  const [users, setUsers] = useState<ApiAdminUser[]>([]);
  const [subsystems, setSubsystems] = useState<ApiSubsystem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [selected, setSelected] = useState<number[]>([]);

  const load = useCallback(async () => {
    try {
      const [nextUsers, nextSubsystems] = await Promise.all([
        api.listUsers(),
        api.listSubsystems(),
      ]);
      setUsers(nextUsers);
      setSubsystems(nextSubsystems);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : tc('noResults'));
    }
  }, [api, tc]);

  useEffect(() => {
    void load();
  }, [load]);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.createUser({ username, email, password, subsystemIds: selected });
      setUsername('');
      setEmail('');
      setPassword('');
      setSelected([]);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tc('noResults'));
    } finally {
      setBusy(false);
    }
  }

  async function toggleSubsystem(user: ApiAdminUser, subsystemId: number) {
    const next = user.subsystemIds.includes(subsystemId)
      ? user.subsystemIds.filter((id) => id !== subsystemId)
      : [...user.subsystemIds, subsystemId];
    try {
      await api.setUserSubsystems(user.id, next);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tc('noResults'));
    }
  }

  async function resetPassword(user: ApiAdminUser) {
    const password = window.prompt(t('temporaryPasswordPrompt'));
    if (!password || password.length < 8) return;
    try {
      await api.resetUserPassword(user.id, password);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tc('noResults'));
    }
  }

  async function remove(user: ApiAdminUser) {
    try {
      await api.deleteUser(user.id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tc('noResults'));
    }
  }

  return (
    <div className="h-full overflow-y-auto px-8 py-10">
      <div className="lbl">{t('title')}</div>
      <h1 className="mt-2 text-3xl font-light tracking-[-0.02em]">{t('maintainers')}</h1>

      {error && (
        <p role="alert" className="mt-6 text-[13px] text-fault">
          {error}
        </p>
      )}

      <section className="mt-10">
        <div className="lbl mb-3">{t('newMaintainer')}</div>
        <form onSubmit={create} className="grid gap-4 md:grid-cols-3">
          {[
            {
              id: 'username',
              label: t('username'),
              value: username,
              set: setUsername,
              type: 'text',
            },
            { id: 'email', label: t('email'), value: email, set: setEmail, type: 'email' },
            {
              id: 'password',
              label: t('temporaryPassword'),
              value: password,
              set: setPassword,
              type: 'password',
            },
          ].map((field) => (
            <div key={field.id}>
              <label htmlFor={field.id} className="lbl block">
                {field.label}
              </label>
              <input
                id={field.id}
                type={field.type}
                required
                minLength={field.type === 'password' ? 8 : 3}
                value={field.value}
                onChange={(e) => field.set(e.target.value)}
                className="mt-2 h-9 w-full border-b border-hair2 bg-transparent text-[13.5px] outline-none focus:border-accent"
              />
            </div>
          ))}

          <div className="md:col-span-3">
            <span className="lbl block">{t('subsystems')}</span>
            <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2">
              {subsystems.map((subsystem) => (
                <label
                  key={subsystem.id}
                  className="flex items-center gap-2 text-[13px] text-muted"
                >
                  <input
                    type="checkbox"
                    checked={selected.includes(subsystem.id)}
                    onChange={() =>
                      setSelected((prev) =>
                        prev.includes(subsystem.id)
                          ? prev.filter((id) => id !== subsystem.id)
                          : [...prev, subsystem.id]
                      )
                    }
                    className="accent-[var(--accent)]"
                  />
                  {subsystem.name}
                </label>
              ))}
            </div>
          </div>

          <div className="md:col-span-3">
            <button
              type="submit"
              disabled={busy}
              className="h-9 rounded-md bg-accent-solid px-4 text-[13px] font-medium text-accent-on transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {t('create')}
            </button>
          </div>
        </form>
      </section>

      <section className="mt-14">
        <div className="lbl mb-3">{t('accounts')}</div>
        <div className="border-t border-hair">
          {users.map((user) => (
            <div key={user.id} className="grid gap-4 border-b border-hair py-4 md:grid-cols-12">
              <div className="md:col-span-3">
                <div className="text-[14px]">{user.username}</div>
                <div className="mono text-[11.5px] text-faint">{user.email}</div>
              </div>
              <div className="md:col-span-2">
                <span className="lbl">{user.role}</span>
                {user.must_change_password && (
                  <div className="mt-1 text-[11.5px] text-warn">{t('passwordPending')}</div>
                )}
              </div>
              <div className="flex flex-wrap gap-x-5 gap-y-2 md:col-span-6">
                {subsystems.map((subsystem) => (
                  <label
                    key={subsystem.id}
                    className="flex items-center gap-2 text-[12.5px] text-muted"
                  >
                    <input
                      type="checkbox"
                      disabled={user.role === 'ADMIN'}
                      checked={user.role === 'ADMIN' || user.subsystemIds.includes(subsystem.id)}
                      onChange={() => toggleSubsystem(user, subsystem.id)}
                      className="accent-[var(--accent)]"
                    />
                    {subsystem.name}
                  </label>
                ))}
              </div>
              <div className="flex items-start justify-end gap-4 md:col-span-1">
                {user.id !== session?.user.id && (
                  <>
                    <button
                      type="button"
                      onClick={() => resetPassword(user)}
                      className="text-[12px] text-faint transition-colors hover:text-fg"
                    >
                      {t('resetPassword')}
                    </button>
                    <button
                      type="button"
                      onClick={() => remove(user)}
                      className="text-[12px] text-faint transition-colors hover:text-fault"
                    >
                      {t('delete')}
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
