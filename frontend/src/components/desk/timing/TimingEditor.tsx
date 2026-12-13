'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiTimingPlan, ApiTimingSuggestion, ApiTimingTest } from '@/lib/api/types';
import { buildJunctionGeometry } from '@/lib/sim/junctionGeometry';
import type { JunctionDef, Mode } from '@/lib/sim/types';
import {
  estimate,
  figureDelta,
  waitDelta,
  waitText,
  type Delta,
  type Estimate,
} from '@/lib/timing/estimate';
import {
  changedFields,
  isPlayable,
  readField,
  toPatch,
  valuesFromPlan,
  writeField,
  type FieldKey,
  type TimingValues,
} from '@/lib/timing/plan';
import { fieldLimits, isBlocked, problems, type Problem } from '@/lib/timing/validate';
import { usePhaseLabels } from '@/lib/junction/usePhaseLabels';
import { useFieldLabels } from './labels';

interface TimingEditorProps {
  junctionId: string;
  code: string;
  def: JunctionDef;
  mode: Mode;
  plan: ApiTimingPlan;
  suggest: ApiTimingSuggestion;
  isAdmin: boolean;
  /** The plan to open with; the history's Undo passes the plan it will restore. */
  initial: TimingValues | null;
  /** The draft, so the cycle preview can play it while the editor is open. */
  onDraft: (draft: TimingValues | null) => void;
  onClose: () => void;
  /** The plan was saved: the desk re-reads it, closes the editor and says so. */
  onApplied: (message: string) => void;
  notify: (message: string) => void;
}

interface SliderProps {
  title: ReactNode;
  desc: ReactNode;
  label: string;
  inSeconds: string;
  unit: string;
  min: number;
  max: number;
  value: number;
  /** The value in the plan being edited, when this one differs from it. */
  was: number | null;
  messages: ReactNode;
  bad: boolean;
  autoFocus?: boolean;
  onChange: (value: number) => void;
}

function Slider({
  title,
  desc,
  label,
  inSeconds,
  unit,
  min,
  max,
  value,
  was,
  messages,
  bad,
  autoFocus,
  onChange,
}: SliderProps) {
  return (
    <div className={`tm-sl ${bad ? 'bad' : was !== null ? 'changed' : ''}`}>
      <div>
        <div className="n">
          {title}
          {was !== null && (
            <span className="was">
              {was} {unit}
            </span>
          )}
        </div>
        <div className="d">{desc}</div>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={Math.min(max, Math.max(min, Number.isFinite(value) ? value : min))}
        aria-label={label}
        autoFocus={autoFocus}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <label className="tm-nb">
        <input
          type="number"
          inputMode="numeric"
          value={Number.isFinite(value) ? value : ''}
          aria-label={`${label} ${inSeconds}`}
          onChange={(event) =>
            onChange(event.target.value === '' ? Number.NaN : Number(event.target.value))
          }
        />
        <span>{unit}</span>
      </label>
      {messages}
    </div>
  );
}

interface NumberBoxProps {
  label: string;
  unit: string;
  min: number;
  max: number;
  value: number;
  bad: boolean;
  changed: boolean;
  onChange: (value: number) => void;
}

function NumberBox({ label, unit, min, max, value, bad, changed, onChange }: NumberBoxProps) {
  return (
    <label className={`tm-nb sm ${bad ? 'bad' : changed ? 'changed' : ''}`}>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={Number.isFinite(value) ? value : ''}
        aria-label={label}
        onChange={(event) =>
          onChange(event.target.value === '' ? Number.NaN : Number(event.target.value))
        }
      />
      <span>{unit}</span>
    </label>
  );
}

/**
 * The editor for one junction's timing plan.
 *
 * Nothing here is saved until the review step's apply: the draft is estimated
 * against the measured traffic as it is edited, tried in the simulator on
 * request, and only then sent through the same command path the desk uses.
 */
