'use client';

import { useMemo, useState } from 'react';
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

function contextLabel(tokens: number | null | undefined): string {
  if (tokens === null || tokens === undefined) return '—';
  if (tokens >= 1_000_000) return `${Math.round(tokens / 1_000_000)}M`;
  return `${Math.round(tokens / 1000)}k`;
}

function priceLabel(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  if (value === 0) return '$0';
  if (value < 0.01) return `$${value.toFixed(4)}`;
  if (value < 1) return `$${value.toFixed(3)}`;
  return `$${value.toFixed(2)}`;
}

/** What a row says about cost: the provider's price, or the entered list price. */
function costLabel(model: ApiAiModel, meta?: ApiAiModelMeta): string {
  if (model.priceInPerM !== null && model.priceOutPerM !== null) {
    if (model.local) return 'local';
    if (model.priceVaries) return 'price varies';
    if (model.free) return 'free';
    return `${priceLabel(model.priceInPerM)} in · ${priceLabel(model.priceOutPerM)} out`;
  }
  if (meta?.price) {
    return `list price ${priceLabel(meta.price.inputPerM)} in · ${priceLabel(meta.price.outputPerM)} out`;
  }
  return 'no price';
}

/** The context window: the provider's, or the one the operator entered. */
function contextOf(model: ApiAiModel, meta?: ApiAiModelMeta): number | null {
  return model.contextLength ?? meta?.contextLength ?? null;
}

function minutesAgo(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes === 1) return '1 min ago';
  return `${minutes} min ago`;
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
          placeholder="Search models by name or id…"
          aria-label="Search models"
          disabled={disabled}
        />
        <select
          value={sort}
          onChange={(event) => setSort(event.target.value as Sort)}
          aria-label="Sort models"
          disabled={disabled}
        >
          <option value="price">Price: low to high</option>
          <option value="context">Context: largest first</option>
          <option value="name">Name</option>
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
          Tool calling
        </button>
        <button
          type="button"
          className="mp-chip"
          aria-pressed={freeOnly}
          onClick={() => setFreeOnly(!freeOnly)}
          disabled={disabled}
        >
          Free
        </button>
        <button
          type="button"
          className="mp-chip"
          aria-pressed={jsonOnly}
          onClick={() => setJsonOnly(!jsonOnly)}
          disabled={disabled}
        >
          Structured output
        </button>
        <span className="mp-count">
          {matches.length} of {models.length}
        </span>
      </div>

      <div className="mp-list" role="listbox" aria-label="Models">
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
              {chosen ? costLabel(chosen, chosenMeta) : 'not in the list'}
            </span>
            <span className="mp-ctx">
              {chosen ? contextLabel(contextOf(chosen, chosenMeta)) : '—'}
            </span>
            <span className="mp-badges">
              {chosen?.tools && <i className="mp-badge">tools</i>}
              {chosen?.structuredOutput && <i className="mp-badge">JSON</i>}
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
            <span className="mp-cost">{costLabel(model, modelMeta[model.id])}</span>
            <span className="mp-ctx">{contextLabel(contextOf(model, modelMeta[model.id]))}</span>
            <span className="mp-badges">
              {model.tools && <i className="mp-badge">tools</i>}
              {model.structuredOutput && <i className="mp-badge">JSON</i>}
            </span>
          </button>
        ))}

        {matches.length === 0 && (
          <div className="mp-empty">
            {loading ? 'Loading the provider’s models…' : 'No model matches those filters.'}
          </div>
        )}
      </div>

      {hidden > 0 && <div className="mp-more">{hidden} more — refine the search</div>}

      {canUseTyped && (
        <button type="button" className="btn ghost mp-use" onClick={() => onChange(search.trim())}>
          Use “{search.trim()}”
        </button>
      )}

      <div className="mp-foot">
        <button
          type="button"
          className="linkbtn"
          onClick={onRefresh}
          disabled={loading || disabled}
        >
          {loading ? 'Refreshing…' : 'Refresh list'}
        </button>
        <span className="hint">
          {fetchedAt ? `updated ${minutesAgo(fetchedAt)}` : 'not fetched yet'}
          {stale ? ' · showing the last good list' : ''}
        </span>
      </div>

      {error && <div className="hint mp-error">{error}</div>}

      {chosen && !chosen.tools && !modelMeta[value]?.price && (
        <div className="hint mp-warn">
          The assistant will run in simple mode (no live data lookups).
        </div>
      )}
    </div>
  );
}
