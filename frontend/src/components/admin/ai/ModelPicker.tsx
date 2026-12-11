'use client';

import { useMemo, useState } from 'react';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import type { ApiAiModel, ApiAiModelMeta } from '@/lib/api/types';

/**
 * The model picker: the provider's own catalogue, searchable and filtered.
 *
 * The list comes from the provider rather than a hard-coded set, so a model
 * that exists today is offered today. Only the first hundred matches are drawn;
 * the rest are a line that says how many there are, because a list of 474 rows
 * is not a control.
 */

const MAX_ROWS = 100;

type Sort = 'price' | 'context' | 'name';

/** What `useFormatter()` hands over, and what `useTranslations()` hands over. */
type Format = ReturnType<typeof useFormatter>;
type Translate = (key: string, values?: Record<string, string | number>) => string;

function contextLabel(tokens: number | null | undefined, format: Format): string {
  if (tokens === null || tokens === undefined) return '—';
  return format.number(tokens, { notation: 'compact', maximumFractionDigits: 1 });
}

function priceLabel(value: number | null | undefined, format: Format): string {
  if (value === null || value === undefined) return '—';
  if (value === 0) {
    return format.number(0, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  }
  const digits = value < 0.01 ? 4 : value < 1 ? 3 : 2;
  return format.number(value, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** What a row says about cost: the provider's price, or the entered list price. */
function costLabel(
  model: ApiAiModel,
  meta: ApiAiModelMeta | undefined,
  t: Translate,
  format: Format
): string {
  if (model.priceInPerM !== null && model.priceOutPerM !== null) {
    if (model.local) return t('picker.cost.local');
    if (model.priceVaries) return t('picker.cost.varies');
    if (model.free) return t('picker.cost.free');
    return t('picker.cost.inOut', {
      input: priceLabel(model.priceInPerM, format),
      output: priceLabel(model.priceOutPerM, format),
    });
  }
  if (meta?.price) {
    return t('picker.cost.listInOut', {
      input: priceLabel(meta.price.inputPerM, format),
      output: priceLabel(meta.price.outputPerM, format),
    });
  }
  return t('picker.cost.none');
}

/** The context window: the provider's, or the one the operator entered. */
function contextOf(model: ApiAiModel, meta?: ApiAiModelMeta): number | null {
  return model.contextLength ?? meta?.contextLength ?? null;
}

interface ModelPickerProps {
  models: ApiAiModel[];
  /** What the operator entered, per model id. */
  modelMeta: Record<string, ApiAiModelMeta>;
  value: string;
  onChange: (id: string) => void;
  loading: boolean;
  error: string | null;
  stale: boolean;
  fetchedAt: string | null;
  onRefresh: () => void;
  disabled?: boolean;
}

export function ModelPicker({
  models,
  modelMeta,
  value,
  onChange,
  loading,
  error,
  stale,
  fetchedAt,
  onRefresh,
  disabled,
}: ModelPickerProps) {
  const t = useTranslations('aiControl');
  const format = useFormatter();
  const now = useNow();
  const [search, setSearch] = useState('');
  const [toolsOnly, setToolsOnly] = useState(true);
  const [freeOnly, setFreeOnly] = useState(false);
  const [jsonOnly, setJsonOnly] = useState(false);
  const [sort, setSort] = useState<Sort>('price');

  const chosen = models.find((model) => model.id === value) ?? null;
  const chosenMeta = modelMeta[value];
  const needle = search.trim().toLowerCase();

  const matches = useMemo(() => {
    const list = models.filter((model) => {
      if (toolsOnly && !model.tools) return false;
      if (freeOnly && !model.free) return false;
      if (jsonOnly && !model.structuredOutput) return false;
      if (needle && !`${model.id} ${model.name}`.toLowerCase().includes(needle)) return false;
      return true;
    });
    return list.sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name);
      if (sort === 'context') return (b.contextLength ?? 0) - (a.contextLength ?? 0);
      // Cheapest first, with the models that have no price at the end.
      const pa = a.priceInPerM ?? Number.MAX_SAFE_INTEGER;
      const pb = b.priceInPerM ?? Number.MAX_SAFE_INTEGER;
      return pa - pb || a.name.localeCompare(b.name);
    });
  }, [freeOnly, jsonOnly, models, needle, sort, toolsOnly]);

  const shown = matches.slice(0, MAX_ROWS);
  const hidden = matches.length - shown.length;
  const exact = models.some((model) => model.id === search.trim());
  const canUseTyped = search.trim() !== '' && !exact && search.trim() !== value;

  return (
    <div className="mp">
      <div className="mp-top">
        <input
          className="mp-search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t('picker.searchPlaceholder')}
          aria-label={t('picker.searchAriaLabel')}
          disabled={disabled}
        />
        <select
          value={sort}
          onChange={(event) => setSort(event.target.value as Sort)}
          aria-label={t('picker.sortAriaLabel')}
          disabled={disabled}
        >
          <option value="price">{t('picker.sortPrice')}</option>
          <option value="context">{t('picker.sortContext')}</option>
          <option value="name">{t('picker.sortName')}</option>
        </select>
      </div>

      <div className="mp-chips">
        <button
          type="button"
          className="mp-chip"
          aria-pressed={toolsOnly}
          onClick={() => setToolsOnly(!toolsOnly)}
          disabled={disabled}
        >
          {t('picker.chipTools')}
        </button>
        <button
          type="button"
          className="mp-chip"
          aria-pressed={freeOnly}
          onClick={() => setFreeOnly(!freeOnly)}
          disabled={disabled}
        >
          {t('picker.chipFree')}
        </button>
        <button
          type="button"
          className="mp-chip"
          aria-pressed={jsonOnly}
          onClick={() => setJsonOnly(!jsonOnly)}
          disabled={disabled}
        >
          {t('picker.chipJson')}
        </button>
        <span className="mp-count">
          {t('picker.count', { count: matches.length, total: models.length })}
        </span>
      </div>

      <div className="mp-list" role="listbox" aria-label={t('picker.listAriaLabel')}>
        {/* The saved model is always shown, even when the list no longer has it. */}
        {value !== '' && !shown.some((model) => model.id === value) && (
          <button
            type="button"
            className="mp-row sel"
            role="option"
            aria-selected
            onClick={() => onChange(value)}
          >
            <span className="mp-name" title={chosen?.name ?? value}>
              {chosen?.name ?? value}
            </span>
            <span className="mp-id" title={value}>
              {value}
            </span>
            <span className="mp-cost">
              {chosen ? costLabel(chosen, chosenMeta, t, format) : t('picker.notInList')}
            </span>
            <span className="mp-ctx">
              {chosen ? contextLabel(contextOf(chosen, chosenMeta), format) : '—'}
            </span>
            <span className="mp-badges">
              {chosen?.tools && <i className="mp-badge">{t('picker.badgeTools')}</i>}
              {chosen?.structuredOutput && <i className="mp-badge">{t('picker.badgeJson')}</i>}
            </span>
          </button>
        )}

        {shown.map((model) => (
          <button
            key={model.id}
            type="button"
            className={`mp-row${model.id === value ? ' sel' : ''}`}
            role="option"
            aria-selected={model.id === value}
            onClick={() => onChange(model.id)}
            disabled={disabled}
          >
            <span className="mp-name" title={model.name}>
              {model.name}
            </span>
            <span className="mp-id" title={model.id}>
              {model.id}
            </span>
            <span className="mp-cost">{costLabel(model, modelMeta[model.id], t, format)}</span>
            <span className="mp-ctx">
              {contextLabel(contextOf(model, modelMeta[model.id]), format)}
            </span>
            <span className="mp-badges">
              {model.tools && <i className="mp-badge">{t('picker.badgeTools')}</i>}
              {model.structuredOutput && <i className="mp-badge">{t('picker.badgeJson')}</i>}
            </span>
          </button>
        ))}

        {matches.length === 0 && (
          <div className="mp-empty">{loading ? t('picker.loading') : t('picker.noMatch')}</div>
        )}
      </div>

      {hidden > 0 && <div className="mp-more">{t('picker.more', { count: hidden })}</div>}

      {canUseTyped && (
        <button type="button" className="btn ghost mp-use" onClick={() => onChange(search.trim())}>
          {t('picker.useTyped', { value: search.trim() })}
        </button>
      )}

      <div className="mp-foot">
        <button
          type="button"
          className="linkbtn"
          onClick={onRefresh}
          disabled={loading || disabled}
        >
          {loading ? t('picker.refreshing') : t('picker.refresh')}
        </button>
        <span className="hint">
          {fetchedAt
            ? t('picker.updated', { time: format.relativeTime(new Date(fetchedAt), now) })
            : t('picker.notFetched')}
          {stale ? ` · ${t('picker.stale')}` : ''}
        </span>
      </div>

      {error && <div className="hint mp-error">{error}</div>}

      {chosen && !chosen.tools && !modelMeta[value]?.price && (
        <div className="hint mp-warn">{t('picker.simpleMode')}</div>
      )}
    </div>
  );
}