export function TimingEditor({
  junctionId,
  code,
  def,
  mode,
  plan,
  suggest,
  isAdmin,
  initial,
  onDraft,
  onClose,
  onApplied,
  notify,
}: TimingEditorProps) {
  const t = useTranslations('timing');
  const tDesk = useTranslations('desk');
  const format = useFormatter();
  const { api } = useSession();

  const base = useMemo(() => valuesFromPlan(plan), [plan]);
  const [draft, setDraft] = useState<TimingValues>(initial ?? base);
  const [review, setReview] = useState(false);
  /** The greens before "Suggest from traffic" filled them, while that stands. */
  const [before, setBefore] = useState<number[] | null>(null);
  const [sim, setSim] = useState<
    { state: 'idle' | 'running' } | { state: 'done'; result: ApiTimingTest }
  >({
    state: 'idle',
  });
  const [alsoFixed, setAlsoFixed] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ai = mode === 'ai';
  const phaseLabels = usePhaseLabels(plan);
  const labels = useFieldLabels(phaseLabels, ai);
  const kinds = useMemo(() => plan.phases.map((phase) => phase.kind), [plan]);
  const rightTurnOnly = useMemo(
    () =>
      def.phases.map(
        (phase) => phase.moves.length > 0 && phase.moves.every(([, move]) => move === 'R')
      ),
    [def]
  );
  const aiRanges = useMemo(
    () =>
      plan.phases.map((phase) =>
        phase.aiMinGreen !== null && phase.aiMaxGreen !== null
          ? { min: phase.aiMinGreen, max: phase.aiMaxGreen }
          : null
      ),
    [plan]
  );
  const moves = useMemo(() => suggest.phases.map((phase) => phase.moves), [suggest]);
  const legNames = useMemo(
    () => buildJunctionGeometry(def.legs, def.hw ?? 34).legs.map((leg) => leg.name),
    [def]
  );

  const baseEst = useMemo(() => estimate(base, moves), [base, moves]);
  const draftEst = useMemo(
    () => (isPlayable(draft) ? estimate(draft, moves) : baseEst),
    [draft, moves, baseEst]
  );
  const found = useMemo(
    () =>
      problems({
        plan: draft,
        limits: plan.limits,
        kinds,
        rightTurnOnly,
        ai: ai ? aiRanges : [],
      }),
    [draft, plan.limits, kinds, rightTurnOnly, aiRanges, ai]
  );
  const changed = useMemo(() => changedFields(base, draft), [base, draft]);
  const blocked = isBlocked(found);

  useEffect(() => {
    onDraft(draft);
  }, [draft, onDraft]);
  useEffect(() => () => onDraft(null), [onDraft]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const set = (field: FieldKey, value: number) => {
    setDraft((current) => writeField(current, field, value));
    setSim({ state: 'idle' });
  };
  const under = (field: string) => found.filter((problem) => problem.field === field);
  const hasBad = (field: string) => under(field).some((problem) => problem.severity === 'bad');

  const seconds = (value: number) => `${format.number(value)} ${t('unitSeconds')}`;
  const percent = (share: number) =>
    format.number(share, { style: 'percent', maximumFractionDigits: 0 });
  const tenths = (value: number) =>
    format.number(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const signed = (share: number) =>
    format.number(share, { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' });
  const wait = (value: number) => {
    const shown = waitText(value);
    if (shown.kind === 'over') return t('editor.overCapacity');
    if (shown.kind === 'near') return t('editor.nearCapacity');
    return seconds(shown.seconds);
  };
  const message = (problem: Problem) => {
    const field = problem.kind ? labels.short(problem.kind) : '';
    switch (problem.code) {
      case 'notANumber':
        return t('problems.notANumber');
      case 'tooShort':
        return t('problems.tooShort', { field, seconds: problem.seconds ?? 0 });
      case 'tooShortSafety':
        return t('problems.tooShortSafety', { field, seconds: problem.seconds ?? 0 });
      case 'tooLong':
        return t('problems.tooLong', { field, seconds: problem.seconds ?? 0 });
      case 'longestNotAboveShortest':
        return t('problems.longestNotAboveShortest');
      case 'aiPulledInside':
        return t('problems.aiPulledInside', { from: problem.from ?? 0, to: problem.to ?? 0 });
      case 'shortForPedestrians':
        return t('problems.shortForPedestrians');
      case 'longCycle':
        return t('problems.longCycle', { seconds: problem.seconds ?? 0, wait: problem.wait ?? 0 });
    }
  };
  const messages = (field: string) =>
    under(field).map((problem) => (
      <div key={problem.code} className={`tm-msg ${problem.severity}`}>
        {problem.severity === 'bad' ? '✕ ' : '! '}
        {message(problem)}
      </div>
    ));
  const delta = (value: Delta) => {
    if (value.kind === 'same') return null;
    if (value.kind === 'near') return <em className="bad">{t('editor.nearCapacity')}</em>;
    if (value.kind === 'within') return <em className="good">{t('editor.withinCapacity')}</em>;
    return <em className={value.percent < 0 ? 'good' : 'bad'}>{signed(value.percent / 100)}</em>;
  };

  function suggestFromTraffic() {
    setBefore(draft.greens);
    setDraft({ ...draft, greens: [...suggest.greens] });
    setSim({ state: 'idle' });
    notify(t('editor.suggestToast'));
  }

  function undoSuggestion() {
    if (before) setDraft({ ...draft, greens: before });
    setBefore(null);
    setSim({ state: 'idle' });
  }

  function reset() {
    setDraft(base);
    setBefore(null);
    setSim({ state: 'idle' });
  }

  async function runSim() {
    setSim({ state: 'running' });
    setError(null);
    try {
      setSim({ state: 'done', result: await api.testTiming(junctionId, toPatch(draft)) });
    } catch (err) {
      setSim({ state: 'idle' });
      setError(err instanceof Error ? err.message : null);
    }
  }

  async function apply() {
    setBusy(true);
    setError(null);
    const why = reason.trim();
    try {
      await api.updateTiming(junctionId, {
        ...toPatch(draft),
        ...(why ? { reason: why } : {}),
        ...(alsoFixed && mode !== 'fixed' ? { alsoSetFixed: true } : {}),
      });
      onApplied(isAdmin ? t('editor.savedAdmin', { code }) : t('editor.savedMaintainer', { code }));
    } catch (err) {
      setError(err instanceof Error ? err.message : null);
    } finally {
      setBusy(false);
    }
  }

  const maxLoad = Math.max(
    ...draftEst.phases.map((phase) => phase.load),
    ...baseEst.phases.map((phase) => phase.load),
    1.05
  );
  const scale = (value: number) =>
    ((value - plan.limits.range.min) / (plan.limits.range.max - plan.limits.range.min)) * 100;
  const simChange =
    sim.state === 'done' && sim.result.currentWait > 0
      ? (sim.result.draftWait - sim.result.currentWait) / sim.result.currentWait
      : 0;

  const slider = (field: FieldKey, title: ReactNode, desc: ReactNode, autoFocus = false) => {
    const { min, max } = fieldLimits(field, kinds, plan.limits);
    const value = readField(draft, field);
    const baseValue = readField(base, field);
    return (
      <Slider
        key={field}
        title={title}
        desc={desc}
        label={labels.full(field)}
        inSeconds={t('editor.inSeconds')}
        unit={t('unitSeconds')}
        min={min}
        max={max}
        value={value}
        was={value === baseValue ? null : baseValue}
        messages={messages(field)}
        bad={hasBad(field)}
        autoFocus={autoFocus}
        onChange={(next) => set(field, next)}
      />
    );
  };

  return (
    <>
      <div className="tm-scrim" onClick={onClose} />
      <aside className="tm-drawer" aria-label={t('editor.title')}>
        <div className="tm-dh">
          <div>
            <h2>{review ? t('editor.reviewTitle') : t('editor.title')}</h2>
            <div className="sub">
              {t('editor.sub', {
                code,
                name: def.name,
                phases: def.phases.length,
                mode: tDesk(`mode.${mode}`),
              })}
            </div>
          </div>
          <span className="sp" />
          <button
            type="button"
            className="tm-xbtn"
            aria-label={t('editor.close')}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="tm-dbody">
          {error && (
            <p className="tm-msg bad" role="status">
              {error}
            </p>
          )}

          {review ? (
            <>
              <div className="tm-sec">
                <div className="tm-lbl">{t('editor.reviewWhat', { code })}</div>
                <div className="tm-diff">
                  {changed.map((field) => (
                    <div className="tm-drow" key={field}>
                      <span>{labels.full(field)}</span>
                      <span className="a">{seconds(readField(base, field))}</span>
                      <span className="arr">→</span>
                      <span className="b">{seconds(readField(draft, field))}</span>
                    </div>
                  ))}
                  <div className="tm-drow">
                    <span>{t('editor.reviewCycle')}</span>
                    <span className="a">{seconds(baseEst.cycle)}</span>
                    <span className="arr">→</span>
                    <span className="b">{seconds(draftEst.cycle)}</span>
                  </div>
                </div>
              </div>

              <div className="tm-sec">
                <div className="tm-lbl">{t('editor.reviewChecks')}</div>
                <div className="tm-line">
                  ✓{' '}
                  {t('editor.checkLimits', {
                    limits: [
                      t('limits.each', {
                        name: t('limits.yellow'),
                        min: plan.limits.yellow.min,
                        max: plan.limits.yellow.max,
                      }),
                      t('limits.each', {
                        name: t('limits.allred'),
                        min: plan.limits.allred.min,
                        max: plan.limits.allred.max,
                      }),
                      t('limits.each', {
                        name: t('limits.thru'),
                        min: plan.limits.thru.min,
                        max: plan.limits.thru.max,
                      }),
                      ...(kinds.includes('left')
                        ? [
                            t('limits.each', {
                              name: t('limits.left'),
                              min: plan.limits.left.min,
                              max: plan.limits.left.max,
                            }),
                          ]
                        : []),
                      t('limits.each', {
                        name: t('limits.range'),
                        min: plan.limits.range.min,
                        max: plan.limits.range.max,
                      }),
                    ].join(', '),
                  })}
                </div>
                <div className="tm-line">
                  {draftEst.wait === Infinity ? '! ' : '✓ '}
                  {draftEst.wait === Infinity
                    ? t('editor.checkCapacityBad')
                    : t('editor.checkCapacityOk')}
                </div>
                <div className="tm-line">
                  {sim.state === 'done' ? '✓ ' : ''}
                  {sim.state === 'done'
                    ? t('editor.checkTested', { change: signed(simChange) })
                    : t('editor.checkNotTested')}
                </div>
                <div className="tm-line">✓ {t('editor.checkNextCycle')}</div>
              </div>

              {mode !== 'fixed' && (
                <label className="tm-check">
                  <input
                    type="checkbox"
                    checked={alsoFixed}
                    onChange={(event) => setAlsoFixed(event.target.checked)}
                  />
                  <span>{t('editor.alsoFixed', { code, mode: tDesk(`mode.${mode}`) })}</span>
                </label>
              )}
              {!isAdmin && <div className="tm-uses adapt">{t('editor.maintainerNote')}</div>}

              <label className="tm-fld">
                <span className="tm-lbl">
                  {t('editor.reason')}{' '}
                  {isAdmin ? t('editor.reasonAdmin') : t('editor.reasonMaintainer')}
                </span>
                <textarea
                  value={reason}
                  maxLength={300}
                  placeholder={t('editor.reasonPlaceholder')}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
            </>
          ) : (
            <>
              <div className={`tm-uses ${mode === 'fixed' ? '' : 'adapt'}`}>
                {mode === 'fixed'
                  ? t('editor.noteFixed')
                  : ai
                    ? t('editor.noteAi', { code })
                    : t('editor.noteOther', { code, mode: tDesk(`mode.${mode}`) })}
              </div>

              <div className="tm-sec">
                <div className="tm-secrow">
                  <div className="tm-lbl">{t('editor.greens')}</div>
                  <button type="button" className="btn ghost sm" onClick={suggestFromTraffic}>
                    {t('editor.suggest')}
                  </button>
                </div>
                {before && (
                  <div className="tm-sugg">
                    {t('editor.suggested', { days: suggest.days })}{' '}
                    <button type="button" className="tm-linkbtn" onClick={undoSuggestion}>
                      {t('editor.unsuggest')}
                    </button>
                  </div>
                )}
                {plan.phases.map((phase, idx) => {
                  const load = draftEst.phases[idx]?.load ?? 0;
                  const traffic = (moves[idx] ?? [])
                    .map((move) => `${legNames[move.leg] ?? move.leg} ${format.number(move.flow)}`)
                    .join(' · ');
                  return slider(
                    `g.${idx}` as FieldKey,
                    <>
                      {t('phase', { phase: idx + 1 })} · {phaseLabels[idx]}
                    </>,
                    <span style={{ color: load >= 1 ? 'var(--hot-ink)' : undefined }}>
                      {t('editor.phaseLine', { legs: traffic, load: percent(load) })}
                      {rightTurnOnly[idx]
                        ? ` · ${t('editor.rightTurn', { min: plan.limits.left.min, max: plan.limits.left.max })}`
                        : ''}
                    </span>,
                    idx === 0
                  );
                })}
              </div>

              <div className="tm-sec">
                <div className="tm-lbl">{t('editor.clearance')}</div>
                {slider(
                  'yellow',
                  t('field.yellow'),
                  t('editor.yellowDesc', { min: plan.limits.yellow.min })
                )}
                {slider(
                  'allred',
                  t('field.allred'),
                  t('editor.allredDesc', { min: plan.limits.allred.min })
                )}
              </div>

              <div className="tm-sec">
                <div className="tm-lbl">{ai ? t('editor.limits') : t('editor.ranges')}</div>
                <div className="tm-rg head">
                  <span>{t('editor.colPhase')}</span>
                  <span>{t('editor.colShortest')}</span>
                  <span />
                  <span>{t('editor.colLongest')}</span>
                </div>
                {plan.phases.map((phase, idx) => {
                  const lo = `lo.${idx}` as FieldKey;
                  const hi = `hi.${idx}` as FieldKey;
                  const range = ai ? aiRanges[idx] : null;
                  const loValue = readField(draft, lo);
                  const hiValue = readField(draft, hi);
                  const inside = Math.max(loValue, range?.min ?? 0);
                  const outside = Math.min(hiValue, range?.max ?? 0);
                  return (
                    <div className={`tm-rg ${ai ? 'ai' : ''}`} key={phase.idx}>
                      <span>
                        {t('phase', { phase: idx + 1 })} · {phaseLabels[idx]}
                      </span>
                      <NumberBox
                        label={labels.full(lo)}
                        unit={t('unitSeconds')}
                        min={plan.limits.range.min}
                        max={plan.limits.range.max}
                        value={loValue}
                        bad={hasBad(lo)}
                        changed={loValue !== readField(base, lo)}
                        onChange={(next) => set(lo, next)}
                      />
                      <span className="dash">–</span>
                      <NumberBox
                        label={labels.full(hi)}
                        unit={t('unitSeconds')}
                        min={plan.limits.range.min}
                        max={plan.limits.range.max}
                        value={hiValue}
                        bad={hasBad(hi)}
                        changed={hiValue !== readField(base, hi)}
                        onChange={(next) => set(hi, next)}
                      />
                      {range && Number.isFinite(loValue) && Number.isFinite(hiValue) && (
                        <>
                          <div
                            className="tm-rviz"
                            title={t('editor.aiViz', {
                              from: loValue,
                              to: hiValue,
                              aiFrom: range.min,
                              aiTo: range.max,
                            })}
                          >
                            <span
                              className="lim"
                              style={{
                                left: `${scale(loValue)}%`,
                                width: `${Math.max(0, scale(hiValue) - scale(loValue))}%`,
                              }}
                            />
                            <span
                              className="aib"
                              style={{
                                left: `${scale(inside)}%`,
                                width: `${Math.max(0, scale(outside) - scale(inside))}%`,
                              }}
                            />
                          </div>
                          <span className="tm-ainow">
                            {t('editor.aiNow', { from: range.min, to: range.max })}
                          </span>
                        </>
                      )}
                      {['lo', 'hi', 'ai'].flatMap((prefix) => messages(`${prefix}.${idx}`))}
                    </div>
                  );
                })}
                <div className="tm-hint">
                  {ai
                    ? t('editor.limitHint', {
                        min: plan.limits.range.min,
                        max: plan.limits.range.max,
                      })
                    : t('editor.rangeHint', {
                        min: plan.limits.range.min,
                        max: plan.limits.range.max,
                      })}
                </div>
              </div>

              <div className="tm-sec">
                <div className="tm-lbl">{t('editor.impact')}</div>
                <div className="tm-impact">
                  <div>
                    <span>{t('editor.impactCycle')}</span>
                    <b>{seconds(draftEst.cycle)}</b>
                    {delta(figureDelta(baseEst.cycle, draftEst.cycle))}
                  </div>
                  <div>
                    <span>{t('editor.impactWait')}</span>
                    <b>{wait(draftEst.wait)}</b>
                    {delta(waitDelta(baseEst.wait, draftEst.wait))}
                  </div>
                  <div>
                    <span>{t('editor.impactLoad')}</span>
                    <b>{percent(draftEst.worst.load)}</b>
                    {delta(figureDelta(baseEst.worst.load, draftEst.worst.load))}
                  </div>
                </div>
                {messages('cycle')}
                <div className="tm-loads">
                  {draftEst.phases.map((phase) => {
                    const earlier: Estimate['phases'][number] | undefined =
                      baseEst.phases[phase.idx];
                    return (
                      <div className="tm-load" key={phase.idx}>
                        <span>
                          {t('phase', { phase: phase.idx + 1 })} · {phase.green}
                          {t('unitSeconds')}
                        </span>
                        <div
                          className="track"
                          title={t('editor.loadTitle', {
                            arriving: Math.round(phase.load * phase.capacity),
                            capacity: Math.round(phase.capacity),
                          })}
                        >
                          <i
                            style={{
                              width: `${Math.min(100, (phase.load / maxLoad) * 100)}%`,
                              background:
                                phase.load >= 1
                                  ? 'var(--pink-2)'
                                  : phase.load > 0.85
                                    ? '#f2c14b'
                                    : 'var(--mint-2)',
                            }}
                          />
                          <span
                            className="lim"
                            style={{ left: `${(1 / maxLoad) * 100}%` }}
                            title={t('editor.capacity')}
                          />
                        </div>
                        <span
                          className="v"
                          title={t('editor.loadBefore', { load: percent(earlier?.load ?? 0) })}
                        >
                          {percent(phase.load)}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="tm-hint">{t('editor.loadHint')}</div>
              </div>

              <div className="tm-sec">
                <div className="tm-lbl">{t('editor.simTitle')}</div>
                {sim.state === 'idle' && (
                  <div>
                    <button
                      type="button"
                      className="btn"
                      disabled={changed.length === 0 || blocked}
                      onClick={() => void runSim()}
                    >
                      {t('editor.simRun')}
                    </button>{' '}
                    <span className="tm-hint">
                      {changed.length === 0 ? t('editor.simNoChange') : t('editor.simHint')}
                    </span>
                  </div>
                )}
                {sim.state === 'running' && (
                  <>
                    <div className="tm-prog">
                      <i />
                    </div>
                    <div className="tm-hint">{t('editor.simRunning')}</div>
                  </>
                )}
                {sim.state === 'done' && (
                  <div className="tm-simres">
                    <div>
                      <b>{t('editor.simResult')}</b>{' '}
                      <span className="tm-hint">{t('editor.simMeta')}</span>
                    </div>
                    <div className="tm-ab">
                      <span>{t('editor.simCurrent')}</span>
                      <i style={{ width: '100%', background: 'var(--ink-3)' }} />
                      <span>{tenths(sim.result.currentWait)}</span>
                    </div>
                    <div className="tm-ab">
                      <span>{t('editor.simDraft')}</span>
                      <i
                        style={{
                          width: `${Math.min(100, (sim.result.draftWait / Math.max(sim.result.currentWait, 0.1)) * 100)}%`,
                          background: 'var(--mint-2)',
                        }}
                      />
                      <span>{tenths(sim.result.draftWait)}</span>
                    </div>
                    <div
                      className="tm-simsum"
                      style={{
                        color:
                          sim.result.draftWait < sim.result.currentWait
                            ? 'var(--good-ink)'
                            : 'var(--hot-ink)',
                      }}
                    >
                      {t('editor.simWait', { change: signed(simChange) })}
                    </div>
                    <div className="tm-hint">{t('editor.simSaved')}</div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="tm-dfoot">
          {review ? (
            <>
              <button type="button" className="btn ghost" onClick={() => setReview(false)}>
                {t('editor.back')}
              </button>
              <span className="sp" />
              <button
                type="button"
                className="btn solid"
                disabled={busy}
                onClick={() => void apply()}
              >
                {busy ? t('editor.applying') : t('editor.apply')}
              </button>
            </>
          ) : (
            <>
              <span className="tm-hint">
                {changed.length === 0
                  ? t('editor.noChanges')
                  : t('editor.changes', { count: changed.length })}
                {blocked ? ` · ${t('editor.fixFields')}` : ''}
              </span>
              <span className="sp" />
              <button
                type="button"
                className="btn ghost"
                disabled={changed.length === 0}
                onClick={reset}
              >
                {t('editor.reset')}
              </button>
              <button
                type="button"
                className="btn solid"
                disabled={changed.length === 0 || blocked}
                onClick={() => setReview(true)}
              >
                {t('editor.review')}
              </button>
            </>
          )}
        </div>
      </aside>
    </>
  );
}
