'use client';

import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { ChartConfiguration } from 'chart.js';
import { ChartCanvas } from '@/components/charts/ChartCanvas';
import { RULE_COLORS } from '@/components/charts/theme';
import { renderMarkdown } from '@/components/agent/markdown';
import { useAgent } from '@/components/agent/AgentContext';
import { useServerText } from '@/lib/i18n/serverText';
import { WaveDiagram } from './WaveDiagram';
import type { ApiInboxItemDetail, ApiServerText } from '@/lib/api/types';

/**
 * The reading pane: one template per kind, as the approved demo has them.
 * Every action here is a decision a person makes; nothing on this page applies
 * anything by itself.
 */

export interface InboxActions {
  approve: (id: string) => Promise<unknown>;
  reject: (id: string, reason: string) => Promise<unknown>;
  snooze: (id: string) => Promise<unknown>;
  undo: (id: string) => Promise<unknown>;
  close: (id: string, note?: string) => Promise<unknown>;
  workOrder: (id: string, assigneeTeam: string, text: string) => Promise<unknown>;
  acknowledge: (id: string) => Promise<unknown>;
  replay: (id: string) => Promise<unknown>;
  regenerate: () => Promise<unknown>;
}

/** What the reading pane carries beside the shared contract: the language a
 * model wrote its prose in, so the reader can be told when it is not theirs. */
export type InboxDetail = ApiInboxItemDetail & { analysisLanguage?: string | null };

interface PaneProps {
  detail: InboxDetail;
  actions: InboxActions;
  /** Runs an action and refreshes the item and the list. */
  act: (run: () => Promise<unknown>) => Promise<void>;
  busy: boolean;
  error: string | null;
  onOpen: (id: string) => void;
}

/** The note that says the AI wrote this prose in another language, one per language. */
const AI_NOTE_KEY = 'server.inbox.aiNote';

/**
 * Prose a model wrote cannot be keyed, so the row says which language it is in
 * and this says so when that is not the language the reader is reading in.
 */
export function AiLanguageNote({
  language,
  className = 'note',
}: {
  language?: string | null;
  className?: string;
}) {
  const locale = useLocale();
  const messages = useTranslations();
  const note = `${AI_NOTE_KEY}.${language ?? ''}`;
  if (!language || language === locale || !messages.has(note)) return null;
  return <span className={className}>{messages(note)}</span>;
}

/** The clock every pane shows: the network's local time, 24-hour. */
const CLOCK = {
  timeZone: 'Asia/Dhaka',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
} as const;

const ONE_DECIMAL = { minimumFractionDigits: 1, maximumFractionDigits: 1 } as const;

