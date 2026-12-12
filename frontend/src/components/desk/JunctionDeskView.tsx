'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import { useJunctionFeed } from './useJunctionFeed';
import { DeskCanvas } from './DeskCanvas';
import { AiPanel } from './AiPanel';
import { CyclePreview } from './timing/CyclePreview';
import { TimingEditor } from './timing/TimingEditor';
import { TimingHistoryCard } from './timing/TimingHistoryCard';
import { TimingPlanCard } from './timing/TimingPlanCard';
import { useTimingData } from './timing/useTimingData';
import { buildJunctionGeometry } from '@/lib/sim/junctionGeometry';
import type { Mode } from '@/lib/sim/types';
import { valuesFromApi, valuesFromPlan, type TimingValues } from '@/lib/timing/plan';

const MODES: Mode[] = ['fixed', 'actuated', 'manual', 'ai'];
/** Starting demand per approach; matches the backend's live default (DEFAULT_DEMAND[0]). */
const DEFAULT_APPROACH_DEMAND = 20;
/** Vehicle classes the feed counts; the label of each comes from `desk.fleet`. */
const FLEET = ['car', 'cng', 'bus', 'truck', 'bike'] as const;
const INTERVAL_KEY: Record<string, string> = { G: 'green', Y: 'yellow', R: 'allRed', WALK: 'walk' };

function QueueBar({ queue, blocks = 14 }: { queue: number; blocks?: number }) {
  const filled = Math.min(blocks, Math.ceil(queue / 2));
  const level = queue > 12 ? 'jam' : queue > 6 ? 'busy' : 'free';
  return (
    <span className={`qbar ${level}`}>
      {Array.from({ length: blocks }, (_, k) => (
        <i key={k} className={k < filled ? 'f' : undefined} />
      ))}
    </span>
  );
}

interface JunctionDeskViewProps {
  junctionId: string;
  /** Returns to the section the desk was opened from. */
  onBack: () => void;
  /** Translated label for the back control, e.g. "Back to map". */
  backLabel: string;
  /** The link that opened the desk asked for the timing editor to be open. */
  openTiming?: boolean;
  /** The editor was closed, so the link no longer needs to ask for it. */
  onTimingClosed?: () => void;
}

