'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { ApiAiModel, ApiAiModelMeta } from '@/lib/api/types';

/**
 * What an operator knows about a model the provider does not describe.
 *
 * A Custom provider's catalogue answers with ids and nothing else, so the
 * context window and the list price have to be entered here — otherwise every
 * call is costed at a guess and a long conversation is cut off without warning.
 * The fields are prefilled from the provider's catalogue whenever it has them.
 */

interface ModelDetailsProps {
  modelId: string;
  meta: ApiAiModelMeta | undefined;
  /** The provider's own entry for this model, when it has one. */
  catalogue: ApiAiModel | null;
  onChange: (meta: ApiAiModelMeta | null) => void;
  disabled?: boolean;
}

/** "01:00-04:00, 06:00-10:00" <-> [["01:00","04:00"],["06:00","10:00"]] */
function windowsToText(windows: Array<[string, string]> | undefined): string {
  return (windows ?? []).map(([from, to]) => `${from}-${to}`).join(', ');
}

function textToWindows(text: string): Array<[string, string]> {
  return text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [from, to] = part.split('-').map((side) => side.trim());
      return [from ?? '', to ?? ''] as [string, string];
    })
    .filter(([from, to]) => /^\d{2}:\d{2}$/.test(from) && /^\d{2}:\d{2}$/.test(to));
}

function numberOrEmpty(value: number | undefined): string {
  return value === undefined ? '' : String(value);
}

