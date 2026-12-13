'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { DeskCommand, Lock } from '@/lib/junction/socket';
import type { GeometryLeg } from '@/lib/sim/junctionGeometry';
import type { Mode } from '@/lib/sim/types';

const MODES: Mode[] = ['fixed', 'actuated', 'manual', 'ai'];
/** Starting demand per approach; matches the backend's live default (DEFAULT_DEMAND[0]). */
const DEFAULT_APPROACH_DEMAND = 20;

interface ControlModeCardProps {
  /** The mode the junction is running in, or undefined before the first tick. */
  mode: Mode | undefined;
  connected: boolean;
  command: (command: DeskCommand) => void;
  takeControl: () => void;
  releaseControl: () => void;
  /** The account may command this junction at all. */
  controllable: boolean;
  /** Nothing else holds the junction, and the account may command it. */
  canCommand: boolean;
  /** Holding phases by hand is its own permission. */
  mayManual: boolean;
  lock: Lock | null;
  holdsLock: boolean;
  legs: GeometryLeg[];
}

/**
 * Switching the junction's mode, advancing a phase, taking control of it and
 * the simulation controls behind a disclosure. The desk and the junction's
 * timing page both show it, so the permission rules live here once: Manual
 * needs its own permission, and commanding needs the junction and the lock.
 */
export function ControlModeCard({
  mode,
  connected,
  command,
  takeControl,
  releaseControl,
  controllable,
  canCommand,
  mayManual,
  lock,
  holdsLock,
  legs,
}: ControlModeCardProps) {
  const t = useTranslations('desk');
  const [lockedNote, setLockedNote] = useState<string | null>(null);
  const [simOpen, setSimOpen] = useState(false);
  const [demand, setDemand] = useState<number[]>([]);
  const [preemptLeg, setPreemptLeg] = useState(0);

  useEffect(() => {
    setDemand(legs.map(() => DEFAULT_APPROACH_DEMAND));
  }, [legs]);

  return (
    <section className="panel">
      <div className="panel-h">
        <span className="t">{t('control')}</span>
        <span className="r">
          <span className={`dot ${connected ? 'online' : 'offline'}`} />
          {connected ? t('live') : t('offline')}
        </span>
      </div>
      <div className="panel-b grid gap-3">
        <div className="flex flex-wrap gap-1.5">
          {MODES.map((m) => {
            const locked = m === 'manual' && !mayManual;
            return (
              <button
                key={m}
                type="button"
                className={`toggle ${mode === m ? 'on' : ''}`}
                aria-pressed={mode === m}
                aria-disabled={locked || undefined}
                disabled={!canCommand}
                title={locked ? t('mode.manualNeedsPermission') : undefined}
                onClick={() => {
                  if (locked) {
                    setLockedNote(t('mode.manualNeedsPermission'));
                    return;
                  }
                  setLockedNote(null);
                  command({ kind: 'setMode', mode: m });
                }}
              >
                {t(`mode.${m}`)}
              </button>
            );
          })}
        </div>
        {lockedNote && (
          <p className="text-[12px] text-faint" role="status">
            {lockedNote}
          </p>
        )}
        <div className="flex items-center justify-between gap-3">
          <span className="lbl">{t('phase')}</span>
          <button
            type="button"
            className="btn solid"
            disabled={!canCommand}
            onClick={() => command({ kind: 'advancePhase' })}
          >
            {t('advance')}
          </button>
        </div>
        <div className="border-t-2 border-rule-2 pt-2.5">
          {!controllable && <div className="lbl">{t('viewOnly')}</div>}
          {controllable && !lock && (
            <button type="button" className="btn" onClick={takeControl}>
              {t('takeControl')}
            </button>
          )}
          {controllable && lock && holdsLock && (
            <div className="flex items-center justify-between gap-3">
              <span className="lbl text-accent">{t('youHoldControl')}</span>
              <button type="button" className="btn" onClick={releaseControl}>
                {t('release')}
              </button>
            </div>
          )}
          {controllable && lock && !holdsLock && (
            <div className="lbl">{t('heldBy', { name: lock.username })}</div>
          )}
        </div>
        <div className="border-t-2 border-rule-2 pt-2.5">
          <button
            type="button"
            className="btn ghost"
            aria-expanded={simOpen}
            onClick={() => setSimOpen((v) => !v)}
          >
            {simOpen ? t('hideSimulation') : t('showSimulation')}
          </button>
          {simOpen && (
            <div className="mt-3 grid gap-2">
              <div className="lbl">{t('demand')}</div>
              {legs.map((leg) => (
                <label key={leg.i} className="flex items-center gap-3 text-[12px] text-ink-2">
                  <span className="w-8 shrink-0">{leg.name}</span>
                  <input
                    type="range"
                    min={0}
                    max={120}
                    value={demand[leg.i] ?? DEFAULT_APPROACH_DEMAND}
                    disabled={!canCommand}
                    onChange={(e) => {
                      const next = legs.map((_, i) => demand[i] ?? DEFAULT_APPROACH_DEMAND);
                      next[leg.i] = Number(e.target.value);
                      setDemand(next);
                      command({ kind: 'setDemand', demand: next });
                    }}
                    className="h-1 flex-1 accent-[var(--mint-2)]"
                  />
                </label>
              ))}
              <div className="mt-2 flex items-center gap-2">
                <select
                  value={preemptLeg}
                  onChange={(e) => setPreemptLeg(Number(e.target.value))}
                  aria-label={t('preemptApproach')}
                  className="h-7 border-b-2 border-rule bg-transparent text-[12px] outline-none"
                >
                  {legs.map((leg) => (
                    <option key={leg.i} value={leg.i} className="bg-surface">
                      {leg.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn"
                  disabled={!canCommand}
                  onClick={() => command({ kind: 'preempt', leg: preemptLeg })}
                >
                  {t('preempt')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
