'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import { useServerText } from '@/lib/i18n/serverText';
import { fmtTimeShort } from '@/lib/format';
import type { ApiTimingPlan, ApiTimingSuggestion } from '@/lib/api/types';
import type { Mode } from '@/lib/sim/types';
import { estimate, waitText } from '@/lib/timing/estimate';
import { changedFields, readField, valuesFromApi, valuesFromPlan } from '@/lib/timing/plan';
import { usePhaseLabels } from '@/lib/junction/usePhaseLabels';
import { useFieldLabels } from './labels';

interface TimingPlanCardProps {
  junctionId: string;
  code: string;
  mode: Mode;
  plan: ApiTimingPlan | null;
  suggest: ApiTimingSuggestion | null;
  loading: boolean;
  error: string | null;
  /** Opens the editor that sits beside this card. */
  onEdit?: () => void;
  /** Where the editor lives, when it is on a page of its own. */
  editHref?: string;
  /** Re-reads the plan after one of this card's own actions changed it. */
  onChanged: () => void;
  notify: (message: string) => void;
}

/**
 * The timing plan at a junction: what each phase gets, what the plan is doing
 * to the traffic in the mode the junction is in, what a maintainer changed and
 * what the AI is asking for. Whoever may edit opens the editor from here.
 */
export function TimingPlanCard({
  junctionId,
  code,
  mode,
  plan,
  suggest,
  loading,
  error,
  onEdit,
  editHref,
  onChanged,
  notify,
}: TimingPlanCardProps) {
  const t = useTranslations('timing');
  const format = useFormatter();
  const serverText = useServerText();
  const { api, session } = useSession();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const ai = mode === 'ai';
  const phaseLabels = usePhaseLabels(plan);
  const labels = useFieldLabels(phaseLabels, ai);
  const values = useMemo(() => (plan ? valuesFromPlan(plan) : null), [plan]);
  const moves = useMemo(() => suggest?.phases.map((phase) => phase.moves) ?? [], [suggest]);
  const est = useMemo(() => (values ? estimate(values, moves) : null), [values, moves]);

  const percent = (share: number) =>
    format.number(share, { style: 'percent', maximumFractionDigits: 0 });
  const seconds = (value: number) => `${format.number(value)} ${t('unitSeconds')}`;
  const wait = () => {
    const shown = waitText(est?.wait ?? 0);
    if (shown.kind === 'over') return t('editor.overCapacity');
    if (shown.kind === 'near') return t('editor.nearCapacity');
    return seconds(shown.seconds);
  };

  async function act(action: () => Promise<unknown>, done: () => void) {
    setBusy(true);
    setActionError(null);
    try {
      await action();
      onChanged();
      done();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : null);
    } finally {
      setBusy(false);
    }
  }

  if (!plan || !values || !est) {
    return (
      <section className="panel tm" aria-label={t('plan.title')}>
        <div className="panel-h">
          <span className="t">{t('plan.title')}</span>
        </div>
        <div className="panel-b">
          <p className="tm-hint">
            {error ?? (loading ? t('plan.loading') : t('plan.unavailable'))}
          </p>
        </div>
      </section>
    );
  }

  const notice = plan.notice;
  const widen = plan.widenRequest;
  const widened = widen ? plan.phases[widen.idx] : undefined;
  const previous = notice ? valuesFromApi(notice.previous) : null;
  const savedAt = plan.updatedAt ? fmtTimeShort(plan.updatedAt) : null;
  const isAdmin = session?.user.role === 'ADMIN';

  return (
    <section className="panel tm" aria-label={t('plan.title')}>
      <div className="panel-h">
        <span className="t">{t('plan.title')}</span>
        {savedAt && (
          <span className="r">
            {plan.updatedBy
              ? t('plan.savedBy', { when: savedAt, who: plan.updatedBy })
              : t('plan.saved', { when: savedAt })}
          </span>
        )}
      </div>

      <div className="panel-b">
        <div className="tm-table">
          <div className="ph">
            <span />
            <span>{t('plan.colPhase')}</span>
            <span>{t('plan.colGreen')}</span>
            <span>{ai ? t('plan.colLimits') : t('plan.colRange')}</span>
            <span>{t('plan.colLoad')}</span>
          </div>
          {plan.phases.map((phase, idx) => {
            const load = est.phases[idx]?.load ?? 0;
            const aiRange =
              phase.aiMinGreen !== null && phase.aiMaxGreen !== null
                ? { from: phase.aiMinGreen, to: phase.aiMaxGreen }
                : null;
            return (
              <div key={phase.idx}>
                <span className="pn">{t('phase', { phase: phase.idx + 1 })}</span>
                <span>{phaseLabels[idx]}</span>
                <b className={mode === 'fixed' ? undefined : 'dim'}>{seconds(phase.green)}</b>
                <span className="rng">
                  <b className={mode === 'fixed' ? 'dim' : undefined}>
                    {format.number(phase.minGreen)}–{format.number(phase.maxGreen)}{' '}
                    {t('unitSeconds')}
                  </b>
                  {ai && phase.effective === null && (
                    <small className="warn">{t('plan.aiOutsideBounds')}</small>
                  )}
                  {ai && phase.effective !== null && aiRange && (
                    <small>{t('plan.aiNow', { from: aiRange.from, to: aiRange.to })}</small>
                  )}
                </span>
                <span className="ld" style={{ color: load >= 1 ? 'var(--hot-ink)' : undefined }}>
                  {percent(load)}
                </span>
              </div>
            );
          })}
        </div>

        <div className="tm-plan">
          <div>
            <span>{t('plan.yellowAllred')}</span>
            <b>
              {format.number(plan.yellow)} · {format.number(plan.allred)} {t('unitSeconds')}
            </b>
          </div>
          <div>
            <span>{t('plan.cycle')}</span>
            <b>{seconds(est.cycle)}</b>
          </div>
          <div>
            <span>{t('plan.wait')}</span>
            <b style={{ color: est.wait > 180 ? 'var(--hot-ink)' : undefined }}>{wait()}</b>
          </div>
        </div>

        <div className={`tm-uses ${mode === 'fixed' ? '' : 'adapt'}`}>
          <b>
            {mode === 'fixed'
              ? t('plan.noteFixedLead', { code })
              : mode === 'manual'
                ? t('plan.noteManualLead', { code })
                : ai
                  ? t('plan.noteAiLead', { code })
                  : t('plan.noteAdaptiveLead', { code })}
          </b>{' '}
          {mode === 'fixed'
            ? t('plan.noteFixed')
            : mode === 'manual'
              ? t('plan.noteManual')
              : ai
                ? t('plan.noteAi')
                : t('plan.noteAdaptive')}
        </div>

        {actionError && (
          <p className="tm-msg bad" role="status">
            {actionError}
          </p>
        )}

        {notice && previous && (
          <div className="tm-notice" role="status">
            <div className="tm-row">
              <b>
                {notice.via?.startsWith('suggestion:')
                  ? t('notice.approved', { name: notice.actor ?? t('notice.someone') })
                  : t('notice.changed', { name: notice.actor ?? t('notice.someone') })}
              </b>
              <span className="tm-hint">{t('notice.by', { when: fmtTimeShort(notice.at) })}</span>
            </div>
            <div className="tm-diff">
              {changedFields(previous, values).map((key) => (
                <div className="tm-drow" key={key}>
                  <span>{labels.full(key)}</span>
                  <span className="a">{seconds(readField(previous, key))}</span>
                  <span className="arr">→</span>
                  <span className="b">{seconds(readField(values, key))}</span>
                </div>
              ))}
            </div>
            {notice.reason && <div className="tm-hint">“{notice.reason}”</div>}
            <div className="tm-row">
              <button
                type="button"
                className="btn ghost"
                disabled={busy}
                onClick={() =>
                  void act(
                    () => api.undoTiming(junctionId),
                    () =>
                      notify(t('notice.restored', { name: notice.actor ?? t('notice.someone') }))
                  )
                }
              >
                {t('notice.undo')}
              </button>
              <button
                type="button"
                className="btn ghost"
                disabled={busy}
                onClick={() =>
                  void act(
                    () => api.closeIncident(notice.id),
                    () => notify(t('notice.markedSeen'))
                  )
                }
              >
                {t('notice.seen')}
              </button>
              <span className="tm-hint">{t('notice.inbox')}</span>
            </div>
          </div>
        )}

        {widen && widened && (
          <div className="tm-aireq" role="status">
            <div className="tm-row">
              <b>{t('widen.title')}</b>
              <span className="tm-hint">{t('widen.cannot')}</span>
            </div>
            <div className="tm-drow">
              <span>{labels.full(`hi.${widen.idx}`)}</span>
              <span className="a">{seconds(widened.maxGreen)}</span>
              <span className="arr">→</span>
              <span className="b">{seconds(widen.to)}</span>
            </div>
            <div className="tm-hint">
              {(widen.whyI18n.length > 0 ? widen.whyI18n.map(serverText) : widen.why).join(' ')}
            </div>
            {widen.test && (
              <div className="tm-hint">
                {t('widen.tested', {
                  change: format.number(widen.test.changePct / 100, {
                    style: 'percent',
                    maximumFractionDigits: 0,
                    signDisplay: 'exceptZero',
                  }),
                  seconds: widen.to,
                })}
              </div>
            )}
            <div className="tm-row">
              <button
                type="button"
                className="btn solid"
                disabled={busy}
                onClick={() =>
                  void act(
                    () => api.approveSuggestion(widen.id),
                    () =>
                      notify(
                        isAdmin
                          ? t('widen.widened', { phase: widen.idx + 1, seconds: widen.to })
                          : t('widen.widenedNotified')
                      )
                  )
                }
              >
                {t('widen.widen', { seconds: widen.to })}
              </button>
              <button
                type="button"
                className="btn ghost"
                disabled={busy}
                onClick={() =>
                  void act(
                    () =>
                      api.rejectSuggestion(
                        widen.id,
                        t('widen.keptReason', { seconds: widened.maxGreen })
                      ),
                    () => notify(t('widen.declined'))
                  )
                }
              >
                {t('widen.keep', { seconds: widened.maxGreen })}
              </button>
            </div>
          </div>
        )}

        <div className="tm-editrow">
          {plan.canEdit ? (
            <>
              {editHref ? (
                <Link className="btn solid" href={editHref}>
                  {t('plan.edit')}
                </Link>
              ) : (
                <button type="button" className="btn solid" onClick={onEdit}>
                  {t('plan.edit')}
                </button>
              )}
              <span className="tm-hint">
                {isAdmin ? t('plan.editHintAdmin') : t('plan.editHintMaintainer')}
              </span>
            </>
          ) : (
            <div className="tm-readonly">{t('plan.readOnly')}</div>
          )}
        </div>
      </div>
    </section>
  );
}
