'use client';

import { useCallback, useMemo } from 'react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import type { ChartConfiguration } from 'chart.js';
import { ChartCanvas } from '@/components/charts/ChartCanvas';
import { MODE_COLORS, alpha } from '@/components/charts/theme';
import { BotFace } from '@/components/agent/BotFace';
import { useAgent } from '@/components/agent/AgentContext';
import type {
  ApiAiConfigChange,
  ApiAiPerformance,
  ApiAiPolicy,
  ApiAiProvider,
  ApiAiTestResult,
  ApiAutonomy,
  ApiInboxCounts,
  ApiJunction,
  ApiJunctionStat,
} from '@/lib/api/types';
import { ModelPicker } from './ModelPicker';
import { ModelDetails } from './ModelDetails';
import { ACTIONS, CAPABILITIES, LEVELS, PRIVACY, PROVIDERS, type AiDraft } from './types';
import type { ApiAiCatalogue, ApiAiModelMeta } from '@/lib/api/types';

/**
 * The eight tabs of AI control. Each one is a single column; the state and the
 * save bar live in AiControlView.
 */

export interface PaneProps {
  draft: AiDraft;
  /** The last saved state, so a pane can show what a change is measured against. */
  saved: AiDraft;
  patch: (change: Partial<AiDraft>) => void;
  busy: boolean;
  go: (tab: string) => void;
}

/* ------------------------------------------------------------------ shared */

/** What `useFormatter()` and `useTranslations()` hand over. */
type Format = ReturnType<typeof useFormatter>;
type Translate = (key: string, values?: Record<string, string | number>) => string;

const TIME_ZONE = 'Asia/Dhaka';

