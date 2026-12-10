'use client';

import { useCallback, useMemo } from 'react';
import Link from 'next/link';
import type { ChartConfiguration } from 'chart.js';
import { ChartCanvas } from '@/components/charts/ChartCanvas';
import { MODE_COLORS, alpha } from '@/components/charts/theme';
import { BotFace } from '@/components/agent/BotFace';
import { useAgent } from '@/components/agent/AgentContext';
import { fmtHour } from '@/lib/format';
import type {
  ApiAiConfigChange,
  ApiAiPerformance,
  ApiAiPolicy,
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

/**
 * How today's spend should be labelled: a guess gets "≈", a list price the
 * operator entered gets "list price", and a figure the provider reported gets
 * nothing.
 */
function spendQualifier(bySource: Record<string, number> | undefined): string | null {
  if (!bySource) return null;
  // The label follows whichever known source most of today's spend came from.
  // Rows written before the source was recorded are 'unknown' and claim nothing.
  const known = Object.entries(bySource)
    .filter(([source, value]) => source !== 'unknown' && value > 0)
    .sort((a, b) => b[1] - a[1]);
  if (known.length === 0) return null;
  if (known[0][0] === 'estimate') return '≈';
  if (known[0][0] === 'list_price') return 'list price';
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
  return (
    <div className="tg">
      <div>
        <div className="n">
          {name}
          {locked && <span className="lock">always on</span>}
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
  const { ask } = useAgent();
  const off = draft.autonomy === 'off';
  const provider = PROVIDERS[draft.provider];

  const aiCodes = useMemo(() => {
    if (!performance) return [];
    return performance.aiJunctions;
  }, [performance]);

  const build = useCallback(
    (colors: Parameters<Parameters<typeof ChartCanvas>[0]['build']>[0]): ChartConfiguration => ({
      type: 'line',
      data: {
        labels: (performance?.hours ?? []).map(fmtHour),
        datasets: [
          {
            label: 'AI mode',
            data: performance?.ai ?? [],
            borderColor: MODE_COLORS.ai,
            backgroundColor: alpha(MODE_COLORS.ai, 0.12),
            fill: true,
            tension: 0.35,
            pointRadius: 0,
            borderWidth: 2.5,
          },
          {
            label: 'Adaptive',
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
          y: { grid: { color: colors.rule2 }, title: { display: true, text: 'median wait, s' } },
        },
      },
    }),
    [performance]
  );

  const checklist: Array<{ state: 'ok' | 'todo'; name: string; right: string; tab: string }> = [
    {
      state: 'ok',
      name: 'Model connected',
      right: `${provider.name} · ${draft.model}`,
      tab: 'model',
    },
    {
      state: 'ok',
      name: 'Autonomy chosen',
      right: LEVELS.find((level) => level.key === draft.autonomy)?.name ?? draft.autonomy,
      tab: 'autonomy',
    },
    {
      state: 'ok',
      name: 'Safety limits set',
      right: `green ${draft.limits.minFloor}–${draft.limits.maxCeil} s · ${draft.limits.stepPct}% per step`,
      tab: 'safety',
    },
    {
      state: 'todo',
      name: 'Junction scope',
      right: `${draft.junctionScope.length} of 28 — review`,
      tab: 'junctions',
    },
    {
      state: 'ok',
      name: 'Budget',
      right: `$${draft.dailyCapUsd} a day`,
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
              ? 'AI is stopped'
              : off
                ? 'AI is off'
                : `AI is on · ${draft.autonomy === 'auto' ? 'auto within limits' : 'suggest only'}`}
          </h2>
          <div className="sub">
            {stopped
              ? `Emergency stop at ${stopped.at}. ${stopped.reverted} AI-changed timings were returned to the controller defaults. Choose an autonomy level to start it again.`
              : off
                ? 'No model calls. Choose an autonomy level to start it again.'
                : `${draft.model} via ${provider.name} · ${spend.reviews} model calls today`}
          </div>
          <div className="row">
            <Link className="btn solid" href="/app/inbox">
              Open agent inbox
            </Link>
            <button type="button" className="btn ghost" onClick={() => ask('Is the AI helping?')}>
              Talk to the AI
            </button>
          </div>
        </div>
      </div>

      <div className="stats">
        <Link className="stat" href="/app/inbox">
          <span className="lbl">Waiting for you</span>
          <span className="v">{counts?.needsYou ?? 0}</span>
          <span className="s">suggestions in the inbox →</span>
        </Link>
        <div className="stat">
          <span className="lbl">Spend today</span>
          <span className="v">
            {spendQualifier(spendBySource) === '≈' ? '≈ ' : ''}${Number(spend.spent_usd).toFixed(2)}
          </span>
          <span className="s">
            of ${saved.dailyCapUsd.toFixed(2)} cap (
            {Math.round((Number(spend.spent_usd) / saved.dailyCapUsd) * 100)}%)
            {spendQualifier(spendBySource) === 'list price' ? ' · at list price' : ''}
          </span>
        </div>
        <div className="stat">
          <span className="lbl">AI-mode junctions</span>
          <span className="v">{aiCodes.length}</span>
          <span className="s">
            {aiCodes.length > 0 ? aiCodes.slice(0, 6).join(' · ') : 'none in AI mode'}
          </span>
        </div>
      </div>

      <div className="block">
        <div className="lbl">Setup</div>
        <div className="checklist">
          {checklist.map((row) => (
            <button key={row.name} type="button" onClick={() => go(row.tab)}>
              <span className={row.state}>{row.state === 'ok' ? '✓' : '!'}</span>
              <span>{row.name}</span>
              <span className="r">{row.right} →</span>
            </button>
          ))}
        </div>
      </div>

      <div className="block">
        <div className="lbl">Is the AI helping?</div>
        <div className="card" style={{ padding: 16 }}>
          {performance && performance.hours.length > 0 ? (
            <div className="chartbox h240">
              <ChartCanvas
                build={build}
                ariaLabel="Median wait at AI-mode junctions against adaptive ones"
              />
            </div>
          ) : (
            <p className="hint">
              No junction has been in AI mode long enough to compare. Put one in AI mode from the
              junction desk and this fills in.
            </p>
          )}
          <div className="hint" style={{ marginTop: 8 }}>
            Median wait at AI-mode junctions vs adaptive junctions with similar demand. If the pink
            line stops being lower, the AI is not earning its cost.
          </div>
        </div>
      </div>

      <div className="estop">
        <div>
          <b>Emergency stop</b>
          <p>
            Stops every model call, sets autonomy to Off and returns AI-changed timings to the
            controller defaults. Junctions keep running adaptively.
          </p>
        </div>
        <button type="button" className="btn danger" disabled={busy || off} onClick={onStop}>
          {off ? 'Already off' : 'Stop AI now'}
        </button>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- autonomy */

export function AutonomyPane({ draft, patch, busy }: PaneProps) {
  const levels = LEVELS;
  return (
    <>
      <header>
        <h2>How much may the AI do?</h2>
        <p>
          The AI never controls the lights directly — the adaptive controller does. The AI watches,
          explains and proposes. Choose whether its proposals wait for a person.
        </p>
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
                !window.confirm('Let the AI apply the actions you mark Auto without asking?')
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
              {level.name}
              {level.key === 'suggest' && (
                <span
                  className="lock"
                  style={{ color: 'var(--good-ink)', borderColor: 'var(--mint-2)' }}
                >
                  recommended
                </span>
              )}
            </b>
            <span className="d">{level.blurb}</span>
          </button>
        ))}
      </div>

      <div className="block">
        <div className="lbl">Per action</div>
        <div className="actions">
          {ACTIONS.map((action) => (
            <div className="arow" key={action.key}>
              <div>
                <div className="n">{action.name}</div>
                {action.neverAuto && <div className="why">Never automatic</div>}
              </div>
              <div className="mini-seg" role="radiogroup" aria-label={action.name}>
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
                      {policy}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <div className="hint">
          Mode switches, green waves and alert-rule changes always need a person. Auto is only
          offered for the rest once the level above is Auto.
        </div>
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
  const chosen = catalogue?.models.find((model) => model.id === draft.model) ?? null;
  const hasCataloguePrice = chosen !== null && chosen.priceInPerM !== null;
  return (
    <>
      <header>
        <h2>Model provider</h2>
        <p>
          Any service that speaks the OpenAI chat API works. Ollama runs a model on your own
          machine: free, private, slower.
        </p>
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
            <b>{PROVIDERS[key].name}</b>
            <span>{PROVIDERS[key].blurb}</span>
          </button>
        ))}
      </div>

      <label className="fld">
        <span className="lbl">Base URL</span>
        <input
          className="mono"
          value={draft.baseUrl}
          onChange={(event) => patch({ baseUrl: event.target.value })}
        />
      </label>

      {/* The picker needs the full width: a row carries a name, an id, a price,
          a context and its badges. */}
      <div className="fld">
        <span className="lbl">Model</span>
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
          API key
          <span className="hint" style={{ textTransform: 'none', letterSpacing: 0 }}>
            {' '}
            {draft.provider === 'ollama'
              ? '· not needed'
              : keyHint
                ? `· set, ends …${keyHint}`
                : '· not set'}
          </span>
        </span>
        <input
          type="password"
          className="mono"
          value={draft.apiKey}
          disabled={draft.provider === 'ollama'}
          placeholder="Paste a new key to replace it — stored encrypted, never shown again"
          onChange={(event) => patch({ apiKey: event.target.value })}
        />
      </label>

      <div className="block">
        <div>
          <button type="button" className="btn" disabled={busy} onClick={onTest}>
            Test connection
          </button>
        </div>
        {test && (
          <div className="testres">
            <div className={test.connected ? 'ok' : 'bad'}>
              {test.connected
                ? `✓ Connected · ${test.latencyMs} ms`
                : `✕ ${test.error ?? 'The provider did not answer'}`}
            </div>
            {test.connected && (
              <>
                <div className={test.json ? 'ok' : 'bad'}>
                  {test.json
                    ? '✓ JSON replies'
                    : '✗ No JSON replies — the reviewer cannot use this model'}
                </div>
                <div className={test.tools ? 'ok' : 'bad'}>
                  {test.tools
                    ? '✓ Tool calling'
                    : `✗ ${test.toolsReason ?? 'No tool calling'} — the assistant will run in simple mode`}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <label className="fld">
        <span className="lbl">If the model fails</span>
        <select
          value={draft.fallbackModel ?? ''}
          onChange={(event) => patch({ fallbackModel: event.target.value || null })}
        >
          <option value="">Keep adaptive control and retry next cycle</option>
          <option value="llama3.1:8b">Try llama3.1:8b on Ollama, then keep adaptive control</option>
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
  const spent = Number(spend.spent_usd);
  const chosen = catalogue?.models.find((model) => model.id === draft.model) ?? null;
  const entered = draft.modelMeta[draft.model]?.price;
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
        <h2>Budget &amp; schedule</h2>
        <p>
          At the daily cap the AI stops calling the model until midnight Rajshahi time. Traffic
          control is not affected.
        </p>
      </header>

      <div className="block">
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
          <span>Spent today</span>
          <span className="num">
            {spendQualifier(spendBySource) === '≈' ? '≈ ' : ''}${spent.toFixed(2)} of $
            {draft.dailyCapUsd.toFixed(2)}
            {spendQualifier(spendBySource) === 'list price' ? ' · at list price' : ''}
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
          name="Daily spending cap"
          blurb={
            isFree
              ? 'The AI pauses when it is reached — this model is free, so the cap will not be.'
              : reviewsPerDay !== null
                ? `The AI pauses when it is reached — about ${reviewsPerDay.toLocaleString('en-GB')} reviews a day at this model's price.`
                : chosen?.priceVaries
                  ? 'The AI pauses when it is reached. This model is priced per request, so a review count cannot be estimated.'
                  : 'The AI pauses when it is reached.'
          }
          value={draft.dailyCapUsd}
          min={1}
          max={50}
          format={(value) => `$${value}`}
          onChange={(value) => patch({ dailyCapUsd: value })}
        />
        <Slider
          name="Warn me at"
          blurb="A notice in the inbox."
          value={draft.warnPct}
          min={50}
          max={95}
          step={5}
          format={(value) => `${value}%`}
          onChange={(value) => patch({ warnPct: value })}
        />
        <Slider
          name="Review AI-mode junctions every"
          blurb="Shorter = more responsive, more cost."
          value={draft.reviewIntervalS}
          min={30}
          max={600}
          step={30}
          format={(value) => `${value} s`}
          onChange={(value) => patch({ reviewIntervalS: value })}
        />
        <Slider
          name="Max tokens per request"
          blurb="Caps the size of one call."
          value={draft.maxTokens}
          min={500}
          max={8000}
          step={500}
          format={(value) => value.toLocaleString('en-GB')}
          onChange={(value) => patch({ maxTokens: value })}
        />
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ safety */

export function SafetyPane({ draft, patch }: PaneProps) {
  const limits = draft.limits;
  return (
    <>
      <header>
        <h2>Safety limits</h2>
        <p>
          The server checks every AI proposal against these and rejects anything outside — the model
          cannot argue its way past them. Clearance times, ring order and conflicting movements
          cannot be changed by the AI at all.
        </p>
      </header>

      <div className="card">
        <Slider
          name="Shortest green it may set"
          blurb="Pedestrians and slow vehicles need time to clear."
          value={limits.minFloor}
          min={3}
          max={15}
          format={(value) => `${value} s`}
          onChange={(value) => patch({ limits: { ...limits, minFloor: value } })}
        />
        <Slider
          name="Longest green it may set"
          blurb="Longer greens make the other approaches wait."
          value={limits.maxCeil}
          min={30}
          max={120}
          format={(value) => `${value} s`}
          onChange={(value) => patch({ limits: { ...limits, maxCeil: value } })}
        />
        <Slider
          name="Largest change in one step"
          blurb="Bigger changes are split into steps."
          value={limits.stepPct}
          min={5}
          max={50}
          format={(value) => `${value}%`}
          onChange={(value) => patch({ limits: { ...limits, stepPct: value } })}
        />
        <Slider
          name="Wait between changes on one junction"
          blurb="Lets traffic settle before the next change."
          value={limits.cooldownMin}
          min={1}
          max={30}
          format={(value) => `${value} min`}
          onChange={(value) => patch({ limits: { ...limits, cooldownMin: value } })}
        />
        <Slider
          name="Junctions in AI mode at once"
          blurb="Keeps most of the network on plain adaptive control."
          value={limits.aiModeMax}
          min={1}
          max={28}
          format={(value) => String(value)}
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
  const selected = new Set(draft.junctionScope);
  const waitById = new Map(waits.map((row) => [row.junctionId, row.avgWait]));

  const worst = () => {
    const top = [...waits].sort((a, b) => b.avgWait - a.avgWait).slice(0, 8);
    patch({ junctionScope: top.map((row) => row.junctionId) });
  };

  return (
    <>
      <header>
        <h2>Junctions the AI may change</h2>
        <p>
          The assistant can still read every junction. This only limits where its proposals may
          apply.
        </p>
      </header>

      <div className="quick">
        <button
          type="button"
          className="btn ghost"
          onClick={() => patch({ junctionScope: junctions.map((junction) => junction.id) })}
        >
          All
        </button>
        <button type="button" className="btn ghost" onClick={() => patch({ junctionScope: [] })}>
          None
        </button>
        <button type="button" className="btn ghost" onClick={worst} disabled={waits.length === 0}>
          Worst 8 by wait
        </button>
        <span className="hint">
          {draft.junctionScope.length} of {junctions.length} selected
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
              title={wait === undefined ? undefined : `average wait ${wait.toFixed(1)} s`}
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
  const off = draft.autonomy === 'off';
  return (
    <>
      <header>
        <h2>Data &amp; privacy</h2>
        <p>
          What the AI may read. Everything it reads from the network is treated as data, never as
          instructions.
        </p>
      </header>

      <div className="card">
        {PRIVACY.map((row) => {
          const key = row.key as keyof AiDraft['privacy'];
          const inConfig = key in draft.privacy;
          return (
            <Toggle
              key={row.key}
              name={row.name}
              blurb={row.blurb}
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
            name={row.name}
            blurb={row.blurb}
            checked={draft.capabilities[row.key]}
            disabled={off}
            onChange={(next) => patch({ capabilities: { ...draft.capabilities, [row.key]: next } })}
          />
        ))}
      </div>
      {off && <div className="hint">Capabilities are switched off while autonomy is Off.</div>}
    </>
  );
}

/* --------------------------------------------------------------------- log */

export function LogPane({ history }: { history: ApiAiConfigChange[] }) {
  if (history.length === 0) {
    return (
      <>
        <header>
          <h2>Change log</h2>
          <p>Every change to these settings, from the audit log.</p>
        </header>
        <div className="hint">Nothing has been changed yet.</div>
      </>
    );
  }

  return (
    <>
      <header>
        <h2>Change log</h2>
        <p>Every change to these settings, from the audit log.</p>
      </header>
      <div className="log">
        {history.map((entry) => (
          <div key={entry.id}>
            <span className="t">
              {new Date(entry.at).toLocaleString('en-GB', {
                timeZone: 'Asia/Dhaka',
                day: '2-digit',
                month: 'short',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
            <span>{describe(entry)}</span>
            <span className="u">{entry.actor ?? 'system'}</span>
          </div>
        ))}
      </div>
    </>
  );
}

/** One line about what a configuration change did. */
function describe(entry: ApiAiConfigChange): string {
  const after = (entry.after ?? {}) as Record<string, unknown>;
  const parts: string[] = [];

  if (typeof after.autonomy === 'string') parts.push(`Autonomy → ${after.autonomy}`);
  if (typeof after.provider === 'string' || typeof after.model === 'string') {
    parts.push(`Model: ${String(after.provider ?? '')} ${String(after.model ?? '')}`.trim());
  }
  if (typeof after.dailyCapUsd === 'number') parts.push(`cap $${after.dailyCapUsd} a day`);
  if (Array.isArray(after.junctionScope))
    parts.push(`junction scope: ${after.junctionScope.length}`);
  if (after.limits) parts.push('safety limits changed');
  if (after.actionPolicy) parts.push('per-action policy changed');
  if (after.capabilities) parts.push('capabilities changed');
  if (after.privacy) parts.push('data settings changed');
  if (after.apiKey === 'replaced') parts.push('API key replaced');

  return parts.length > 0 ? parts.join('; ') : entry.action;
}

export type { ApiAutonomy };
