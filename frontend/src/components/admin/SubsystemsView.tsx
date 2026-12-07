'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiJunction, ApiSubsystem } from '@/lib/api/types';

export function SubsystemsView() {
  const t = useTranslations('admin');
  const tc = useTranslations('common');
  const { api } = useSession();
  const [subsystems, setSubsystems] = useState<ApiSubsystem[]>([]);
  const [junctions, setJunctions] = useState<ApiJunction[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [nextSubsystems, nextJunctions] = await Promise.all([
        api.listSubsystems(),
        api.getJunctions(),
      ]);
      setSubsystems(nextSubsystems);
      setJunctions(nextJunctions);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : tc('noResults'));
    }
  }, [api, tc]);

  async function moveJunction(junctionId: string, subsystemId: number) {
    try {
      await api.assignJunctionSubsystem(junctionId, subsystemId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tc('noResults'));
    }
  }

  function subsystemOf(junctionId: string): number | '' {
    const owner = subsystems.find((s) => s.junction_ids.includes(junctionId));
    return owner ? owner.id : '';
  }

  useEffect(() => {
    void load();
  }, [load]);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.createSubsystem({ slug, name, description: description || null });
      setSlug('');
      setName('');
      setDescription('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tc('noResults'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="h-full overflow-y-auto px-8 py-10">
      <div className="lbl">{t('title')}</div>
      <h1 className="mt-2 text-3xl font-light tracking-[-0.02em]">{t('subsystems')}</h1>

      {error && (
        <p role="alert" className="mt-6 text-[13px] text-fault">
          {error}
        </p>
      )}

      <section className="mt-10">
        <div className="lbl mb-3">{t('newSubsystem')}</div>
        <form onSubmit={create} className="grid gap-4 md:grid-cols-3">
          <div>
            <label htmlFor="slug" className="lbl block">
              {t('slug')}
            </label>
            <input
              id="slug"
              required
              pattern="[a-z0-9-]+"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              className="mt-2 h-9 w-full border-b border-hair2 bg-transparent text-[13.5px] outline-none focus:border-accent"
            />
          </div>
          <div>
            <label htmlFor="name" className="lbl block">
              {t('name')}
            </label>
            <input
              id="name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-2 h-9 w-full border-b border-hair2 bg-transparent text-[13.5px] outline-none focus:border-accent"
            />
          </div>
          <div>
            <label htmlFor="description" className="lbl block">
              {t('description')}
            </label>
            <input
              id="description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-2 h-9 w-full border-b border-hair2 bg-transparent text-[13.5px] outline-none focus:border-accent"
            />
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
        <div className="lbl mb-3">{t('junctionPlacement')}</div>
        <div className="border-t border-hair">
          {junctions.map((junction) => (
            <div key={junction.id} className="grid gap-3 border-b border-hair py-3 md:grid-cols-12">
              <div className="md:col-span-4">
                <span className="mono text-[12px] text-accent">{junction.code}</span>
                <span className="ml-3 text-[13.5px]">{junction.name}</span>
              </div>
              <div className="md:col-span-8">
                <label className="sr-only" htmlFor={`place-${junction.id}`}>
                  {t('subsystem')}
                </label>
                <select
                  id={`place-${junction.id}`}
                  value={subsystemOf(junction.id)}
                  onChange={(e) => moveJunction(junction.id, Number(e.target.value))}
                  className="h-8 border-b border-hair2 bg-transparent text-[13px] outline-none focus:border-accent"
                >
                  {subsystems.map((subsystem) => (
                    <option key={subsystem.id} value={subsystem.id} className="bg-bg">
                      {subsystem.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-14">
        <div className="lbl mb-3">{t('existing')}</div>
        <div className="border-t border-hair">
          {subsystems.map((subsystem) => (
            <div
              key={subsystem.id}
              className="grid gap-3 border-b border-hair py-4 md:grid-cols-12"
            >
              <div className="md:col-span-3">
                <div className="text-[14px]">{subsystem.name}</div>
                <div className="mono text-[11.5px] text-faint">{subsystem.slug}</div>
              </div>
              <div className="text-[13px] text-muted md:col-span-5">
                {subsystem.description ?? '—'}
              </div>
              <div className="md:col-span-2">
                <span className="lbl">{t('junctions')}</span>
                <div className="mono mt-1 text-[12px] text-muted">
                  {subsystem.junction_ids.length > 0 ? subsystem.junction_ids.join(', ') : '—'}
                </div>
              </div>
              <div className="md:col-span-2">
                <span className="lbl">{t('maintainers')}</span>
                <div className="numeral mt-1 text-[20px]">{subsystem.maintainer_count}</div>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
