'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { MonitorDot } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import { ControlModeCard } from '@/components/desk/ControlModeCard';
import { CyclePreview } from '@/components/desk/timing/CyclePreview';
import { TimingEditor } from '@/components/desk/timing/TimingEditor';
import { TimingHistoryCard } from '@/components/desk/timing/TimingHistoryCard';
import { TimingPlanCard } from '@/components/desk/timing/TimingPlanCard';
import { useTimingData } from '@/components/desk/timing/useTimingData';
import { useJunctionFeed } from '@/components/desk/useJunctionFeed';
import type { ApiJunction, ApiTimingOverviewRow } from '@/lib/api/types';
import { resolveJunctionParam } from '@/lib/network/junctionParam';
import { buildJunctionGeometry } from '@/lib/sim/junctionGeometry';
import type { Mode } from '@/lib/sim/types';
import { changedFields, valuesFromApi, valuesFromPlan, type TimingValues } from '@/lib/timing/plan';
import { usePhaseLabels } from '@/lib/junction/usePhaseLabels';
import { junctionHref, listHref } from './links';
import { useTimingOverview } from './useTimingOverview';

/**
 * One junction's timing: the cycle preview on the left, and on the right the
 * control mode, the plan with its notices and the recent changes — the desk's
 * cards, with the editor as a side panel that stays on this page.
 */