const PERCENT = { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' } as const;

const USD = {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
} as const;

/** How long the simulator comparison ran for. */
const TEST_MINUTES = 15;

/**
 * What the backend sends as an enum, and the label it wears here. A value the
 * catalogue does not know yet still shows, as itself.
 */
const KIND_KEYS: Record<string, string> = {
  suggestion: 'kind.suggestion',
  incident: 'kind.incident',
  alert: 'kind.alert',
  decision: 'kind.decision',
  briefing: 'kind.briefing',
  notice: 'kind.notice',
};

const STATE_KEYS: Record<string, string> = {
  'needs-approval': 'state.needsApproval',
  pending: 'state.pending',
  approved: 'state.approved',
  applied: 'state.applied',
  'not-applied': 'state.notApplied',
  rejected: 'state.rejected',
  snoozed: 'state.snoozed',
  undone: 'state.undone',
  expired: 'state.expired',
  open: 'state.open',
  acknowledged: 'state.acknowledged',
  resolved: 'state.resolved',
  closed: 'state.closed',
};

const SEVERITY_KEYS: Record<string, string> = {
  info: 'severity.info',
  warning: 'severity.warning',
  critical: 'severity.critical',
};

const RISK_KEYS: Record<string, string> = {
  low: 'risk.low',
  medium: 'risk.medium',
  high: 'risk.high',
};

const SOURCE_KEYS: Record<string, string> = {
  analyser: 'source.analyser',
  assistant: 'source.assistant',
  incident: 'source.incident',
  review: 'source.review',
  briefing: 'source.briefing',
  suggestion: 'source.suggestion',
  test: 'source.test',
};

const BUCKET_KEYS: Record<string, string> = {
  minute: 'bucket.minute',
  hour: 'bucket.hour',
};

/**
 * The teams a work order can be addressed to. `value` is what the backend
 * stores in the audit log, so it stays as it is; the label is translated.
 */
const TEAMS: Array<{ value: string; nameKey: string }> = [
  { value: 'Field team A', nameKey: 'team.fieldA' },
  { value: 'Field team B', nameKey: 'team.fieldB' },
  { value: 'Platform team', nameKey: 'team.platform' },
];

/** The labels the panes and the list share, translated at render time. */
export function useInboxLabels() {
  const t = useTranslations('inbox');
  const text = (keys: Record<string, string>, value: string) => {
    const key = keys[value];
    return key ? t(key) : value;
  };
  return {
    kind: (value: string) => text(KIND_KEYS, value),
    state: (value: string) => text(STATE_KEYS, value),
    severity: (value: string) => text(SEVERITY_KEYS, value),
    risk: (value: string) => text(RISK_KEYS, value),
    source: (value: string) => text(SOURCE_KEYS, value),
    bucket: (value: string) => text(BUCKET_KEYS, value),
  };
}

function KindTag({ kind }: { kind: string }) {
  const labels = useInboxLabels();
  return <span className={`kind k-${kind}`}>{labels.kind(kind)}</span>;
}

function Header({
  detail,
  extra,
  source,
}: {
  detail: InboxDetail;
  extra?: string;
  source?: string;
}) {
  const t = useTranslations('inbox');
  const format = useFormatter();
  const serverText = useServerText();
  return (
    <div className="rh">
      <div className="top">
        <KindTag kind={detail.kind} />
        {detail.junctions.slice(0, 3).map((code) => (
          <span className="code" key={code}>
            {code}
          </span>
        ))}
        {detail.junctions.length > 3 && (
          <span>{t('header.more', { count: detail.junctions.length - 3 })}</span>
        )}
        <span>
          {source ? `${source} · ` : ''}
          {format.dateTime(new Date(detail.time), CLOCK)}
        </span>
        {extra && <span>· {extra}</span>}
      </div>
      <h1>{serverText(detail.titleI18n ?? detail.title)}</h1>
      <AiLanguageNote language={detail.analysisLanguage} />
    </div>
  );
}

function AskAi({ question, itemId }: { question: string; itemId: string }) {
  const { ask } = useAgent();
  const t = useTranslations('inbox');
  return (
    <button type="button" className="btn ghost ask" onClick={() => ask(question, { itemId })}>
      <span className="orb-mini gw-round" aria-hidden="true" />
      {t('ask.button')}
    </button>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="sec">
      <div className="lbl">{label}</div>
      {children}
    </div>
  );
}

/** The timing page of the junction an item is about, for the items that are. */
function TimingLink({ detail }: { detail: InboxDetail }) {
  const t = useTranslations('inbox');
  const code = detail.junctions[0];
  if (!code) return null;
  return (
    <div className="acts">
      <Link className="btn ghost" href={`/app/timing/${encodeURIComponent(code)}`}>
        {t('action.openTiming')}
      </Link>
    </div>
  );
}

/* ---------------------------------------------------------------- suggestion */

interface WavePlan {
  road: string;
  speedKmh: number;
  cycleS: number;
  junctions: Array<{
    code: string;
    phaseName: string;
    offsetS: number;
    greenS: number;
    distanceM: number;
  }>;
}

interface TestResult {
  experimentId?: number;
  now?: { avgWait?: number; p95Queue?: number; served?: number };
  proposed?: { avgWait?: number; p95Queue?: number; served?: number };
  changePct?: number;
}

export function SuggestionPane({ detail, actions, act, busy, error }: PaneProps) {
  const t = useTranslations('inbox');
  const format = useFormatter();
  const labels = useInboxLabels();
  const serverText = useServerText();
  // What this account may decide is the server's answer, not the role it holds.
  const mayDecide = detail.act?.allowed ?? false;
  const data = detail.data;
  const why = (data.why as string[]) ?? [];
  const whyI18n = (data.whyI18n as ApiServerText[] | null) ?? [];
  const test = data.test as TestResult | null;
  const safety = (data.safety as { ok?: boolean; text?: string }) ?? {};
  const status = String(data.status);
  const waiting = status === 'pending' || status === 'snoozed';
  const wave = (data.action as { wave?: WavePlan } | null)?.wave ?? null;
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');

  const max = test ? Math.max(test.now?.avgWait ?? 0, test.proposed?.avgWait ?? 0, 1) : 1;
  const change = test?.changePct ?? 0;

  return (
    <>
      <Header
        detail={detail}
        source={labels.source(String(data.source))}
        extra={t('suggestion.risk', { level: labels.risk(String(data.risk)) })}
      />

      <Section label={t('suggestion.why')}>
        <ul>
          {why.map((line, index) => (
            <li key={index}>{serverText(whyI18n[index] ?? line)}</li>
          ))}
        </ul>
      </Section>

      {wave && (
        <Section
          label={t('suggestion.waveSection', {
            speed: format.number(wave.speedKmh),
            cycle: format.number(wave.cycleS),
          })}
        >
          <WaveDiagram plan={wave} />
          <p className="hint">{t('suggestion.waveHint')}</p>
        </Section>
      )}

      {test && test.now && test.proposed ? (
        <Section label={t('suggestion.tested', { minutes: format.number(TEST_MINUTES) })}>
          <div className="ab">
            <span>{t('suggestion.now')}</span>
            <i
              style={{
                width: `${((test.now.avgWait ?? 0) / max) * 100}%`,
                background: 'var(--off)',
              }}
            />
            <span>
              {t('unit.seconds', {
                value: format.number(test.now.avgWait ?? 0, ONE_DECIMAL),
              })}
            </span>
          </div>
          <div className="ab">
            <span>{t('suggestion.proposed')}</span>
            <i
              style={{
                width: `${((test.proposed.avgWait ?? 0) / max) * 100}%`,
                background: 'var(--free)',
              }}
            />
            <span>
              {t('unit.seconds', {
                value: format.number(test.proposed.avgWait ?? 0, ONE_DECIMAL),
              })}
            </span>
          </div>
          <div>
            <span
              className="delta"
              style={{ color: change <= 0 ? 'var(--good-ink)' : 'var(--hot-ink)' }}
            >
              {format.number(change / 100, PERCENT)}
            </span>{' '}
            <span style={{ fontSize: 13, color: 'var(--ink-2)' }}>
              {t('suggestion.averageWait')}
            </span>
            {test.experimentId ? (
              <>
                {' · '}
                <Link href={`/app/experiments?experiment=${test.experimentId}`}>
                  {t('suggestion.openExperiment')}
                </Link>
              </>
            ) : null}
          </div>
        </Section>
      ) : (
        <Section label={t('suggestion.testedShort')}>
          <p style={{ color: 'var(--ink-2)' }}>
            {t('suggestion.notSimulated', {
              reason: String(data.testReason ?? t('suggestion.noComparison')),
            })}
          </p>
        </Section>
      )}

      <Section label={t('suggestion.safety')}>
        <div className={`check ${safety.ok === false ? 'bad' : ''}`}>
          <b>{safety.ok === false ? '✕' : '✓'}</b>
          <span>{safety.text ?? t('suggestion.nothingToCheck')}</span>
        </div>
      </Section>

      {String(data.suggestionKind) === 'timing' ? <TimingLink detail={detail} /> : null}

      {waiting && !mayDecide ? (
        <div className="acts">
          <span className="note">{t('suggestion.adminDecides')}</span>
          <AskAi question="What needs my attention?" itemId={detail.id} />
        </div>
      ) : waiting ? (
        <div className="acts">
          <button
            type="button"
            className="btn solid"
            disabled={busy || wave !== null}
            title={wave ? t('suggestion.waveBlocked') : undefined}
            onClick={() => void act(() => actions.approve(detail.id))}
          >
            {t('action.approve')}
          </button>
          {rejecting ? (
            <>
              <input
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder={t('suggestion.reasonPlaceholder')}
                aria-label={t('suggestion.reasonLabel')}
                style={{ minWidth: 260 }}
              />
              <button
                type="button"
                className="btn"
                disabled={busy || reason.trim().length < 3}
                onClick={() => void act(() => actions.reject(detail.id, reason.trim()))}
              >
                {t('action.confirmReject')}
              </button>
              <button type="button" className="btn ghost" onClick={() => setRejecting(false)}>
                {t('action.cancel')}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => setRejecting(true)}
            >
              {t('action.reject')}
            </button>
          )}
          <button
            type="button"
            className="btn ghost"
            disabled={busy}
            onClick={() => void act(() => actions.snooze(detail.id))}
          >
            {t('action.snooze')}
          </button>
          <AskAi question="What needs my attention?" itemId={detail.id} />
          <span className="note">
            {wave ? t('suggestion.waveBlocked') : t('suggestion.undoWindow')}
          </span>
          {error && <span className="err">{error}</span>}
        </div>
      ) : (
        <div className="acts">
          <span
            className={`done-stamp ${status === 'applied' || status === 'approved' ? 'ok' : 'no'}`}
          >
            {labels.state(status)}
            {data.decidedAt ? ` · ${format.dateTime(new Date(String(data.decidedAt)), CLOCK)}` : ''}
          </span>
          {data.reason ? <span className="note">“{String(data.reason)}”</span> : null}
          {status === 'applied' && data.canUndo ? (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void act(() => actions.undo(detail.id))}
            >
              {t('action.undo')}
            </button>
          ) : null}
          <AskAi question="What needs my attention?" itemId={detail.id} />
          {error && <span className="err">{error}</span>}
        </div>
      )}
    </>
  );
}

