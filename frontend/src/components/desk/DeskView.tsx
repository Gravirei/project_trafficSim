'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useAppearance } from '@/components/appearance/AppearanceProvider';
import { useSession } from '@/components/auth/SessionProvider';
import { useJunctionFeed } from './useJunctionFeed';
import { AiPanel } from './AiPanel';
import { toRenderState } from '@/lib/junction/socket';
import { buildStaticLayer } from '@/lib/sim/render-static';
import { drawFrame } from '@/lib/sim/render-dynamic';
import { SZ } from '@/lib/sim/constants';
import type { Mode } from '@/lib/sim/types';

const MODES: Mode[] = ['fixed', 'actuated', 'manual', 'ai'];

export function DeskView({ junctionId }: { junctionId: string }) {
  const t = useTranslations('desk');
  const { mode: appearance } = useAppearance();
  const { session, status } = useSession();
  const feed = useJunctionFeed(junctionId);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const staticLayer = useRef<HTMLCanvasElement | null>(null);
  const [simControlsOpen, setSimControlsOpen] = useState(false);
  const [demand, setDemand] = useState<number[]>([]);
  const [preemptLeg, setPreemptLeg] = useState(0);

  // The renderer's `night` flag selects the dark canvas, so it follows the
  // operator's dark appearance rather than their light one.
  const night = appearance === 'dark';

  // The road surface never changes, so it is painted once per definition. It
  // must not wait for the first tick or the canvas stays blank.
  useEffect(() => {
    if (!feed.def || !feed.paths) return;
    staticLayer.current = buildStaticLayer(toRenderState(feed.def, null, feed.paths, night));
  }, [feed.def, feed.paths, night]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !feed.def || !feed.paths || !feed.snapshot) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = SZ * dpr;
    canvas.height = SZ * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    drawFrame(
      ctx,
      staticLayer.current,
      toRenderState(feed.def, feed.snapshot, feed.paths, night),
      dpr
    );
  }, [feed.def, feed.paths, feed.snapshot, night]);

  // Fails closed: while the session is still loading there is no evidence the
  // operator may command this junction, so the controls stay disabled.
  const controllable = useMemo(() => {
    if (!session) return false;
    const ids = session.controllableJunctionIds;
    return ids === null || ids.includes(junctionId);
  }, [session, junctionId]);

  const lock = feed.presence?.lock ?? null;
  const holdsLock = lock?.userId === session?.user.id;
  const canCommand =
    status === 'ready' && controllable && (!lock || holdsLock || session?.user.role === 'ADMIN');

  if (!feed.def) {
    return (
      <div className="grid h-screen place-items-center">
        <p className="text-[13px] text-faint">{feed.error ?? t('connecting')}</p>
      </div>
    );
  }

  const snapshot = feed.snapshot;
  const phase = feed.def.phases[snapshot?.phase ?? 0];

  return (
    <div className="grid h-screen grid-cols-[320px_minmax(0,1fr)_320px] bg-bg">
      {/* control rail */}
      <aside className="flex flex-col overflow-y-auto border-r border-hair px-7 py-6">
        <div>
          <div className="mono text-[11px] text-accent">{feed.def.code}</div>
          <div className="mt-1 text-[22px] font-light tracking-[-0.02em]">{feed.def.name}</div>
          <div className="lbl mt-1.5">
            {feed.def.shape} · {feed.def.legs.length} {t('approaches')}
          </div>
          <div className="mt-4 flex items-center gap-3">
            <span className="lbl">{snapshot?.mode ?? '—'}</span>
            <span className="pill">
              <span className={`dot ${feed.connected ? 'bg-ok' : 'bg-fault'}`} />
              {feed.connected ? t('live') : t('offline')}
            </span>
          </div>
        </div>

        <div className="mt-8 border-t border-hair pt-6">
          <div className="lbl">{t('control')}</div>
          <div className="mt-3 flex items-center gap-4">
            {MODES.map((m) => (
              <button
                key={m}
                type="button"
                disabled={!canCommand}
                onClick={() => feed.command({ kind: 'setMode', mode: m })}
                className={`text-[13px] transition-colors disabled:opacity-35 ${
                  snapshot?.mode === m ? 'text-fg' : 'text-faint hover:text-fg'
                }`}
              >
                {t(`mode.${m}`)}
              </button>
            ))}
          </div>

          <div className="mt-6 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="lbl">{t('phase')}</div>
              <div className="mt-1 truncate text-[13px]">{phase?.name ?? '—'}</div>
            </div>
            <button
              type="button"
              disabled={!canCommand}
              onClick={() => feed.command({ kind: 'advancePhase' })}
              className="gw-btn shrink-0"
            >
              {t('advance')}
            </button>
          </div>
        </div>

        <div className="mt-6 border-t border-hair pt-6">
          {!controllable && <div className="lbl">{t('viewOnly')}</div>}
          {controllable && !lock && (
            <button
              type="button"
              onClick={feed.takeControl}
              className="text-[12.5px] text-muted transition-colors hover:text-fg"
            >
              {t('takeControl')}
            </button>
          )}
          {controllable && lock && holdsLock && (
            <div className="flex items-center justify-between">
              <span className="lbl text-accent">{t('youHoldControl')}</span>
              <button
                type="button"
                onClick={feed.releaseControl}
                className="text-[12.5px] text-faint transition-colors hover:text-fg"
              >
                {t('release')}
              </button>
            </div>
          )}
          {controllable && lock && !holdsLock && (
            <div className="lbl">{t('heldBy', { name: lock.username })}</div>
          )}
        </div>

        <div className="mt-6 border-t border-hair pt-6">
          <button
            type="button"
            onClick={() => setSimControlsOpen((prev) => !prev)}
            className="text-[12px] text-faint transition-colors hover:text-fg"
          >
            {simControlsOpen ? t('hideSimulation') : t('showSimulation')}
          </button>
          {simControlsOpen && (
            <div className="mt-4">
              <div className="lbl">{t('demand')}</div>
              <div className="mt-3 space-y-2.5">
                {feed.def.legs.map((_, leg) => (
                  <label key={leg} className="flex items-center gap-3 text-[12px] text-muted">
                    <span className="w-8 shrink-0">{feed.def!.legNames[leg]}</span>
                    <input
                      type="range"
                      min={0}
                      max={120}
                      value={demand[leg] ?? 40}
                      disabled={!canCommand}
                      onChange={(e) => {
                        const next = feed.def!.legs.map((__, i) => demand[i] ?? 40);
                        next[leg] = Number(e.target.value);
                        setDemand(next);
                        feed.command({ kind: 'setDemand', demand: next });
                      }}
                      className="h-1 flex-1 accent-[var(--accent)]"
                    />
                  </label>
                ))}
              </div>
              <div className="mt-4 flex items-center gap-3">
                <select
                  value={preemptLeg}
                  onChange={(e) => setPreemptLeg(Number(e.target.value))}
                  aria-label={t('preemptApproach')}
                  className="h-7 border-b border-hair2 bg-transparent text-[12px] outline-none focus:border-accent"
                >
                  {feed.def.legs.map((_, leg) => (
                    <option key={leg} value={leg} className="bg-bg">
                      {feed.def!.legNames[leg]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!canCommand}
                  onClick={() => feed.command({ kind: 'preempt', leg: preemptLeg })}
                  className="text-[12px] text-muted transition-colors hover:text-fault disabled:opacity-35"
                >
                  {t('preempt')}
                </button>
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* canvas */}
      <div className="grid place-items-center overflow-hidden p-6">
        <div className="gw-win">
          <div className="gw-win-bar">
            <span>
              {feed.def.code} · {feed.def.name}
            </span>
            <span className="gw-dots">
              <i />
              <i />
              <i />
            </span>
          </div>
          <div className="gw-win-body">
            <canvas
              ref={canvasRef}
              style={{ width: 'min(100%, calc(100vh - 9rem))', aspectRatio: '1 / 1' }}
              aria-label={t('canvasLabel', { code: feed.def.code, name: feed.def.name })}
            />
          </div>
        </div>
      </div>

      {/* telemetry rail */}
      <aside className="overflow-y-auto border-l border-hair px-7 py-6">
        <div className="lbl">{t('queueDepth')}</div>
        <div className="mt-3 space-y-2">
          {(snapshot?.queues ?? []).map((depth, leg) => (
            <div key={leg} className="flex items-center gap-3">
              <span className="w-8 shrink-0 text-[12px] text-faint">{feed.def!.legNames[leg]}</span>
              <div className="bar flex-1">
                <i
                  style={{
                    width: `${Math.min(100, depth * 6)}%`,
                    background:
                      depth > 12 ? 'var(--fault)' : depth > 6 ? 'var(--warn)' : 'var(--accent)',
                  }}
                />
              </div>
              <span className="mono w-6 text-right text-[11.5px] text-muted">{depth}</span>
            </div>
          ))}
        </div>

        <div className="mt-6 grid grid-cols-2 gap-x-6 gap-y-4 border-t border-hair pt-5">
          <div>
            <div className="numeral text-[24px]">{snapshot?.served ?? 0}</div>
            <div className="lbl mt-1">{t('served')}</div>
          </div>
          <div>
            <div className="numeral text-[24px]">{snapshot?.waitAvg ?? 0}s</div>
            <div className="lbl mt-1">{t('avgWait')}</div>
          </div>
        </div>

        <div className="mt-6 border-t border-hair pt-5">
          <div className="lbl">{t('viewers')}</div>
          <div className="mt-2 space-y-1">
            {(feed.presence?.viewers ?? []).map((viewer, i) => (
              <div key={`${viewer.userId}-${i}`} className="text-[12.5px] text-muted">
                {viewer.username}
                <span className="ml-2 text-[11px] text-faint">{viewer.role}</span>
              </div>
            ))}
            {(feed.presence?.viewers.length ?? 0) === 0 && (
              <div className="text-[12px] text-faint">{t('noViewers')}</div>
            )}
          </div>
        </div>

        <AiPanel junctionId={junctionId} canCommand={canCommand} />

        <div className="mt-6 border-t border-hair pt-5">
          <div className="lbl">{t('eventLog')}</div>
          <div className="mt-2 max-h-40 space-y-1 overflow-y-auto">
            {feed.logs
              .slice(-10)
              .reverse()
              .map((entry, i) => (
                <div key={`${entry.t}-${i}`} className="mono truncate text-[11px] text-faint">
                  {entry.t} {entry.msg}
                </div>
              ))}
          </div>
        </div>
      </aside>
    </div>
  );
}
