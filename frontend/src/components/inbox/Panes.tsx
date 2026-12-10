'use client';

import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import type { ChartConfiguration } from 'chart.js';
import { ChartCanvas } from '@/components/charts/ChartCanvas';
import { RULE_COLORS } from '@/components/charts/theme';
import { renderMarkdown } from '@/components/agent/markdown';
import { useAgent } from '@/components/agent/AgentContext';
import { useSession } from '@/components/auth/SessionProvider';
import { WaveDiagram } from './WaveDiagram';
import { fmtHour } from '@/lib/format';
import type { ApiInboxItemDetail } from '@/lib/api/types';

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
  close: (id: string) => Promise<unknown>;
  workOrder: (id: string, assigneeTeam: string, text: string) => Promise<unknown>;
  acknowledge: (id: string) => Promise<unknown>;
  replay: (id: string) => Promise<unknown>;
  regenerate: () => Promise<unknown>;
}

interface PaneProps {
  detail: ApiInboxItemDetail;
  actions: InboxActions;
  /** Runs an action and refreshes the item and the list. */
  act: (run: () => Promise<unknown>) => Promise<void>;
  busy: boolean;
  error: string | null;
  onOpen: (id: string) => void;
}

function KindTag({ kind }: { kind: string }) {
  return <span className={`kind k-${kind}`}>{kind === 'decision' ? 'AI decision' : kind}</span>;
}