/* ----------------------------------------------------------------- incident */

interface Series {
  bucket: 'minute' | 'hour';
  labels: string[];
  rules: Array<{ rule: string; counts: number[] }>;
}

export function IncidentPane({ detail, actions, act, busy, error }: PaneProps) {
  const t = useTranslations('inbox');
  const format = useFormatter();
  const labels = useInboxLabels();
  const serverText = useServerText();
  const data = detail.data;
  const steps = (data.steps as string[]) ?? [];
  const series = data.series as Series;
  const open = String(data.status) === 'open';
  const [draft, setDraft] = useState(String(data.draftWorkOrder ?? ''));
  const [team, setTeam] = useState(TEAMS[0].value);
  const [note, setNote] = useState('');
  // Closing what happened in their zones and sending a work order for it is a
  // maintainer's to do; the server says whether this account may.
  const mayDecide = detail.act?.allowed ?? false;
  const closedNote = data.closedNote ? String(data.closedNote) : null;
  const closedBy = data.closedBy ? String(data.closedBy) : null;
  const bucket = labels.bucket(series.bucket);

  const build = useCallback(
    (colors: Parameters<Parameters<typeof ChartCanvas>[0]['build']>[0]): ChartConfiguration => ({
      type: 'bar',
      data: {
        labels: series.labels.map((label) => format.dateTime(new Date(label), CLOCK)),
        datasets: series.rules.map((rule) => ({
          label: rule.rule.replace(/_/g, ' '),
          data: rule.counts,
          backgroundColor: RULE_COLORS[rule.rule] ?? colors.off,
          stack: 's',
        })),
      },
      options: {
        maintainAspectRatio: false,
        plugins: { legend: { position: 'top', align: 'end' } },
        scales: {
          x: {
            stacked: true,
            grid: { display: false },
            ticks: { maxTicksLimit: 8, maxRotation: 0 },
          },
          y: { stacked: true, grid: { color: colors.rule2 } },
        },
      },
    }),
    [format, series]
  );

  return (
    <>
      <Header
        detail={detail}
        extra={`${t('incident.alertCount', { count: Number(data.alertCount) })} · ${(
          data.rules as string[]
        ).join(', ')}`}
      />

      {detail.junctions.length > 0 && (
        <div className="jchips">
          {detail.junctions.map((code) => (
            <span key={code}>{code}</span>
          ))}
        </div>
      )}

      {String(data.incidentKind) === 'timing_changed' ? <TimingLink detail={detail} /> : null}

      {series.labels.length > 0 && (
        <Section label={t('incident.alertsPer', { bucket })}>
          <div className="chartbox h200">
            <ChartCanvas build={build} ariaLabel={t('incident.chartLabel', { bucket })} />
          </div>
        </Section>
      )}

      <Section label={t('incident.analysis')}>
        <p>{serverText((data.analysisI18n as ApiServerText | null) ?? String(data.analysis))}</p>
      </Section>

      {steps.length > 0 && (
        <Section label={t('incident.nextSteps')}>
          <ol>
            {steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        </Section>
      )}

      {open ? (
        <div className="sec wo">
          <div className="lbl">{t('incident.draftTitle')}</div>
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            aria-label={t('incident.draftLabel')}
          />
          <div className="acts">
            <select
              value={team}
              onChange={(event) => setTeam(event.target.value)}
              aria-label={t('incident.teamLabel')}
            >
              {TEAMS.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {t(entry.nameKey)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn solid"
              disabled={busy || !mayDecide || draft.trim().length < 10}
              onClick={() => void act(() => actions.workOrder(detail.id, team, draft))}
            >
              {t('incident.createWorkOrder')}
            </button>
            <AskAi question="What needs my attention?" itemId={detail.id} />
            <input
              type="text"
              className="note-input"
              value={note}
              maxLength={500}
              placeholder={t('incident.closeNote')}
              aria-label={t('incident.closeNote')}
              onChange={(event) => setNote(event.target.value)}
            />
            <button
              type="button"
              className="btn ghost"
              disabled={busy || !mayDecide}
              onClick={() => void act(() => actions.close(detail.id, note.trim() || undefined))}
            >
              {t('incident.close')}
            </button>
            {error && <span className="err">{error}</span>}
          </div>
        </div>
      ) : open && !mayDecide ? (
        <div className="acts">
          <span className="note">{t('incident.adminDecides')}</span>
          <AskAi question="What needs my attention?" itemId={detail.id} />
        </div>
      ) : (
        <div className="acts">
          <span className="done-stamp ok">{labels.state(String(data.status))}</span>
          {closedNote && (
            <span className="note">
              {closedBy
                ? t('incident.closedByNote', { name: closedBy, note: closedNote })
                : t('incident.closedNote', { note: closedNote })}
            </span>
          )}
          <AskAi question="What needs my attention?" itemId={detail.id} />
        </div>
      )}
    </>
  );
}

/* ------------------------------------------------------------------- notice */

export function NoticePane({ detail }: PaneProps) {
  const t = useTranslations('inbox');
  const serverText = useServerText();
  const data = detail.data;
  const body = data.bodyI18n ? serverText(data.bodyI18n as ApiServerText) : String(data.body ?? '');

  return (
    <>
      <Header detail={detail} />
      <div className="sec">
        <p>{body}</p>
        <p className="note">{t('notice.information')}</p>
      </div>
    </>
  );
}

/* -------------------------------------------------------------------- alert */

export function AlertPane({ detail, actions, act, busy, error, onOpen }: PaneProps) {
  const t = useTranslations('inbox');
  const format = useFormatter();
  const labels = useInboxLabels();
  const serverText = useServerText();
  const data = detail.data;
  const rule = String(data.rule).replace(/_/g, ' ');
  const junctionId = String(data.junctionId);
  const opened = format.dateTime(new Date(detail.time), CLOCK);

  return (
    <>
      <Header detail={detail} extra={labels.severity(String(data.severity))} />

      <div className="triage">
        <b>{t('alert.triage')}</b>{' '}
        {serverText((data.triageI18n as ApiServerText | null) ?? String(data.triage))}
        {data.incidentId ? (
          <>
            {' '}
            <button
              type="button"
              className="linkbtn"
              onClick={() => onOpen(String(data.incidentId))}
            >
              {t('alert.openIncident')}
            </button>
          </>
        ) : null}
      </div>

      <Section label={t('alert.timeline')}>
        <div className="tl">
          <div>
            <span className="mono">{opened}</span>
            <span>
              {t('alert.opened', {
                rule,
                junction: detail.junctions[0] ?? '',
                name: String(data.junctionName ?? ''),
              })}
            </span>
          </div>
          {data.acknowledgedAt ? (
            <div>
              <span className="mono">
                {format.dateTime(new Date(String(data.acknowledgedAt)), CLOCK)}
              </span>
              <span>
                {data.ackNote
                  ? t('alert.acknowledgedNote', { note: String(data.ackNote) })
                  : labels.state('acknowledged')}
              </span>
            </div>
          ) : null}
          {data.resolvedAt ? (
            <div>
              <span className="mono">
                {format.dateTime(new Date(String(data.resolvedAt)), CLOCK)}
              </span>
              <span>{labels.state('resolved')}</span>
            </div>
          ) : (
            <div>
              <span className="mono">{t('alert.now')}</span>
              <span>{t('alert.still', { state: labels.state(String(detail.state ?? '')) })}</span>
            </div>
          )}
        </div>
      </Section>

      <div className="acts">
        <button
          type="button"
          className="btn"
          disabled={busy || detail.state !== 'open'}
          onClick={() => void act(() => actions.acknowledge(detail.id))}
        >
          {t('action.acknowledge')}
        </button>
        <Link className="btn ghost" href={`/app/map?junction=${encodeURIComponent(junctionId)}`}>
          {t('action.openJunction')}
        </Link>
        <Link
          className="btn ghost"
          href={`/app/history?junction=${encodeURIComponent(junctionId)}`}
        >
          {t('action.seeHistory')}
        </Link>
        <AskAi question="What needs my attention?" itemId={detail.id} />
        {error && <span className="err">{error}</span>}
      </div>
    </>
  );
}

/* ----------------------------------------------------------------- decision */

export function DecisionPane({ detail, actions, act, busy, error }: PaneProps) {
  const t = useTranslations('inbox');
  const format = useFormatter();
  const labels = useInboxLabels();
  const data = detail.data;
  const open =
    (data.openApplied as Array<{ param: string; before: unknown; after: unknown }>) ?? [];
  const applied = data.applied as Record<string, unknown> | null;

  return (
    <>
      <Header
        detail={detail}
        extra={[
          labels.source(String(data.source)),
          t('decision.tokens', { count: Number(data.tokens) }),
          format.number(Number(data.costUsd), USD),
        ].join(' · ')}
      />

      <Section label={t('decision.saw')}>
        <pre className="json">{JSON.stringify(data.input, null, 2)}</pre>
      </Section>

      <Section label={t('decision.proposed')}>
        <pre className="json">
          {typeof data.proposed === 'string'
            ? data.proposed
            : JSON.stringify(data.proposed, null, 2)}
        </pre>
      </Section>

      <Section label={t('decision.applied')}>
        {open.length > 0 ? (
          <div className="diff">
            {open.map((row, index) => (
              <span key={index}>
                <span className="m">
                  − {row.param}: {String(row.before)}
                </span>
                <br />
                <span className="p">
                  + {row.param}: {String(row.after)}
                </span>
              </span>
            ))}
          </div>
        ) : (
          <p style={{ color: 'var(--ink-2)' }}>
            {t('decision.nothing')}{' '}
            {data.rejectReason
              ? String(data.rejectReason)
              : applied && Object.keys(applied).length > 0
                ? t('decision.undoneSince')
                : t('decision.neverApplied')}
          </p>
        )}
      </Section>

      <div className="acts">
        {open.length > 0 && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void act(() => actions.undo(detail.id))}
          >
            {t('action.undo')}
          </button>
        )}
        {data.junctionId ? (
          <button
            type="button"
            className="btn ghost"
            disabled={busy}
            onClick={() => void act(() => actions.replay(String(data.junctionId)))}
          >
            {t('action.replay')}
          </button>
        ) : null}
        <AskAi question="Is the AI helping?" itemId={detail.id} />
        {error && <span className="err">{error}</span>}
      </div>
    </>
  );
}

/* ----------------------------------------------------------------- briefing */

export function BriefingPane({ detail, actions, act, busy, error }: PaneProps) {
  const t = useTranslations('inbox');
  const data = detail.data;
  const body = String(data.body ?? '');
  const [copied, setCopied] = useState(false);

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(body);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // A clipboard the browser refuses is not worth an error state.
    }
  }, [body]);

  return (
    <>
      <Header detail={detail} />
      <div className="sec briefing">{renderMarkdown(body)}</div>
      <div className="acts">
        <button type="button" className="btn ghost" onClick={() => void copy()}>
          {copied ? t('action.copied') : t('action.copy')}
        </button>
        <button
          type="button"
          className="btn ghost"
          disabled={busy}
          onClick={() => void act(() => actions.regenerate())}
        >
          {t('action.regenerate')}
        </button>
        <AskAi question="Summarise the last hour" itemId={detail.id} />
        {error && <span className="err">{error}</span>}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ actions */
// Kept here so the panes stay presentational; the view passes `act` in.

export function useInboxActions(api: {
  approveSuggestion: (id: string) => Promise<unknown>;
  rejectSuggestion: (id: string, reason: string) => Promise<unknown>;
  snoozeSuggestion: (id: string) => Promise<unknown>;
  undoSuggestion: (id: string) => Promise<unknown>;
  undoDecision: (id: string) => Promise<unknown>;
  closeIncident: (id: string, note?: string) => Promise<unknown>;
  createWorkOrder: (id: string, input: { assigneeTeam: string; text: string }) => Promise<unknown>;
  acknowledgeAlert: (id: string, note: string | null) => Promise<unknown>;
  replayDecision: (junctionId: string) => Promise<unknown>;
  regenerateBriefing: () => Promise<unknown>;
}): InboxActions {
  return useMemo(
    () => ({
      approve: (id: string) => api.approveSuggestion(numeric(id)),
      reject: (id: string, reason: string) => api.rejectSuggestion(numeric(id), reason),
      snooze: (id: string) => api.snoozeSuggestion(numeric(id)),
      undo: (id: string) =>
        id.startsWith('d:') ? api.undoDecision(numeric(id)) : api.undoSuggestion(numeric(id)),
      close: (id: string, note?: string) => api.closeIncident(numeric(id), note),
      workOrder: (id: string, assigneeTeam: string, text: string) =>
        api.createWorkOrder(numeric(id), { assigneeTeam, text }),
      acknowledge: (id: string) => api.acknowledgeAlert(numeric(id), null),
      replay: (junctionId: string) => api.replayDecision(junctionId),
      regenerate: () => api.regenerateBriefing(),
    }),
    [api]
  );
}

function numeric(id: string): string {
  return id.split(':')[1] ?? id;
}
