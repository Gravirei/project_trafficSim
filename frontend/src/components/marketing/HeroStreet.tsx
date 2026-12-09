'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { usePrefersReducedMotion, useRafLoop } from './hooks';
import { HERO_H, HERO_W, HeroStreet, type HeroSignal } from './sim/render';

const SIGNAL_KEY: Record<HeroSignal, 'g' | 'y' | 'r'> = { G: 'g', Y: 'y', R: 'r' };

/**
 * The adaptive pitch. The street on the right and the three readout boxes on
 * the left are the same model, so the numbers are read off the scene rather
 * than invented for the page.
 *
 * Under `prefers-reduced-motion` the scene renders a single static frame, so
 * the street is stepped forward a few seconds first: an empty road would read
 * as a broken canvas rather than a calm one.
 */
export function HeroStreetSection({ children }: { children: ReactNode }) {
  const t = useTranslations('marketing.pitch');
  const reduced = usePrefersReducedMotion();

  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const signalRef = useRef<HTMLSpanElement | null>(null);
  const waitingRef = useRef<HTMLSpanElement | null>(null);
  const nextRef = useRef<HTMLSpanElement | null>(null);
  const street = useRef<HeroStreet | null>(null);

  if (!street.current) street.current = new HeroStreet();

  const signalNames = { g: t('readout.green'), y: t('readout.yellow'), r: t('readout.red') };
  const now = t('readout.now');

  const frame = (dt: number, time: number) => {
    const scene = street.current;
    if (!scene) return;
    if (dt > 0) scene.step(dt);

    const g = canvasRef.current?.getContext('2d');
    if (g) scene.draw(g, time);

    const signal = signalRef.current;
    if (signal) {
      const k = SIGNAL_KEY[scene.signal];
      signal.dataset.k = k;
      const label = signalNames[k];
      if (signal.textContent !== label) signal.textContent = label;
    }
    const waiting = waitingRef.current;
    if (waiting) {
      const value = String(scene.waiting());
      if (waiting.textContent !== value) waiting.textContent = value;
    }
    const next = nextRef.current;
    if (next) {
      const value =
        scene.signal === 'G' ? now : `${Math.max(0, scene.secondsToGreen()).toFixed(1)}s`;
      if (next.textContent !== value) next.textContent = value;
    }
  };

  const { renderOnce } = useRafLoop({ ref: rootRef, active: !reduced, frame });

  useEffect(() => {
    if (reduced) {
      const scene = street.current;
      if (scene) for (let i = 0; i < 120; i++) scene.step(0.05);
    }
    renderOnce();
  }, [reduced, renderOnce]);

  return (
    <div className="hero-grid" ref={rootRef}>
      <div>
        {children}
        <div className="readout" aria-live="off">
          <div className="ro">
            <span className="k">{t('readout.signal')}</span>
            <span className="v" ref={signalRef} data-k="g">
              {signalNames.g}
            </span>
          </div>
          <div className="ro">
            <span className="k">{t('readout.waiting')}</span>
            <span className="v" ref={waitingRef}>
              0
            </span>
          </div>
          <div className="ro">
            <span className="k">{t('readout.next')}</span>
            <span className="v" ref={nextRef}>
              {now}
            </span>
          </div>
        </div>
        <p className="ro-note">{t('note')}</p>
      </div>

      <div className="win">
        <div className="win-bar">
          <span>{t('windowTitle')}</span>
          <span className="dots">
            <i />
            <i />
            <i />
          </span>
        </div>
        <div className="win-body">
          <canvas
            ref={canvasRef}
            className="px"
            width={HERO_W}
            height={HERO_H}
            role="img"
            aria-label={t('canvasLabel')}
          />
        </div>
        <div className="win-foot">
          <div className="pills">
            <i style={{ width: 38, background: 'var(--mint)' }} />
            <i style={{ width: 10, background: 'var(--pink)' }} />
          </div>
          <div className="lines">
            <i />
            <i />
          </div>
        </div>
      </div>
    </div>
  );
}