export function TimingJunctionView({ param }: { param: string }) {
  const t = useTranslations('timing.page');
  const { api, status } = useSession();
  const params = useSearchParams();
  const search = params.toString();
  const { rows } = useTimingOverview(status === 'ready');
  const [junctions, setJunctions] = useState<ApiJunction[] | null>(null);

  useEffect(() => {
    if (status !== 'ready') return;
    let cancelled = false;
    api
      .getJunctions()
      .then((list) => {
        if (!cancelled) setJunctions(list);
      })
      .catch(() => {
        if (!cancelled) setJunctions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [api, status]);

  const resolved = resolveJunctionParam(param, junctions ?? []);
  const junctionId = resolved.id ?? param;
  const known = junctions?.find((junction) => junction.id === junctionId) ?? null;
  const mine = rows?.find((row) => row.id === junctionId) ?? null;
  const list = listHref(search);

  if (rows === null || junctions === null) {
    return (
      <div className="content tp-page">
        <p className="tp-state" role="status">
          {t('loading')}
        </p>
      </div>
    );
  }

  // Nothing is loaded for a junction outside the reader's zones: the message
  // says which zone it is in, and the page offers the way back.
  if (!mine) {
    return (
      <div className="content tp-page">
        <header className="tp-head pagehead">
          <Link className="tp-back" href={list}>
            {t('backToList')}
          </Link>
        </header>
        <div className="tp-blocked" role="alert">
          {known
            ? t('blocked', { code: known.code, name: known.name, zone: known.zone ?? '' })
            : t('unknown', { code: param })}
        </div>
      </div>
    );
  }

  const index = rows.findIndex((row) => row.id === junctionId);
  const prev = rows[(index - 1 + rows.length) % rows.length];
  const next = rows[(index + 1) % rows.length];

  return (
    <JunctionBody
      junctionId={junctionId}
      row={mine}
      prev={prev}
      next={next}
      search={search}
      openEditor={params.get('edit') === '1'}
    />
  );
}

function JunctionBody({
  junctionId,
  row,
  prev,
  next,
  search,
  openEditor,
}: {
  junctionId: string;
  row: ApiTimingOverviewRow;
  prev: ApiTimingOverviewRow;
  next: ApiTimingOverviewRow;
  search: string;
  openEditor: boolean;
}) {
  const t = useTranslations('timing.page');
  const tTiming = useTranslations('timing');
  const { session, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const feed = useJunctionFeed(junctionId);
  const timing = useTimingData(junctionId);
  const [editor, setEditor] = useState<{ open: boolean; initial: TimingValues | null }>({
    open: false,
    initial: null,
  });
  /** The draft the editor is playing, for the cycle preview and for the discard check. */
  const [draft, setDraft] = useState<TimingValues | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  /** What the question is about: closing the panel, or leaving for the desk. */
  const [leavingFor, setLeavingFor] = useState<'close' | 'desk'>('close');
  const [toast, setToast] = useState<string | null>(null);

  const def = feed.def;
  const snapshot = feed.snapshot;
  const mode = (snapshot?.mode ?? 'actuated') as Mode;
  const geometry = useMemo(
    () => (def ? buildJunctionGeometry(def.legs, (def.hw as number) ?? 34) : null),
    [def]
  );
  const planValues = useMemo(
    () => (timing.plan ? valuesFromPlan(timing.plan) : null),
    [timing.plan]
  );
  const phaseLabels = usePhaseLabels(timing.plan);

  // Fails closed: while the session is still loading there is no evidence the
  // operator may command this junction, so the controls stay disabled.
  const controllable = useMemo(() => {
    if (!session) return false;
    const ids = session.controllableJunctionIds;
    return ids === null || ids.includes(junctionId);
  }, [session, junctionId]);
  const mayManual =
    session?.user.role === 'ADMIN' || (session?.permissions ?? []).includes('manual');
  const lock = feed.presence?.lock ?? null;
  const holdsLock = lock?.userId === session?.user.id;
  const canCommand =
    status === 'ready' && controllable && (!lock || holdsLock || session?.user.role === 'ADMIN');

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(timer);
  }, [toast]);

  const notify = useCallback((message: string) => setToast(message), []);
  const onDraft = useCallback((next: TimingValues | null) => setDraft(next), []);
  const open = useCallback(
    (initial: TimingValues | null = null) => setEditor({ open: true, initial }),
    []
  );
  const close = useCallback(() => {
    setEditor({ open: false, initial: null });
    setDraft(null);
    setConfirmDiscard(false);
  }, []);

  // A link that asked for the editor opens it as soon as the plan is there,
  // and only for an account that may change it. The URL then forgets that it
  // asked, so a reload or a step back does not reopen the panel.
  const openedFor = useRef(false);
  useEffect(() => {
    if (!openEditor) {
      openedFor.current = false;
      return;
    }
    if (openedFor.current || editor.open) return;
    if (!timing.plan?.canEdit || !timing.suggest) return;
    openedFor.current = true;
    open();
    const next = new URLSearchParams(params.toString());
    next.delete('edit');
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [editor.open, open, openEditor, params, pathname, router, timing.plan, timing.suggest]);

  // Closing the panel throws the draft away, so an unsaved edit asks first.
  const unsaved = useMemo(() => {
    if (!editor.open || !draft || !timing.plan) return false;
    return changedFields(valuesFromPlan(timing.plan), draft).length > 0;
  }, [draft, editor.open, timing.plan]);

  const requestClose = useCallback(() => {
    if (unsaved) {
      setLeavingFor('close');
      setConfirmDiscard(true);
      return;
    }
    close();
  }, [close, unsaved]);

  // The desk is a link, so it opens in a new tab like any other; an unsaved
  // draft would be lost, so that one asks first.
  const deskHref = `/app/map?junction=${junctionId}`;
  const onDesk = useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (!unsaved) return;
      event.preventDefault();
      setLeavingFor('desk');
      setConfirmDiscard(true);
    },
    [unsaved]
  );

  return (
    <div className="content tp-page" data-editor={editor.open ? 'open' : 'closed'}>
      <header className="tp-head pagehead">
        <div>
          <div className="crumb">{t('crumb')}</div>
          <h1>
            {row.code} · {row.name}
          </h1>
        </div>
        <Link className="tp-back" href={listHref(search)}>
          {t('backToList')}
        </Link>
        <span className="tp-hint">
          {t('zonePhases', { zone: row.zone, count: row.phases.length })}
        </span>
        <span className="tp-sp" />
        <Link
          className="btn ghost sm"
          href={junctionHref(prev.code, search)}
          title={`${prev.code} · ${prev.name}`}
        >
          <span aria-hidden="true">←</span> {prev.code}
        </Link>
        <Link
          className="btn ghost sm"
          href={junctionHref(next.code, search)}
          title={`${next.code} · ${next.name}`}
        >
          {next.code} <span aria-hidden="true">→</span>
        </Link>
        <Link className="btn ghost tp-desk-go" href={deskHref} onClick={onDesk}>
          <MonitorDot className="tp-icon" aria-hidden="true" />
          {tTiming('goToDesk')}
        </Link>
      </header>

      {!def || !geometry ? (
        <p className="tp-state" role="status">
          {feed.error ?? t('connecting')}
        </p>
      ) : (
        <div className="tp-desk">
          <section className="panel">
            <div className="panel-b">
              {planValues ? (
                <CyclePreview
                  def={def}
                  current={planValues}
                  draft={draft}
                  legs={timing.suggest?.legs ?? []}
                />
              ) : (
                <p className="tp-hint">{t('loading')}</p>
              )}
            </div>
          </section>

          <div className="tp-side">
            <ControlModeCard
              mode={snapshot?.mode as Mode | undefined}
              connected={feed.connected}
              command={feed.command}
              takeControl={feed.takeControl}
              releaseControl={feed.releaseControl}
              controllable={controllable}
              canCommand={canCommand}
              mayManual={mayManual}
              lock={lock}
              holdsLock={holdsLock}
              legs={geometry.legs}
            />
            <TimingPlanCard
              junctionId={junctionId}
              code={row.code}
              mode={mode}
              plan={timing.plan}
              suggest={timing.suggest}
              loading={timing.loading}
              error={timing.error}
              onEdit={() => open()}
              onChanged={() => void timing.refresh()}
              notify={notify}
            />
            {!timing.historyHidden && (
              <TimingHistoryCard
                history={timing.history}
                canEdit={timing.plan?.canEdit ?? false}
                mode={mode}
                phaseLabels={phaseLabels}
                onUndo={(entry) =>
                  open(entry.plan?.before ? valuesFromApi(entry.plan.before) : null)
                }
              />
            )}
          </div>
        </div>
      )}

      {editor.open && def && timing.plan && timing.suggest ? (
        <TimingEditor
          junctionId={junctionId}
          code={row.code}
          def={def}
          mode={mode}
          plan={timing.plan}
          suggest={timing.suggest}
          isAdmin={session?.user.role === 'ADMIN'}
          initial={editor.initial}
          onDraft={onDraft}
          onClose={requestClose}
          onApplied={(message) => {
            void timing.refresh();
            close();
            notify(message);
          }}
          notify={notify}
        />
      ) : null}

      {confirmDiscard ? (
        <div className="tp-confirm-scrim" onClick={() => setConfirmDiscard(false)}>
          <div
            className="tp-confirm"
            role="alertdialog"
            aria-modal="true"
            aria-label={t('discardTitle')}
            onClick={(event) => event.stopPropagation()}
          >
            <p>{t('discardQuestion')}</p>
            <div className="tp-confirm-actions">
              <button type="button" className="btn" onClick={() => setConfirmDiscard(false)}>
                {t('keepEditing')}
              </button>
              <button
                type="button"
                className="btn solid"
                onClick={() => {
                  setConfirmDiscard(false);
                  close();
                  if (leavingFor === 'desk') router.push(deskHref);
                }}
              >
                {t('discard')}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {toast ? (
        <div className="tm-toast" role="status">
          {toast}
        </div>
      ) : null}
    </div>
  );
}
