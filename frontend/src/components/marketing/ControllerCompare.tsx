'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { usePrefersReducedMotion, useRafLoop } from './hooks';
import { Demand, Junction, SIM_SPEED } from './sim/junction';
import { drawJunction, JUNCTION_SIZE, makeBackground } from './sim/render';

const PREWARM_SECONDS = 60;
const METER_INTERVAL_MS = 100;

function createRun() {
  const demand = new Demand(Math.floor(Math.random() * 1e9));
  const fixed = new Junction('fixed');
  const adaptive = new Junction('adaptive');
  // Pre-warm, so the first frame compares two junctions that have both been
  // running rather than two empty ones.
  for (let t = 0; t < PREWARM_SECONDS; t += 0.05) {
    const arrivals = demand.tick(0.05);
    fixed.step(0.05, arrivals);
    adaptive.step(
      0.05,
      arrivals.map((v) => ({ ...v }))
    );
  }
  return { demand, fixed, adaptive };
}

/**
 * One demand stream fed into two controllers. The comparison is only fair
 * because both junctions see exactly the same arrivals.
 */
export function ControllerCompare() {
  const t = useTranslations('marketing.compare');
  const reduced = usePrefersReducedMotion();

  const rootRef = useRef<HTMLDivElement | null>(null);
  const fixedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const adaptiveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const background = useRef<HTMLCanvasElement | null>(null);
  const run = useRef(createRun());
  const lastMeter = useRef(0);

  const fixedWaitRef = useRef<HTMLSpanElement | null>(null);
  const fixedQueueRef = useRef<HTMLSpanElement | null>(null);
  const adaptiveWaitRef = useRef<HTMLSpanElement | null>(null);
  const adaptiveQueueRef = useRef<HTMLSpanElement | null>(null);

  const frame = useCallback((dt: number, now: number) => {
    const r = run.current;
    if (dt > 0) {
      const arrivals = r.demand.tick(dt * SIM_SPEED);
      r.fixed.step(dt * SIM_SPEED, arrivals);
      r.adaptive.step(
        dt * SIM_SPEED,
        arrivals.map((v) => ({ ...v }))
      );
    }

    if (!background.current) background.current = makeBackground(11);
    if (fixedCanvasRef.current) drawJunction(fixedCanvasRef.current, r.fixed, background.current);
    if (adaptiveCanvasRef.current) {
      drawJunction(adaptiveCanvasRef.current, r.adaptive, background.current);
    }

    if (dt === 0 || now - lastMeter.current >= METER_INTERVAL_MS) {
      lastMeter.current = now;
      const write = (el: HTMLSpanElement | null, value: string) => {
        if (el && el.textContent !== value) el.textContent = value;
      };
      write(fixedWaitRef.current, String(Math.round(r.fixed.avgWait())));
      write(fixedQueueRef.current, String(r.fixed.total()));
      write(adaptiveWaitRef.current, String(Math.round(r.adaptive.avgWait())));
      write(adaptiveQueueRef.current, String(r.adaptive.total()));
    }
  }, []);

  const { renderOnce } = useRafLoop({ ref: rootRef, active: !reduced, frame });

  useEffect(() => {
    renderOnce();
  }, [renderOnce]);

  const reset = useCallback(() => {
    run.current = createRun();
    renderOnce();
  }, [renderOnce]);

  const meter = (label: string, ref: React.RefObject<HTMLSpanElement | null>, unit?: string) => (
    <div className="meter">
      <div className="k">{label}</div>
      <div className="v">
        <span ref={ref}>0</span>
        {unit ? <small>{unit}</small> : null}
      </div>
    </div>
  );

  return (
    <>
      <div className="cmp" ref={rootRef}>
        <div className="win before">
          <div className="win-bar">
            <span>{t('fixedTitle')}</span>
            <span className="dots">
              <i />
              <i />
              <i />
            </span>
          </div>
          <div className="win-body">
            <canvas
              ref={fixedCanvasRef}
              className="px"
              width={JUNCTION_SIZE}
              height={JUNCTION_SIZE}
              role="img"
              aria-label={t('fixedLabel')}
            />
          </div>
          <div className="meters">
            {meter(t('avgWait'), fixedWaitRef, 's')}
            {meter(t('waitingNow'), fixedQueueRef)}
          </div>
        </div>

        <div className="win after">
          <div className="win-bar">
            <span>{t('adaptiveTitle')}</span>
            <span className="dots">
              <i />
              <i />
              <i />
            </span>
          </div>
          <div className="win-body">
            <canvas
              ref={adaptiveCanvasRef}
              className="px"
              width={JUNCTION_SIZE}
              height={JUNCTION_SIZE}
              role="img"
              aria-label={t('adaptiveLabel')}
            />
          </div>
          <div className="meters">
            {meter(t('avgWait'), adaptiveWaitRef, 's')}
            {meter(t('waitingNow'), adaptiveQueueRef)}
          </div>
        </div>
      </div>

      <div className="wide-callout">
        <span className="mark" aria-hidden="true">
          ▶
        </span>
        {t('callout')}
      </div>

      <div className="foot">
        <span>{t('footLeft')}</span>
        <span>
          <button type="button" className="btn sm" style={{ height: 28 }} onClick={reset}>
            {t('runAgain')}
          </button>
        </span>
      </div>
    </>
  );
}