/** Money with cents: the spend figures. */
function money(format: Format, value: number): string {
  return format.number(value, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** Money without forced cents: a cap of 25 reads "$25", not "$25.00". */
function moneyShort(format: Format, value: number): string {
  return format.number(value, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

function seconds(format: Format, value: number): string {
  return format.number(value, {
    style: 'unit',
    unit: 'second',
    unitDisplay: 'short',
    maximumFractionDigits: 1,
  });
}

function minutes(format: Format, value: number): string {
  return format.number(value, { style: 'unit', unit: 'minute', unitDisplay: 'short' });
}

function millis(format: Format, value: number): string {
  return format.number(value, { style: 'unit', unit: 'millisecond', unitDisplay: 'short' });
}

/** A share of a whole, as a percentage: 0.35 reads "35%". */
function percent(format: Format, share: number): string {
  return format.number(share, { style: 'percent', maximumFractionDigits: 0 });
}

/** The clock time an emergency stop happened, in the network's own time zone. */
function clockTime(format: Format, iso: string): string {
  return format.dateTime(new Date(iso), {
    timeZone: TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/** A change-log instant: day and clock time, in the network's own time zone. */
function logTime(format: Format, iso: string): string {
  return format.dateTime(new Date(iso), {
    timeZone: TIME_ZONE,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/**
 * How today's spend should be labelled: a guess gets "≈", a list price the
 * operator entered gets "at list price", and a figure the provider reported gets
 * nothing.
 */
function spendQualifier(
  bySource: Record<string, number> | undefined
): 'approx' | 'listPrice' | null {
  if (!bySource) return null;
  // The label follows whichever known source most of today's spend came from.
  // Rows written before the source was recorded are 'unknown' and claim nothing.
  const known = Object.entries(bySource)
    .filter(([source, value]) => source !== 'unknown' && value > 0)
    .sort((a, b) => b[1] - a[1]);
  if (known.length === 0) return null;
  if (known[0][0] === 'estimate') return 'approx';
  if (known[0][0] === 'list_price') return 'listPrice';
  return null;
}

/** The qualifier that follows a spend figure, or nothing at all. */
function qualifierNote(qualifier: 'approx' | 'listPrice' | null, t: Translate): string | null {
  if (qualifier === 'listPrice') return ` · ${t('spend.listPrice')}`;
  return null;
}

function Slider({
  name,
  blurb,
  value,
  min,
  max,
  step = 1,
  format,
  onChange,
}: {
  name: string;
  blurb: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format: (value: number) => string;
  onChange: (value: number) => void;
}) {
  return (
    <div className="sl">
      <div>
        <div className="n">{name}</div>
        <div className="d">{blurb}</div>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={name}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="v">{format(value)}</span>
    </div>
  );
}

function Toggle({
  name,
  blurb,
  checked,
  locked,
  disabled,
  onChange,
}: {
  name: string;
  blurb: string;
  checked: boolean;
  locked?: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  const t = useTranslations('aiControl');
  return (
    <div className="tg">
      <div>
        <div className="n">
          {name}
          {locked && <span className="lock">{t('data.alwaysOn')}</span>}
        </div>
        <div className="d">{blurb}</div>
      </div>
      <button
        type="button"
        className="sw"
        role="switch"
        aria-checked={checked}
        aria-label={name}
        disabled={locked || disabled}
        onClick={() => onChange(!checked)}
      />
    </div>
  );
}

/* ---------------------------------------------------------------- overview */

export function OverviewPane({
  draft,
  saved,
  go,
  counts,
  performance,
  spend,
  spendBySource,
  stopped,
  onStop,
  busy,
}: PaneProps & {
  counts: ApiInboxCounts | null;
  performance: ApiAiPerformance | null;
  spend: { spent_usd: string; reviews: number };
  spendBySource: Record<string, number>;
  stopped: { at: string; reverted: number } | null;
  onStop: () => void;
}) {
  const t = useTranslations('aiControl');
  const format = useFormatter();
  const { ask } = useAgent();
  const off = draft.autonomy === 'off';
  const provider = PROVIDERS[draft.provider];
  const qualifier = spendQualifier(spendBySource);
  const spent = Number(spend.spent_usd);

  const aiCodes = useMemo(() => {
    if (!performance) return [];
    return performance.aiJunctions;
  }, [performance]);

  const build = useCallback(
    (colors: Parameters<Parameters<typeof ChartCanvas>[0]['build']>[0]): ChartConfiguration => ({
      type: 'line',
      data: {
        labels: (performance?.hours ?? []).map((hour) => clockTime(format, hour)),
        datasets: [
          {
            label: t('overview.chart.aiMode'),
            data: performance?.ai ?? [],
            borderColor: MODE_COLORS.ai,
            backgroundColor: alpha(MODE_COLORS.ai, 0.12),
            fill: true,
            tension: 0.35,
            pointRadius: 0,
            borderWidth: 2.5,
          },
          {
            label: t('overview.chart.adaptive'),
            data: performance?.adaptive ?? [],
            borderColor: MODE_COLORS.actuated,
            tension: 0.35,
            pointRadius: 0,
            borderWidth: 2,
            borderDash: [5, 4],
          },
        ],
      },
      options: {
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'top', align: 'end' } },
        scales: {
          x: { grid: { display: false } },
          y: {
            grid: { color: colors.rule2 },
            title: { display: true, text: t('overview.chart.yAxis') },
          },
        },
      },
    }),
    [format, performance, t]
  );

  const level = LEVELS.find((entry) => entry.key === draft.autonomy);

  const checklist: Array<{ state: 'ok' | 'todo'; nameKey: string; right: string; tab: string }> = [
    {
      state: 'ok',
      nameKey: 'overview.check.model',
      right: `${t(provider.nameKey)} · ${draft.model}`,
      tab: 'model',
    },
    {
      state: 'ok',
      nameKey: 'overview.check.autonomy',
      right: level ? t(level.nameKey) : draft.autonomy,
      tab: 'autonomy',
    },
    {
      state: 'ok',
      nameKey: 'overview.check.safety',
      right: t('overview.check.safetyRight', {
        min: seconds(format, draft.limits.minFloor),
        max: seconds(format, draft.limits.maxCeil),
        step: percent(format, draft.limits.stepPct / 100),
      }),
      tab: 'safety',
    },
    {
      state: 'todo',
      nameKey: 'overview.check.scope',
      right: t('overview.check.scopeRight', { count: draft.junctionScope.length, total: 28 }),
      tab: 'junctions',
    },
    {
      state: 'ok',
      nameKey: 'overview.check.budget',
      right: t('overview.check.budgetRight', { amount: moneyShort(format, draft.dailyCapUsd) }),
      tab: 'budget',
    },
  ];

  return (
    <>
      <div className="hero">
        <BotFace size={112} expression={off ? 'sleep' : 'neutral'} />
        <div>
          <h2>
            {stopped
              ? t('overview.stopped')
              : off
                ? t('overview.off')
                : t('overview.on', {
                    mode: t(draft.autonomy === 'auto' ? 'levels.auto.name' : 'levels.suggest.name'),
                  })}
          </h2>
          <div className="sub">
            {stopped
              ? t('overview.stoppedSub', {
                  time: clockTime(format, stopped.at),
                  count: stopped.reverted,
                })
              : off
                ? t('overview.offSub')
                : t('overview.onSub', {
                    model: draft.model,
                    provider: t(provider.nameKey),
                    count: spend.reviews,
                  })}
          </div>
          <div className="row">
            <Link className="btn solid" href="/app/inbox">
              {t('overview.openInbox')}
            </Link>
            <button type="button" className="btn ghost" onClick={() => ask(t('overview.askAi'))}>
              {t('overview.talkToAi')}
            </button>
          </div>
        </div>
      </div>

      <div className="stats">
        <Link className="stat" href="/app/inbox">
          <span className="lbl">{t('overview.waitingForYou')}</span>
          <span className="v">{format.number(counts?.needsYou ?? 0)}</span>
          <span className="s">{t('overview.inboxSuggestions')} →</span>
        </Link>
        <div className="stat">
          <span className="lbl">{t('overview.spendToday')}</span>
          <span className="v">
            {qualifier === 'approx' ? '≈ ' : ''}
            {money(format, spent)}
          </span>
          <span className="s">
            {t('overview.spendSub', {
              cap: money(format, saved.dailyCapUsd),
              pct: percent(format, spent / saved.dailyCapUsd),
            })}
            {qualifierNote(qualifier, t)}
          </span>
        </div>
        <div className="stat">
          <span className="lbl">{t('overview.aiModeJunctions')}</span>
          <span className="v">{format.number(aiCodes.length)}</span>
          <span className="s">
            {aiCodes.length > 0 ? aiCodes.slice(0, 6).join(' · ') : t('overview.noneInAiMode')}
          </span>
        </div>
      </div>

      <div className="block">
        <div className="lbl">{t('overview.setup')}</div>
        <div className="checklist">
          {checklist.map((row) => (
            <button key={row.nameKey} type="button" onClick={() => go(row.tab)}>
              <span className={row.state}>{row.state === 'ok' ? '✓' : '!'}</span>
              <span>{t(row.nameKey)}</span>
              <span className="r">{row.right} →</span>
            </button>
          ))}
        </div>
      </div>

      <div className="block">
        <div className="lbl">{t('overview.helping')}</div>
        <div className="card" style={{ padding: 16 }}>
          {performance && performance.hours.length > 0 ? (
            <div className="chartbox h240">
              <ChartCanvas build={build} ariaLabel={t('overview.chartAriaLabel')} />
            </div>
          ) : (
            <p className="hint">{t('overview.chartEmpty')}</p>
          )}
          <div className="hint" style={{ marginTop: 8 }}>
            {t('overview.chartCaption')}
          </div>
        </div>
      </div>

      <div className="estop">
        <div>
          <b>{t('overview.estop.title')}</b>
          <p>{t('overview.estop.body')}</p>
        </div>
        <button type="button" className="btn danger" disabled={busy || off} onClick={onStop}>
          {off ? t('overview.estop.alreadyOff') : t('overview.estop.action')}
        </button>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- autonomy */

export function AutonomyPane({ draft, patch, busy }: PaneProps) {
  const t = useTranslations('aiControl');
  const levels = LEVELS;
  return (
    <>
      <header>
        <h2>{t('autonomy.title')}</h2>
        <p>{t('autonomy.lead')}</p>
      </header>

      <div className="levels">
        {levels.map((level) => (
          <button
            key={level.key}
            type="button"
            className={`level${level.warn ? ' warn' : ''}`}
            aria-pressed={draft.autonomy === level.key}
            disabled={busy}
            onClick={() => {
              if (
                level.key === 'auto' &&
                draft.autonomy !== 'auto' &&
                !window.confirm(t('autonomy.confirmAuto'))
              ) {
                return;
              }
              // Leaving Auto demotes every Auto action to Suggest: an action
              // the operator has not re-approved must not keep applying itself.
              const next = { ...draft.actionPolicy };
              if (level.key !== 'auto') {
                for (const key of Object.keys(next) as Array<keyof typeof next>) {
                  if (next[key] === 'auto') next[key] = 'suggest';
                }
              }
              patch({ autonomy: level.key, actionPolicy: next });
            }}
          >
            <span className="rd" aria-hidden="true" />
            <b>
              {t(level.nameKey)}
              {level.key === 'suggest' && (
                <span
                  className="lock"
                  style={{ color: 'var(--good-ink)', borderColor: 'var(--mint-2)' }}
                >
                  {t('autonomy.recommended')}
                </span>
              )}
            </b>
            <span className="d">{t(level.blurbKey)}</span>
          </button>
        ))}
      </div>

      <div className="block">
        <div className="lbl">{t('autonomy.perAction')}</div>
        <div className="actions">
          {ACTIONS.map((action) => (
            <div className="arow" key={action.key}>
              <div>
                <div className="n">{t(action.nameKey)}</div>
                {action.neverAuto && <div className="why">{t('autonomy.neverAuto')}</div>}
              </div>
              <div className="mini-seg" role="radiogroup" aria-label={t(action.nameKey)}>
                {(['off', 'suggest', 'auto'] as ApiAiPolicy[]).map((policy) => {
                  const disabled =
                    draft.autonomy === 'off' ||
                    (policy === 'auto' && (action.neverAuto || draft.autonomy !== 'auto'));
                  return (
                    <button
                      key={policy}
                      type="button"
                      aria-pressed={draft.actionPolicy[action.key] === policy}
                      disabled={disabled || busy}
                      onClick={() =>
                        patch({
                          actionPolicy: { ...draft.actionPolicy, [action.key]: policy },
                        })
                      }
                    >
                      {t(`policy.${policy}`)}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <div className="hint">{t('autonomy.hint')}</div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------- model */

export function ModelPane({
  draft,
  patch,
  busy,
  keyHint,
  onTest,
  test,
  catalogue,
  catalogueLoading,
  onRefresh,
}: PaneProps & {
  keyHint: string | null;
  onTest: () => void;
  test: ApiAiTestResult | null;
  catalogue: ApiAiCatalogue | null;
  catalogueLoading: boolean;
  onRefresh: () => void;
}) {
  const t = useTranslations('aiControl');
  const format = useFormatter();
  const chosen = catalogue?.models.find((model) => model.id === draft.model) ?? null;
  const hasCataloguePrice = chosen !== null && chosen.priceInPerM !== null;
  return (
    <>
      <header>
        <h2>{t('model.title')}</h2>
        <p>{t('model.lead')}</p>
      </header>

      <div className="providers">
        {(Object.keys(PROVIDERS) as Array<keyof typeof PROVIDERS>).map((key) => (
          <button
            key={key}
            type="button"
            className="prov"
            aria-pressed={draft.provider === key}
            disabled={busy}
            onClick={() => patch({ provider: key, baseUrl: PROVIDERS[key].url })}
          >
            <b>{t(PROVIDERS[key].nameKey)}</b>
            <span>{t(PROVIDERS[key].blurbKey)}</span>
          </button>
        ))}
      </div>

      <label className="fld">
        <span className="lbl">{t('model.baseUrl')}</span>
        <input
          className="mono"
          value={draft.baseUrl}
          onChange={(event) => patch({ baseUrl: event.target.value })}
        />
      </label>

      {/* The picker needs the full width: a row carries a name, an id, a price,
          a context and its badges. */}
      <div className="fld">
        <span className="lbl">{t('model.model')}</span>
        <ModelPicker
          models={catalogue?.models ?? []}
          modelMeta={draft.modelMeta}
          value={draft.model}
          onChange={(id) => patch({ model: id })}
          loading={catalogueLoading}
          error={catalogue?.error ?? null}
          stale={catalogue?.stale ?? false}
          fetchedAt={catalogue?.fetchedAt ?? null}
          onRefresh={onRefresh}
          disabled={busy}
        />
      </div>

      {(draft.provider === 'custom' || !hasCataloguePrice) && (
        <ModelDetails
          modelId={draft.model}
          meta={draft.modelMeta[draft.model]}
          catalogue={catalogue?.models.find((model) => model.id === draft.model) ?? null}
          onChange={(meta: ApiAiModelMeta | null) => {
            const next = { ...draft.modelMeta };
            if (meta) next[draft.model] = meta;
            else delete next[draft.model];
            patch({ modelMeta: next });
          }}
          disabled={busy}
        />
      )}

      <label className="fld">
        <span className="lbl">
          {t('model.apiKey')}
          <span className="hint" style={{ textTransform: 'none', letterSpacing: 0 }}>
            {' '}
            {draft.provider === 'ollama'
              ? t('model.keyNotNeeded')
              : keyHint
                ? t('model.keySet', { hint: keyHint })
                : t('model.keyNotSet')}
          </span>
        </span>
        <input
          type="password"
          className="mono"
          value={draft.apiKey}
          disabled={draft.provider === 'ollama'}
          placeholder={t('model.keyPlaceholder')}
          onChange={(event) => patch({ apiKey: event.target.value })}
        />
      </label>

      <div className="block">
        <div>
          <button type="button" className="btn" disabled={busy} onClick={onTest}>
            {t('model.testConnection')}
          </button>
        </div>
        {test && (
          <div className="testres">
            <div className={test.connected ? 'ok' : 'bad'}>
              {test.connected
                ? `✓ ${t('model.test.connected', { ms: millis(format, test.latencyMs) })}`
                : `✕ ${test.error ?? t('model.test.noAnswer')}`}
            </div>
            {test.connected && (
              <>
                <div className={test.json ? 'ok' : 'bad'}>
                  {test.json ? `✓ ${t('model.test.json')}` : `✗ ${t('model.test.noJson')}`}
                </div>
                <div className={test.tools ? 'ok' : 'bad'}>
                  {test.tools
                    ? `✓ ${t('model.test.tools')}`
                    : `✗ ${t('model.test.noTools', {
                        reason: test.toolsReason ?? t('model.test.noToolsReason'),
                      })}`}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <label className="fld">
        <span className="lbl">{t('model.fallback')}</span>
        <select
          value={draft.fallbackModel ?? ''}
          onChange={(event) => patch({ fallbackModel: event.target.value || null })}
        >
          <option value="">{t('model.fallbackKeep')}</option>
          <option value="llama3.1:8b">{t('model.fallbackOllama')}</option>
          {draft.fallbackModel && draft.fallbackModel !== 'llama3.1:8b' && (
            <option value={draft.fallbackModel}>{draft.fallbackModel}</option>
          )}
        </select>
      </label>
    </>
  );
}

/* ------------------------------------------------------------------ budget */

export function BudgetPane({
  draft,
  patch,
  spend,
  spendBySource,
  catalogue,
}: PaneProps & {
  spend: { spent_usd: string };
  spendBySource: Record<string, number>;
  catalogue: ApiAiCatalogue | null;
}) {
  const t = useTranslations('aiControl');
  const format = useFormatter();
  const spent = Number(spend.spent_usd);
  const chosen = catalogue?.models.find((model) => model.id === draft.model) ?? null;
  const entered = draft.modelMeta[draft.model]?.price;
  const qualifier = spendQualifier(spendBySource);
  // The provider's price when it has one, otherwise the list price entered in
  // Model details.
  const inputPerM = chosen?.priceInPerM ?? entered?.inputPerM ?? null;
  const outputPerM = chosen?.priceOutPerM ?? entered?.outputPerM ?? null;
  // What one review costs at this model's price: the junction state in, a short
  // proposal out.
  const perReview =
    inputPerM !== null && outputPerM !== null
      ? (inputPerM * 1200 + outputPerM * 200) / 1_000_000
      : null;
  const reviewsPerDay =
    perReview && perReview > 0 ? Math.floor(draft.dailyCapUsd / perReview) : null;
  const isFree = chosen !== null && perReview === 0;
  return (
    <>
      <header>
        <h2>{t('budget.title')}</h2>
        <p>{t('budget.lead')}</p>
      </header>

      <div className="block">
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
          <span>{t('budget.spentToday')}</span>
          <span className="num">
            {qualifier === 'approx' ? '≈ ' : ''}
            {t('budget.spentLine', {
              spent: money(format, spent),
              cap: money(format, draft.dailyCapUsd),
            })}
            {qualifierNote(qualifier, t)}
          </span>
        </div>
        <div className="meter">
          <i
            style={{
              width: `${Math.min(100, (spent / Math.max(draft.dailyCapUsd, 0.01)) * 100)}%`,
            }}
          />
        </div>
      </div>

      <div className="card">
        <Slider
          name={t('budget.cap')}
          blurb={
            isFree
              ? t('budget.capBlurbFree')
              : reviewsPerDay !== null
                ? t('budget.capBlurbReviews', { count: reviewsPerDay })
                : chosen?.priceVaries
                  ? t('budget.capBlurbVaries')
                  : t('budget.capBlurb')
          }
          value={draft.dailyCapUsd}
          min={1}
          max={50}
          format={(value) => moneyShort(format, value)}
          onChange={(value) => patch({ dailyCapUsd: value })}
        />
        <Slider
          name={t('budget.warnAt')}
          blurb={t('budget.warnAtBlurb')}
          value={draft.warnPct}
          min={50}
          max={95}
          step={5}
          format={(value) => percent(format, value / 100)}
          onChange={(value) => patch({ warnPct: value })}
        />
        <Slider
          name={t('budget.reviewEvery')}
          blurb={t('budget.reviewEveryBlurb')}
          value={draft.reviewIntervalS}
          min={30}
          max={600}
          step={30}
          format={(value) => seconds(format, value)}
          onChange={(value) => patch({ reviewIntervalS: value })}
        />
        <Slider
          name={t('budget.maxTokens')}
          blurb={t('budget.maxTokensBlurb')}
          value={draft.maxTokens}
          min={500}
          max={8000}
          step={500}
          format={(value) => format.number(value)}
          onChange={(value) => patch({ maxTokens: value })}
        />
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ safety */

export function SafetyPane({ draft, patch }: PaneProps) {
  const t = useTranslations('aiControl');
  const format = useFormatter();
  const limits = draft.limits;
  return (
    <>
      <header>
        <h2>{t('safety.title')}</h2>
        <p>{t('safety.lead')}</p>
      </header>

      <div className="card">
        <Slider
          name={t('safety.minFloor')}
          blurb={t('safety.minFloorBlurb')}
          value={limits.minFloor}
          min={3}
          max={15}
          format={(value) => seconds(format, value)}
          onChange={(value) => patch({ limits: { ...limits, minFloor: value } })}
        />
        <Slider
          name={t('safety.maxCeil')}
          blurb={t('safety.maxCeilBlurb')}
          value={limits.maxCeil}
          min={30}
          max={120}
          format={(value) => seconds(format, value)}
          onChange={(value) => patch({ limits: { ...limits, maxCeil: value } })}
        />
        <Slider
          name={t('safety.stepPct')}
          blurb={t('safety.stepPctBlurb')}
          value={limits.stepPct}
          min={5}
          max={50}
          format={(value) => percent(format, value / 100)}
          onChange={(value) => patch({ limits: { ...limits, stepPct: value } })}
        />
        <Slider
          name={t('safety.cooldown')}
          blurb={t('safety.cooldownBlurb')}
          value={limits.cooldownMin}
          min={1}
          max={30}
          format={(value) => minutes(format, value)}
          onChange={(value) => patch({ limits: { ...limits, cooldownMin: value } })}
        />
        <Slider
          name={t('safety.aiModeMax')}
          blurb={t('safety.aiModeMaxBlurb')}
          value={limits.aiModeMax}
          min={1}
          max={28}
          format={(value) => format.number(value)}
          onChange={(value) => patch({ limits: { ...limits, aiModeMax: value } })}
        />
      </div>
    </>
  );
}

/* --------------------------------------------------------------- junctions */

export function JunctionsPane({
  draft,
  patch,
  junctions,
  waits,
}: PaneProps & { junctions: ApiJunction[]; waits: ApiJunctionStat[] }) {
  const t = useTranslations('aiControl');
  const format = useFormatter();
  const selected = new Set(draft.junctionScope);
  const waitById = new Map(waits.map((row) => [row.junctionId, row.avgWait]));

  const worst = () => {
    const top = [...waits].sort((a, b) => b.avgWait - a.avgWait).slice(0, 8);
    patch({ junctionScope: top.map((row) => row.junctionId) });
  };

  return (
    <>
      <header>
        <h2>{t('junctions.title')}</h2>
        <p>{t('junctions.lead')}</p>
      </header>

      <div className="quick">
        <button
          type="button"
          className="btn ghost"
          onClick={() => patch({ junctionScope: junctions.map((junction) => junction.id) })}
        >
          {t('junctions.all')}
        </button>
        <button type="button" className="btn ghost" onClick={() => patch({ junctionScope: [] })}>
          {t('junctions.none')}
        </button>
        <button type="button" className="btn ghost" onClick={worst} disabled={waits.length === 0}>
          {t('junctions.worst')}
        </button>
        <span className="hint">
          {t('junctions.selected', {
            count: draft.junctionScope.length,
            total: junctions.length,
          })}
        </span>
      </div>

      <div className="jgrid">
        {junctions.map((junction) => {
          const wait = waitById.get(junction.id);
          return (
            <button
              key={junction.id}
              type="button"
              className="jt"
              aria-pressed={selected.has(junction.id)}
              title={
                wait === undefined
                  ? undefined
                  : t('junctions.avgWait', { wait: seconds(format, wait) })
              }
              onClick={() =>
                patch({
                  junctionScope: selected.has(junction.id)
                    ? draft.junctionScope.filter((id) => id !== junction.id)
                    : [...draft.junctionScope, junction.id],
                })
              }
            >
              <b>{junction.code}</b>
              {junction.name}
            </button>
          );
        })}
      </div>
    </>
  );
}

/* -------------------------------------------------------------------- data */

export function DataPane({ draft, patch }: PaneProps) {
  const t = useTranslations('aiControl');
  const off = draft.autonomy === 'off';
  return (
    <>
      <header>
        <h2>{t('data.title')}</h2>
        <p>{t('data.lead')}</p>
      </header>

      <div className="card">
        {PRIVACY.map((row) => {
          const key = row.key as keyof AiDraft['privacy'];
          const inConfig = key in draft.privacy;
          return (
            <Toggle
              key={row.key}
              name={t(row.nameKey)}
              blurb={t(row.blurbKey)}
              locked={row.locked}
              checked={inConfig ? draft.privacy[key] : true}
              onChange={(next) => patch({ privacy: { ...draft.privacy, [key]: next } })}
            />
          );
        })}
      </div>

      <div className="card">
        {CAPABILITIES.map((row) => (
          <Toggle
            key={row.key}
            name={t(row.nameKey)}
            blurb={t(row.blurbKey)}
            checked={draft.capabilities[row.key]}
            disabled={off}
            onChange={(next) => patch({ capabilities: { ...draft.capabilities, [row.key]: next } })}
          />
        ))}
      </div>
      {off && <div className="hint">{t('data.capabilitiesOff')}</div>}
    </>
  );
}

/* --------------------------------------------------------------------- log */

export function LogPane({ history }: { history: ApiAiConfigChange[] }) {
  const t = useTranslations('aiControl');
  const format = useFormatter();

  if (history.length === 0) {
    return (
      <>
        <header>
          <h2>{t('log.title')}</h2>
          <p>{t('log.lead')}</p>
        </header>
        <div className="hint">{t('log.empty')}</div>
      </>
    );
  }

  return (
    <>
      <header>
        <h2>{t('log.title')}</h2>
        <p>{t('log.lead')}</p>
      </header>
      <div className="log">
        {history.map((entry) => (
          <div key={entry.id}>
            <span className="t">{logTime(format, entry.at)}</span>
            <span>{describe(entry, t, format)}</span>
            <span className="u">{entry.actor ?? t('log.system')}</span>
          </div>
        ))}
      </div>
    </>
  );
}

/** One line about what a configuration change did. */
function describe(entry: ApiAiConfigChange, t: Translate, format: Format): string {
  const after = (entry.after ?? {}) as Record<string, unknown>;
  const parts: string[] = [];

  const autonomy = after.autonomy;
  if (typeof autonomy === 'string') {
    const level = LEVELS.find((candidate) => candidate.key === autonomy);
    parts.push(t('log.autonomy', { value: level ? t(level.nameKey) : autonomy }));
  }
  if (typeof after.provider === 'string' || typeof after.model === 'string') {
    const provider = PROVIDERS[after.provider as ApiAiProvider];
    parts.push(
      t('log.model', {
        provider: provider ? t(provider.nameKey) : String(after.provider ?? ''),
        model: String(after.model ?? ''),
      })
    );
  }
  const cap = after.dailyCapUsd;
  if (typeof cap === 'number') parts.push(t('log.cap', { amount: moneyShort(format, cap) }));
  if (Array.isArray(after.junctionScope)) {
    parts.push(t('log.junctionScope', { count: after.junctionScope.length }));
  }
  if (after.limits) parts.push(t('log.limits'));
  if (after.actionPolicy) parts.push(t('log.actionPolicy'));
  if (after.capabilities) parts.push(t('log.capabilities'));
  if (after.privacy) parts.push(t('log.privacy'));
  if (after.apiKey === 'replaced') parts.push(t('log.apiKey'));

  return parts.length > 0 ? parts.join('; ') : entry.action;
}

export type { ApiAutonomy };