export function JunctionDeskView({
  junctionId,
  onBack,
  backLabel,
  openTiming = false,
  onTimingClosed,
}: JunctionDeskViewProps) {
  const t = useTranslations('desk');
  const tTiming = useTranslations('timing');
  const format = useFormatter();
  const { session, status } = useSession();
  const feed = useJunctionFeed(junctionId);
  const timing = useTimingData(junctionId);
  const [simOpen, setSimOpen] = useState(false);
  const [demand, setDemand] = useState<number[]>([]);
  const [preemptLeg, setPreemptLeg] = useState(0);
  const [labels, setLabels] = useState(true);
  const [detectors, setDetectors] = useState(true);
  const [paths, setPaths] = useState(false);
  /** The window shows the live junction or the fixed-mode cycle. */
  const [view, setView] = useState<'live' | 'preview'>('live');
  /** The view to go back to when the editor closes. */
  const viewBefore = useRef<'live' | 'preview' | null>(null);
  const [editor, setEditor] = useState<{ open: boolean; initial: TimingValues | null }>({
    open: false,
    initial: null,
  });
  /** The draft the editor is playing, for the cycle preview. */
  const [draft, setDraft] = useState<TimingValues | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const def = feed.def;
  const snapshot = feed.snapshot;

  // Fails closed: while the session is still loading there is no evidence the
  // operator may command this junction, so the controls stay disabled.
  const controllable = useMemo(() => {
    if (!session) return false;
    const ids = session.controllableJunctionIds;
    return ids === null || ids.includes(junctionId);
  }, [session, junctionId]);

  // Holding phases by hand is its own permission: an account that may switch
  // modes but not hold a junction must not be able to strand it in manual.
  const mayManual =
    session?.user.role === 'ADMIN' || (session?.permissions ?? []).includes('manual');
  const [lockedNote, setLockedNote] = useState<string | null>(null);

  const lock = feed.presence?.lock ?? null;
  const holdsLock = lock?.userId === session?.user.id;
  const canCommand =
    status === 'ready' && controllable && (!lock || holdsLock || session?.user.role === 'ADMIN');

  const geometry = useMemo(
    () => (def ? buildJunctionGeometry(def.legs, (def.hw as number) ?? 34) : null),
    [def]
  );
  const planValues = useMemo(
    () => (timing.plan ? valuesFromPlan(timing.plan) : null),
    [timing.plan]
  );

  useEffect(() => {
    setDemand(def ? def.legs.map(() => DEFAULT_APPROACH_DEMAND) : []);
  }, [def]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(timer);
  }, [toast]);

  const notify = useCallback((message: string) => setToast(message), []);
  const onDraft = useCallback((next: TimingValues | null) => setDraft(next), []);

  const openEditor = useCallback(
    (initial: TimingValues | null = null) => {
      viewBefore.current = view;
      setEditor({ open: true, initial });
      // The draft is played on the cycle preview while the editor is open.
      setView('preview');
    },
    [view]
  );

  const closeEditor = useCallback(() => {
    setEditor({ open: false, initial: null });
    setDraft(null);
    if (viewBefore.current) setView(viewBefore.current);
    viewBefore.current = null;
    onTimingClosed?.();
  }, [onTimingClosed]);

  // A link that asked for the timing editor opens it as soon as the plan is
  // there, and only for an account that may change it.
  const openedFor = useRef(false);
  useEffect(() => {
    if (!openTiming) {
      openedFor.current = false;
      return;
    }
    if (openedFor.current || editor.open) return;
    if (!timing.plan?.canEdit || !timing.suggest) return;
    openedFor.current = true;
    openEditor();
  }, [editor.open, openEditor, openTiming, timing.plan, timing.suggest]);

  const chooseView = (next: 'live' | 'preview') => {
    // A view picked by hand stands, also when the editor closes.
    viewBefore.current = null;
    setView(next);
  };

  if (!def || !geometry) {
    return (
      <div className="grid h-full place-items-center">
        <p className="text-[13px] text-faint">{feed.error ?? t('connecting')}</p>
      </div>
    );
  }

  const mode = (snapshot?.mode ?? 'actuated') as Mode;
  const interval = snapshot?.interval ?? 'G';
  const phase = snapshot?.phase ?? 0;
  const phaseT = snapshot?.phaseT ?? 0;
  const plans = snapshot?.plans ?? def.phases.map(() => 0);
  const limit = plans[phase] ?? 0;
  const queues = snapshot?.queues ?? def.legs.map(() => 0);
  const counts = new Map<string, number>();
  for (const row of snapshot?.vehicles ?? []) {
    const type = String(row[8]);
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }

  return (
    <div className="desk">
      <div className="desk-main">
        <section className="win viewwin" aria-label={t('junctionView')}>
          <div className="win-bar">
            <button
              type="button"
              className="backbtn"
              aria-label={backLabel}
              title={backLabel}
              onClick={onBack}
            >
              ←
            </button>
            <span>
              {def.code} · {def.name}
            </span>
            <span className="r">
              <span role="group" aria-label={tTiming('preview.view')}>
                <button
                  type="button"
                  className="toggle"
                  aria-pressed={view === 'live'}
                  onClick={() => chooseView('live')}
                >
                  {tTiming('preview.live')}
                </button>
                <button
                  type="button"
                  className="toggle"
                  aria-pressed={view === 'preview'}
                  disabled={!planValues}
                  onClick={() => chooseView('preview')}
                >
                  {tTiming('preview.title')}
                </button>
              </span>
              {view === 'live' && (
                <span role="group" aria-label={t('overlays')}>
                  <button
                    type="button"
                    className="toggle"
                    aria-pressed={labels}
                    onClick={() => setLabels((v) => !v)}
                  >
                    {t('overlayQueues')}
                  </button>
                  <button
                    type="button"
                    className="toggle"
                    aria-pressed={detectors}
                    onClick={() => setDetectors((v) => !v)}
                  >
                    {t('overlayDetectors')}
                  </button>
                  <button
                    type="button"
                    className="toggle"
                    aria-pressed={paths}
                    onClick={() => setPaths((v) => !v)}
                  >
                    {t('overlayPaths')}
                  </button>
                </span>
              )}
            </span>
          </div>
          {view === 'preview' && planValues ? (
            <div className="desk-canvaswrap">
              <CyclePreview
                def={def}
                current={planValues}
                draft={draft}
                legs={timing.suggest?.legs ?? []}
              />
            </div>
          ) : (
            <DeskCanvas
              def={def}
              snapshot={snapshot}
              labels={labels}
              detectors={detectors}
              paths={paths}
            />
          )}
        </section>

        <div className="desk-row">
          <section className="panel" aria-label={t('approachesTitle')}>
            <div className="panel-h">
              <span className="t">{t('approachesTitle')}</span>
              <span className="r">{t('queueDetector')}</span>
            </div>
            <div className="panel-b">
              {geometry.legs.map((leg) => (
                <div key={leg.i} className="appr">
                  <span className="mono">{leg.name}</span>
                  <QueueBar queue={queues[leg.i] ?? 0} />
                  <span
                    className="mono text-right"
                    style={{
                      color:
                        (queues[leg.i] ?? 0) > 12
                          ? '#e2588f'
                          : (queues[leg.i] ?? 0) > 6
                            ? '#f2c14b'
                            : '#3fcfb6',
                    }}
                  >
                    {queues[leg.i] ?? 0}
                  </span>
                </div>
              ))}
              <div className="faint mt-1.5 text-[11px]">
                {t('bearings')}{' '}
                {geometry.legs
                  .map(
                    (l) => `${l.name} ${format.number(l.bearing, { maximumFractionDigits: 0 })}°`
                  )
                  .join(' · ')}
              </div>
            </div>
          </section>

          <section className="panel" aria-label={t('onTheRoad')}>
            <div className="panel-h">
              <span className="t">{t('onTheRoad')}</span>
              <span className="r">
                {format.number(snapshot?.served ?? 0)} {t('served')} · {t('avgWait')}{' '}
                {format.number(snapshot?.waitAvg ?? 0, {
                  minimumFractionDigits: 1,
                  maximumFractionDigits: 1,
                })}
                {t('unitSeconds')}
              </span>
            </div>
            <div className="panel-b">
              <div className="fleet">
                {FLEET.map((key) => (
                  <div key={key}>
                    <div className="v">{format.number(counts.get(key) ?? 0)}</div>
                    <div className="lbl text-[8.5px]">{t(`fleet.${key}`)}</div>
                  </div>
                ))}
              </div>
            </div>
          </section>

          <section className="panel" aria-label={t('eventLog')}>
            <div className="panel-h">
              <span className="t">{t('eventLog')}</span>
            </div>
            <div className="panel-b log">
              {feed.logs.length === 0 && <span className="faint">{t('noLog')}</span>}
              {feed.logs
                .slice(-8)
                .reverse()
                .map((entry, i) => (
                  <div key={`${entry.t}-${i}`} className="truncate">
                    <b>{entry.t}</b> {entry.msg}
                  </div>
                ))}
            </div>
          </section>
        </div>
      </div>

      <aside className="hud">
        <section className="panel">
          <div className="panel-h">
            <span className="t">{t('signal')}</span>
            <span className="r">
              <span className={`chip ${snapshot?.mode ?? 'actuated'}`}>
                {t(`mode.${(snapshot?.mode ?? 'actuated') as Mode}`)}
              </span>
            </span>
          </div>
          <div className="panel-b">
            <div className="sigbig">
              <div className="lamps">
                <i className={`R ${interval === 'R' ? 'on' : ''}`} />
                <i className={`Y ${interval === 'Y' ? 'on' : ''}`} />
                <i className={`G ${interval === 'G' ? 'on' : ''}`} />
              </div>
              <div>
                <div className="lbl">
                  {t('phaseOf', { phase: phase + 1, total: def.phases.length })}
                </div>
                <div className="px text-[24px]">
                  {t(`interval.${INTERVAL_KEY[interval] ?? 'allRed'}`)}{' '}
                  <span className="mono text-[14px]">
                    {format.number(Math.min(phaseT, limit), { maximumFractionDigits: 0 })}/
                    {format.number(limit, { maximumFractionDigits: 0 })} {t('unitSeconds')}
                  </span>
                </div>
                <div className="faint text-[11.5px]">
                  {snapshot?.mode === 'manual'
                    ? t('heldByOperator')
                    : snapshot?.mode === 'fixed'
                      ? t('fixedPlan')
                      : t('adaptivePlan')}
                </div>
              </div>
            </div>
            <div className="mt-2">
              {def.phases.map((p, k) => (
                <div key={k} className={`ph ${k === phase ? 'on' : ''}`}>
                  <span className="n">{k + 1}</span>
                  <span>{p.name}</span>
                  <span className="mono faint">
                    {format.number(plans[k] ?? 0, { maximumFractionDigits: 0 })} {t('unitSeconds')}
                  </span>
                  {k === phase && (
                    <span className="bar">
                      <i
                        style={{
                          width: `${Math.min(100, limit ? (phaseT / limit) * 100 : 0)}%`,
                          background:
                            interval === 'G'
                              ? 'var(--free)'
                              : interval === 'Y'
                                ? 'var(--busy)'
                                : 'var(--jam)',
                        }}
                      />
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-h">
            <span className="t">{t('control')}</span>
            <span className="r">
              <span className={`dot ${feed.connected ? 'online' : 'offline'}`} />
              {feed.connected ? t('live') : t('offline')}
            </span>
          </div>
          <div className="panel-b grid gap-3">
            <div className="flex flex-wrap gap-1.5">
              {MODES.map((m) => {
                const locked = m === 'manual' && !mayManual;
                return (
                  <button
                    key={m}
                    type="button"
                    className={`toggle ${snapshot?.mode === m ? 'on' : ''}`}
                    aria-pressed={snapshot?.mode === m}
                    aria-disabled={locked || undefined}
                    disabled={!canCommand}
                    title={locked ? t('mode.manualNeedsPermission') : undefined}
                    onClick={() => {
                      if (locked) {
                        setLockedNote(t('mode.manualNeedsPermission'));
                        return;
                      }
                      setLockedNote(null);
                      feed.command({ kind: 'setMode', mode: m });
                    }}
                  >
                    {t(`mode.${m}`)}
                  </button>
                );
              })}
            </div>
            {lockedNote && (
              <p className="text-[12px] text-faint" role="status">
                {lockedNote}
              </p>
            )}
            <div className="flex items-center justify-between gap-3">
              <span className="lbl">{t('phase')}</span>
              <button
                type="button"
                className="btn solid"
                disabled={!canCommand}
                onClick={() => feed.command({ kind: 'advancePhase' })}
              >
                {t('advance')}
              </button>
            </div>
            <div className="border-t-2 border-rule-2 pt-2.5">
              {!controllable && <div className="lbl">{t('viewOnly')}</div>}
              {controllable && !lock && (
                <button type="button" className="btn" onClick={feed.takeControl}>
                  {t('takeControl')}
                </button>
              )}
              {controllable && lock && holdsLock && (
                <div className="flex items-center justify-between gap-3">
                  <span className="lbl text-accent">{t('youHoldControl')}</span>
                  <button type="button" className="btn" onClick={feed.releaseControl}>
                    {t('release')}
                  </button>
                </div>
              )}
              {controllable && lock && !holdsLock && (
                <div className="lbl">{t('heldBy', { name: lock.username })}</div>
              )}
            </div>
            <div className="border-t-2 border-rule-2 pt-2.5">
              <button
                type="button"
                className="btn ghost"
                aria-expanded={simOpen}
                onClick={() => setSimOpen((v) => !v)}
              >
                {simOpen ? t('hideSimulation') : t('showSimulation')}
              </button>
              {simOpen && (
                <div className="mt-3 grid gap-2">
                  <div className="lbl">{t('demand')}</div>
                  {geometry.legs.map((leg) => (
                    <label key={leg.i} className="flex items-center gap-3 text-[12px] text-ink-2">
                      <span className="w-8 shrink-0">{leg.name}</span>
                      <input
                        type="range"
                        min={0}
                        max={120}
                        value={demand[leg.i] ?? DEFAULT_APPROACH_DEMAND}
                        disabled={!canCommand}
                        onChange={(e) => {
                          const next = geometry.legs.map(
                            (_, i) => demand[i] ?? DEFAULT_APPROACH_DEMAND
                          );
                          next[leg.i] = Number(e.target.value);
                          setDemand(next);
                          feed.command({ kind: 'setDemand', demand: next });
                        }}
                        className="h-1 flex-1 accent-[var(--mint-2)]"
                      />
                    </label>
                  ))}
                  <div className="mt-2 flex items-center gap-2">
                    <select
                      value={preemptLeg}
                      onChange={(e) => setPreemptLeg(Number(e.target.value))}
                      aria-label={t('preemptApproach')}
                      className="h-7 border-b-2 border-rule bg-transparent text-[12px] outline-none"
                    >
                      {geometry.legs.map((leg) => (
                        <option key={leg.i} value={leg.i} className="bg-surface">
                          {leg.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn"
                      disabled={!canCommand}
                      onClick={() => feed.command({ kind: 'preempt', leg: preemptLeg })}
                    >
                      {t('preempt')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        <TimingPlanCard
          junctionId={junctionId}
          code={def.code}
          mode={mode}
          plan={timing.plan}
          suggest={timing.suggest}
          loading={timing.loading}
          error={timing.error}
          onEdit={() => openEditor()}
          onChanged={() => void timing.refresh()}
          notify={notify}
        />

        {!timing.historyHidden && (
          <TimingHistoryCard
            history={timing.history}
            canEdit={timing.plan?.canEdit ?? false}
            mode={mode}
            phaseNames={timing.plan?.phases.map((phase) => phase.name) ?? []}
            onUndo={(row) => openEditor(row.plan?.before ? valuesFromApi(row.plan.before) : null)}
          />
        )}

        <AiPanel junctionId={junctionId} canCommand={canCommand} />
      </aside>

      {editor.open && timing.plan && timing.suggest && (
        <TimingEditor
          junctionId={junctionId}
          code={def.code}
          def={def}
          mode={mode}
          plan={timing.plan}
          suggest={timing.suggest}
          isAdmin={session?.user.role === 'ADMIN'}
          initial={editor.initial}
          onDraft={onDraft}
          onClose={closeEditor}
          onApplied={(message) => {
            void timing.refresh();
            closeEditor();
            notify(message);
          }}
          notify={notify}
        />
      )}

      {toast && (
        <div className="tm-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