function parseNumber(value: string): number | undefined {
  if (value.trim() === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

export function ModelDetails({ modelId, meta, catalogue, onChange, disabled }: ModelDetailsProps) {
  const t = useTranslations('aiControl');
  const [contextLength, setContextLength] = useState('');
  const [maxOutput, setMaxOutput] = useState('');
  const [inputPerM, setInputPerM] = useState('');
  const [cachedInputPerM, setCachedInputPerM] = useState('');
  const [outputPerM, setOutputPerM] = useState('');
  const [offPeak, setOffPeak] = useState(false);
  const [factor, setFactor] = useState('0.5');
  const [windows, setWindows] = useState('');
  const [weekdaysOnly, setWeekdaysOnly] = useState(false);
  const [source, setSource] = useState('');

  // Refill when the model changes, from what is saved and from the catalogue.
  useEffect(() => {
    setContextLength(numberOrEmpty(meta?.contextLength ?? catalogue?.contextLength ?? undefined));
    setMaxOutput(numberOrEmpty(meta?.maxOutput));
    setInputPerM(numberOrEmpty(meta?.price?.inputPerM ?? catalogue?.priceInPerM ?? undefined));
    setCachedInputPerM(numberOrEmpty(meta?.price?.cachedInputPerM));
    setOutputPerM(numberOrEmpty(meta?.price?.outputPerM ?? catalogue?.priceOutPerM ?? undefined));
    setOffPeak(Boolean(meta?.price?.offPeak));
    setFactor(String(meta?.price?.offPeak?.factor ?? 0.5));
    setWindows(windowsToText(meta?.price?.offPeak?.windowsUtc));
    setWeekdaysOnly(meta?.price?.offPeak?.weekdaysOnly ?? false);
    setSource(meta?.source ?? '');
    // Only when the model changes: the fields are the operator's to edit after.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelId]);

  const emit = (
    next: Partial<{
      contextLength: string;
      maxOutput: string;
      inputPerM: string;
      cachedInputPerM: string;
      outputPerM: string;
      offPeak: boolean;
      factor: string;
      windows: string;
      weekdaysOnly: boolean;
      source: string;
    }>
  ) => {
    const values = {
      contextLength,
      maxOutput,
      inputPerM,
      cachedInputPerM,
      outputPerM,
      offPeak,
      factor,
      windows,
      weekdaysOnly,
      source,
      ...next,
    };

    const price =
      parseNumber(values.inputPerM) !== undefined && parseNumber(values.outputPerM) !== undefined
        ? {
            inputPerM: parseNumber(values.inputPerM)!,
            outputPerM: parseNumber(values.outputPerM)!,
            ...(parseNumber(values.cachedInputPerM) !== undefined
              ? { cachedInputPerM: parseNumber(values.cachedInputPerM)! }
              : {}),
            ...(values.offPeak
              ? {
                  offPeak: {
                    factor: parseNumber(values.factor) ?? 1,
                    windowsUtc: textToWindows(values.windows),
                    weekdaysOnly: values.weekdaysOnly,
                  },
                }
              : {}),
          }
        : undefined;

    const built: ApiAiModelMeta = {
      ...(parseNumber(values.contextLength) !== undefined
        ? { contextLength: parseNumber(values.contextLength)! }
        : {}),
      ...(parseNumber(values.maxOutput) !== undefined
        ? { maxOutput: parseNumber(values.maxOutput)! }
        : {}),
      ...(price ? { price } : {}),
      ...(values.source.trim() !== '' ? { source: values.source.trim() } : {}),
    };

    onChange(Object.keys(built).length > 0 ? built : null);
  };

  return (
    <div className="md">
      <div className="lbl">{t('details.title')}</div>
      <p className="hint">{t('details.lead', { modelId })}</p>

      <div className="md-grid">
        <label className="fld">
          <span className="lbl">{t('details.contextLength')}</span>
          <input
            value={contextLength}
            onChange={(event) => {
              setContextLength(event.target.value);
              emit({ contextLength: event.target.value });
            }}
            placeholder="128000"
            disabled={disabled}
          />
        </label>
        <label className="fld">
          <span className="lbl">{t('details.maxOutput')}</span>
          <input
            value={maxOutput}
            onChange={(event) => {
              setMaxOutput(event.target.value);
              emit({ maxOutput: event.target.value });
            }}
            placeholder="8192"
            disabled={disabled}
          />
        </label>
      </div>

      <div className="md-grid three">
        <label className="fld">
          <span className="lbl">{t('details.inputPerM')}</span>
          <input
            value={inputPerM}
            onChange={(event) => {
              setInputPerM(event.target.value);
              emit({ inputPerM: event.target.value });
            }}
            placeholder="0.30"
            disabled={disabled}
          />
        </label>
        <label className="fld">
          <span className="lbl">{t('details.cachedInputPerM')}</span>
          <input
            value={cachedInputPerM}
            onChange={(event) => {
              setCachedInputPerM(event.target.value);
              emit({ cachedInputPerM: event.target.value });
            }}
            placeholder="0.006"
            disabled={disabled}
          />
        </label>
        <label className="fld">
          <span className="lbl">{t('details.outputPerM')}</span>
          <input
            value={outputPerM}
            onChange={(event) => {
              setOutputPerM(event.target.value);
              emit({ outputPerM: event.target.value });
            }}
            placeholder="1.20"
            disabled={disabled}
          />
        </label>
      </div>

      <label className="md-check">
        <input
          type="checkbox"
          checked={offPeak}
          onChange={(event) => {
            setOffPeak(event.target.checked);
            emit({ offPeak: event.target.checked });
          }}
          disabled={disabled}
        />
        <span>{t('details.offPeak')}</span>
      </label>

      {offPeak && (
        <div className="md-grid three">
          <label className="fld">
            <span className="lbl">{t('details.factor')}</span>
            <input
              value={factor}
              onChange={(event) => {
                setFactor(event.target.value);
                emit({ factor: event.target.value });
              }}
              placeholder="0.5"
              disabled={disabled}
            />
          </label>
          <label className="fld">
            <span className="lbl">{t('details.windows')}</span>
            <input
              value={windows}
              onChange={(event) => {
                setWindows(event.target.value);
                emit({ windows: event.target.value });
              }}
              placeholder="01:00-04:00, 06:00-10:00"
              disabled={disabled}
            />
          </label>
          <label className="md-check">
            <input
              type="checkbox"
              checked={weekdaysOnly}
              onChange={(event) => {
                setWeekdaysOnly(event.target.checked);
                emit({ weekdaysOnly: event.target.checked });
              }}
              disabled={disabled}
            />
            <span>{t('details.weekdaysOnly')}</span>
          </label>
        </div>
      )}

      <label className="fld">
        <span className="lbl">{t('details.source')}</span>
        <input
          value={source}
          onChange={(event) => {
            setSource(event.target.value);
            emit({ source: event.target.value });
          }}
          placeholder={t('details.sourcePlaceholder')}
          disabled={disabled}
        />
      </label>
    </div>
  );
}
