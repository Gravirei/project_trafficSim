'use client';

import { useTranslations } from 'next-intl';
import { fmtTimeShort } from '@/lib/format';
import type { ApiTimingHistoryRow } from '@/lib/api/types';
import type { Mode } from '@/lib/sim/types';
import { changedFields, readField, valuesFromApi } from '@/lib/timing/plan';
import { useFieldLabels } from './labels';

interface TimingHistoryCardProps {
  history: ApiTimingHistoryRow[];
  canEdit: boolean;
  mode: Mode;
  /** The phases as the reader knows them, so a row can say which phase moved. */
  phaseLabels: string[];
  /** Opens the editor with the plan a change replaced, for review. */
  onUndo?: (row: ApiTimingHistoryRow) => void;
}

/**
 * What changed this junction's plan, from the audit log. The newest plan
 * change can be taken back: it loads the plan it replaced into the editor,
 * where it is reviewed like any other draft.
 */
export function TimingHistoryCard({
  history,
  canEdit,
  mode,
  phaseLabels,
  onUndo,
}: TimingHistoryCardProps) {
  const t = useTranslations('timing');
  const tDesk = useTranslations('desk');
  const labels = useFieldLabels(phaseLabels, mode === 'ai');
  const modeName = (value: string | null) =>
    value ? tDesk(`mode.${value as Mode}`) : t('history.unknown');

  // The newest plan change whose earlier plan is still on record.
  const undoable = history.find((row) => row.kind === 'plan' && row.plan?.before);

  const describe = (row: ApiTimingHistoryRow): string => {
    if (row.kind === 'mode') {
      return t('history.mode', {
        from: modeName(row.mode?.before ?? null),
        to: modeName(row.mode?.after ?? null),
      });
    }
    if (!row.plan?.before || !row.plan.after) return t('history.plan');
    const before = valuesFromApi(row.plan.before);
    const after = valuesFromApi(row.plan.after);
    const changes = changedFields(before, after)
      .map((key) => `${labels.full(key)} ${readField(before, key)} → ${readField(after, key)}`)
      .join('; ');
    return changes === '' ? t('history.plan') : t('history.planChanges', { changes });
  };

  return (
    <section className="panel tm" aria-label={t('history.title')}>
      <div className="panel-h">
        <span className="t">{t('history.title')}</span>
        <span className="r">{t('history.source')}</span>
      </div>
      <div className="panel-b">
        {history.length === 0 ? (
          <p className="tm-hint">{t('history.empty')}</p>
        ) : (
          <div className="tm-hist">
            {history.map((row) => (
              <div key={row.id}>
                <span className="t">{fmtTimeShort(row.at)}</span>
                <span>
                  {describe(row)}
                  {row.reason && <span className="tm-hint"> — “{row.reason}”</span>}
                  {row.actor && <span className="tm-hint"> · {row.actor}</span>}
                </span>
                {canEdit && onUndo && row === undoable ? (
                  <button type="button" className="tm-linkbtn" onClick={() => onUndo(row)}>
                    {t('history.undo')}
                  </button>
                ) : (
                  <span />
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