function Header({
  detail,
  extra,
  source,
}: {
  detail: ApiInboxItemDetail;
  extra?: string;
  source?: string;
}) {
  return (
    <div className="rh">
      <div className="top">
        <KindTag kind={detail.kind} />
        {detail.junctions.slice(0, 3).map((code) => (
          <span className="code" key={code}>
            {code}
          </span>
        ))}
        {detail.junctions.length > 3 && <span>+{detail.junctions.length - 3} more</span>}
        <span>
          {source ? `${source} · ` : ''}
          {new Date(detail.time).toLocaleTimeString('en-GB', {
            timeZone: 'Asia/Dhaka',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </span>
        {extra && <span>· {extra}</span>}
      </div>
      <h1>{detail.title}</h1>
    </div>
  );
}

function AskAi({ question, itemId }: { question: string; itemId: string }) {
  const { ask } = useAgent();
  return (
    <button type="button" className="btn ghost ask" onClick={() => ask(question, { itemId })}>
      <span className="orb-mini gw-round" aria-hidden="true" />
      Ask AI about this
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
  const { session } = useSession();
  const mayDecide = session?.user.role === 'ADMIN';
  const data = detail.data;
  const why = (data.why as string[]) ?? [];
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
        source={sourceLabel(String(data.source))}
        extra={`risk ${String(data.risk)}`}
      />

      <Section label="Why">
        <ul>
          {why.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      </Section>

      {wave && (
        <Section label={`Time-space diagram · ${wave.speedKmh} km/h · ${wave.cycleS} s cycle`}>
          <WaveDiagram plan={wave} />
          <p className="hint">
            Green is the corridor phase at each junction; the band is a vehicle at the progression
            speed. It should cross every row inside its green bar.
          </p>
        </Section>
      )}

      {test && test.now && test.proposed ? (
        <Section label="Tested in the simulator · 15 min · same arrivals">
          <div className="ab">
            <span>now</span>
            <i
              style={{
                width: `${((test.now.avgWait ?? 0) / max) * 100}%`,
                background: 'var(--off)',
              }}
            />
            <span>{(test.now.avgWait ?? 0).toFixed(1)} s</span>
          </div>
          <div className="ab">
            <span>proposed</span>
            <i
              style={{
                width: `${((test.proposed.avgWait ?? 0) / max) * 100}%`,
                background: 'var(--free)',
              }}
            />
            <span>{(test.proposed.avgWait ?? 0).toFixed(1)} s</span>
          </div>
          <div>
            <span
              className="delta"
              style={{ color: change <= 0 ? 'var(--good-ink)' : 'var(--hot-ink)' }}
            >
              {change > 0 ? '+' : ''}
              {change.toFixed(0)}%
            </span>{' '}
            <span style={{ fontSize: 13, color: 'var(--ink-2)' }}>average wait</span>
            {test.experimentId ? (
              <>
                {' · '}
                <Link href={`/app/experiments?experiment=${test.experimentId}`}>
                  open the experiment
                </Link>
              </>
            ) : null}
          </div>
        </Section>
      ) : (
        <Section label="Tested in the simulator">
          <p style={{ color: 'var(--ink-2)' }}>
            Not simulated: {String(data.testReason ?? 'no comparison was run')}.
          </p>
        </Section>
      )}

      <Section label="Safety check">
        <div className={`check ${safety.ok === false ? 'bad' : ''}`}>
          <b>{safety.ok === false ? '✕' : '✓'}</b>
          <span>{safety.text ?? 'No parameters to check.'}</span>
        </div>
      </Section>

      {waiting && !mayDecide ? (
        <div className="acts">
          <span className="note">Only an administrator can decide on a suggestion.</span>
          <AskAi question="What needs my attention?" itemId={detail.id} />
        </div>
      ) : waiting ? (
        <div className="acts">
          <button
            type="button"
            className="btn solid"
            disabled={busy || wave !== null}
            title={
              wave
                ? 'Applying a green wave needs coordinated control, which this build does not have'
                : undefined
            }
            onClick={() => void act(() => actions.approve(detail.id))}
          >
            Approve
          </button>
          {rejecting ? (
            <>
              <input
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Reason (kept in the audit log)"
                aria-label="Reason for rejecting"
                style={{ minWidth: 260 }}
              />
              <button
                type="button"
                className="btn"
                disabled={busy || reason.trim().length < 3}
                onClick={() => void act(() => actions.reject(detail.id, reason.trim()))}
              >
                Confirm reject
              </button>
              <button type="button" className="btn ghost" onClick={() => setRejecting(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => setRejecting(true)}
            >
              Reject…
            </button>
          )}
          <button
            type="button"
            className="btn ghost"
            disabled={busy}
            onClick={() => void act(() => actions.snooze(detail.id))}
          >
            Snooze 1 h
          </button>
          <AskAi question="What needs my attention?" itemId={detail.id} />
          <span className="note">
            {wave
              ? 'Applying a green wave needs coordinated control, which this build does not have.'
              : 'Undo from the audit log for 24 h.'}
          </span>
          {error && <span className="err">{error}</span>}
        </div>
      ) : (
        <div className="acts">
          <span
            className={`done-stamp ${status === 'applied' || status === 'approved' ? 'ok' : 'no'}`}
          >
            {status.toUpperCase()}
            {data.decidedAt
              ? ` · ${new Date(String(data.decidedAt)).toLocaleTimeString('en-GB', {
                  timeZone: 'Asia/Dhaka',
                  hour: '2-digit',
                  minute: '2-digit',
                })}`
              : ''}
          </span>
          {data.reason ? <span className="note">“{String(data.reason)}”</span> : null}
          {status === 'applied' && data.canUndo ? (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void act(() => actions.undo(detail.id))}
            >
              Undo
            </button>
          ) : null}
          <AskAi question="What needs my attention?" itemId={detail.id} />
          {error && <span className="err">{error}</span>}
        </div>
      )}
    </>
  );
}

function sourceLabel(source: string): string {
  if (source === 'analyser') return 'Periodic analysis';
  if (source === 'assistant') return 'Asked in conversation';
  if (source === 'incident') return 'From an incident';
  if (source === 'review') return 'Periodic review';
  return source;
}

/* ----------------------------------------------------------------- incident */

interface Series {
  bucket: 'minute' | 'hour';
  labels: string[];
  rules: Array<{ rule: string; counts: number[] }>;
}

export function IncidentPane({ detail, actions, act, busy, error }: PaneProps) {
  const { session } = useSession();
  const mayDecide = session?.user.role === 'ADMIN';
  const data = detail.data;
  const steps = (data.steps as string[]) ?? [];
  const series = data.series as Series;
  const open = String(data.status) === 'open';
  const [draft, setDraft] = useState(String(data.draftWorkOrder ?? ''));
  const [team, setTeam] = useState('Field team A');

  const build = useCallback(
    (colors: Parameters<Parameters<typeof ChartCanvas>[0]['build']>[0]): ChartConfiguration => ({
      type: 'bar',
      data: {
        labels: series.labels.map((label) =>
          series.bucket === 'hour' ? fmtHour(label) : label.slice(11, 16)
        ),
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
    [series]
  );

  return (
    <>
      <Header
        detail={detail}
        extra={`${String(data.alertCount)} alerts · ${(data.rules as string[]).join(', ')}`}
      />

      {detail.junctions.length > 0 && (
        <div className="jchips">
          {detail.junctions.map((code) => (
            <span key={code}>{code}</span>
          ))}
        </div>
      )}

      {series.labels.length > 0 && (
        <Section label={`Alerts per ${series.bucket}`}>
          <div className="chartbox h200">
            <ChartCanvas
              build={build}
              ariaLabel={`Alerts per ${series.bucket} for this incident`}
            />
          </div>
        </Section>
      )}

      <Section label="What the agent thinks">
        <p>{String(data.analysis)}</p>
      </Section>

      {steps.length > 0 && (
        <Section label="Next steps">
          <ol>
            {steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        </Section>
      )}

      {open ? (
        <div className="sec wo">
          <div className="lbl">Draft work order · sent only when you click</div>
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            aria-label="Draft work order"
          />
          <div className="acts">
            <select
              value={team}
              onChange={(event) => setTeam(event.target.value)}
              aria-label="Assignee team"
            >
              <option>Field team A</option>
              <option>Field team B</option>
              <option>Platform team</option>
            </select>
            <button
              type="button"
              className="btn solid"
              disabled={busy || !mayDecide || draft.trim().length < 10}
              onClick={() => void act(() => actions.workOrder(detail.id, team, draft))}
            >
              Create work order
            </button>
            <AskAi question="What needs my attention?" itemId={detail.id} />
            <button
              type="button"
              className="btn ghost"
              disabled={busy || !mayDecide}
              onClick={() => void act(() => actions.close(detail.id))}
            >
              Close incident
            </button>
            {error && <span className="err">{error}</span>}
          </div>
        </div>
      ) : (
        <div className="acts">
          <span className="done-stamp ok">{String(data.status).toUpperCase()}</span>
          <AskAi question="What needs my attention?" itemId={detail.id} />
        </div>
      )}
    </>
  );
}

/* -------------------------------------------------------------------- alert */

export function AlertPane({ detail, actions, act, busy, error, onOpen }: PaneProps) {
  const data = detail.data;
  const rule = String(data.rule).replace(/_/g, ' ');
  const junctionId = String(data.junctionId);
  const opened = new Date(detail.time).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Dhaka',
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <>
      <Header detail={detail} extra={String(data.severity)} />

      <div className="triage">
        <b>Agent triage:</b> {String(data.triage)}
        {data.incidentId ? (
          <>
            {' '}
            <button
              type="button"
              className="linkbtn"
              onClick={() => onOpen(String(data.incidentId))}
            >
              Open the incident
            </button>
          </>
        ) : null}
      </div>

      <Section label="Timeline">
        <div className="tl">
          <div>
            <span className="mono">{opened}</span>
            <span>
              Opened · {rule} at {detail.junctions[0]} {String(data.junctionName ?? '')}
            </span>
          </div>
          {data.acknowledgedAt ? (
            <div>
              <span className="mono">
                {new Date(String(data.acknowledgedAt)).toLocaleTimeString('en-GB', {
                  timeZone: 'Asia/Dhaka',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
              <span>Acknowledged{data.ackNote ? ` · ${String(data.ackNote)}` : ''}</span>
            </div>
          ) : null}
          {data.resolvedAt ? (
            <div>
              <span className="mono">
                {new Date(String(data.resolvedAt)).toLocaleTimeString('en-GB', {
                  timeZone: 'Asia/Dhaka',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
              <span>Resolved</span>
            </div>
          ) : (
            <div>
              <span className="mono">now</span>
              <span>Still {detail.state}</span>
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
          Acknowledge
        </button>
        <Link className="btn ghost" href={`/app/map?junction=${encodeURIComponent(junctionId)}`}>
          Open junction
        </Link>
        <Link
          className="btn ghost"
          href={`/app/history?junction=${encodeURIComponent(junctionId)}`}
        >
          See history
        </Link>
        <AskAi question="What needs my attention?" itemId={detail.id} />
        {error && <span className="err">{error}</span>}
      </div>
    </>
  );
}

/* ----------------------------------------------------------------- decision */

export function DecisionPane({ detail, actions, act, busy, error }: PaneProps) {
  const data = detail.data;
  const open =
    (data.openApplied as Array<{ param: string; before: unknown; after: unknown }>) ?? [];
  const applied = data.applied as Record<string, unknown> | null;

  return (
    <>
      <Header
        detail={detail}
        extra={`${String(data.source)} · ${String(data.tokens)} tokens · $${Number(data.costUsd).toFixed(4)}`}
      />

      <Section label="What the model saw">
        <pre className="json">{JSON.stringify(data.input, null, 2)}</pre>
      </Section>

      <Section label="What it proposed">
        <pre className="json">
          {typeof data.proposed === 'string'
            ? data.proposed
            : JSON.stringify(data.proposed, null, 2)}
        </pre>
      </Section>

      <Section label="What was applied">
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
            Nothing.{' '}
            {data.rejectReason
              ? String(data.rejectReason)
              : applied && Object.keys(applied).length > 0
                ? 'It was applied and has since been undone.'
                : 'The proposal was never applied.'}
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
            Undo
          </button>
        )}
        {data.junctionId ? (
          <button
            type="button"
            className="btn ghost"
            disabled={busy}
            onClick={() => void act(() => actions.replay(String(data.junctionId)))}
          >
            Replay with current model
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
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button
          type="button"
          className="btn ghost"
          disabled={busy}
          onClick={() => void act(() => actions.regenerate())}
        >
          Regenerate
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
  closeIncident: (id: string) => Promise<unknown>;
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
      close: (id: string) => api.closeIncident(numeric(id)),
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
