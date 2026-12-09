'use client';

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { usePrefersReducedMotion, useRafLoop } from './hooks';
import { APPROACHES, Demand, Junction, SIM_SPEED, TIMING, type Approach } from './sim/junction';
import { drawJunction, JUNCTION_SIZE, makeBackground } from './sim/render';

const SQUARES_PER_LANE = 10;
const PANEL_INTERVAL_MS = 100;

function createJunction(): { junction: Junction; demand: Demand } {
  const junction = new Junction('adaptive');
  const demand = new Demand(42);
  junction.surge('N', 8);
  junction.surge('E', 4);
  junction.surge('W', 2);
  return { junction, demand };
}

function writeLog(el: HTMLDivElement, lines: readonly string[]): void {
  el.textContent = '';
  lines.forEach((line, i) => {
    const split = line.indexOf('  ');
    const stamp = document.createElement('b');
    stamp.textContent = split > 0 ? line.slice(0, split) : line;
    el.append(stamp);
    if (split > 0) el.append(line.slice(split));
    if (i < lines.length - 1) el.append(document.createElement('br'));
  });
}

/**
 * The flagship section: one live junction, the lane densities that drive it,
 * and the controller's own log. The panel is plain text rather than a canvas so
 * a screen reader gets the numbers.
 *
 * Panel DOM is written through refs on a 100 ms cadence instead of through
 * React state, so a 60 fps canvas does not re-render the tree 60 times a second.
 */
export function AdaptiveJunction() {
  const t = useTranslations('marketing.adaptive');
  const reduced = usePrefersReducedMotion();

  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const background = useRef<HTMLCanvasElement | null>(null);
  const model = useRef<{ junction: Junction; demand: Demand } | null>(null);
  const lastPanel = useRef(0);

  const laneRefs = useRef<(HTMLDivElement | null)[]>([]);
  const subRefs = useRef<(HTMLDivElement | null)[]>([]);
  const valRefs = useRef<(HTMLDivElement | null)[]>([]);
  const moreRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const squareRefs = useRef<(HTMLElement | null)[]>([]);
  const phaseLabelRef = useRef<HTMLSpanElement | null>(null);
  const phaseTimeRef = useRef<HTMLSpanElement | null>(null);
  const progressRef = useRef<HTMLElement | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);

  if (!model.current) model.current = createJunction();

  const laneNames = useMemo<Record<Approach, string>>(
    () => ({ N: t('lanes.N'), E: t('lanes.E'), S: t('lanes.S'), W: t('lanes.W') }),
    [t]
  );
  const intervals = useMemo(
    () => ({
      green: t('intervals.green'),
      resting: t('intervals.resting'),
      yellow: t('intervals.yellow'),
      allRed: t('intervals.allRed'),
    }),
    [t]
  );
  const empty = t('empty');
  const skip = t('skip');

  const writePanel = useCallback(
    (j: Junction) => {
      let top = -1;
      let topQueue = 0;
      APPROACHES.forEach((_, i) => {
        if (j.queue(i) > topQueue) {
          topQueue = j.queue(i);
          top = i;
        }
      });

      APPROACHES.forEach((_, i) => {
        const n = j.queue(i);
        laneRefs.current[i]?.classList.toggle('go', j.phase === i && j.interval === 'G');
        laneRefs.current[i]?.classList.toggle('amber', j.phase === i && j.interval === 'Y');
        laneRefs.current[i]?.classList.toggle('top', i === top && n > 0);

        const sub = subRefs.current[i];
        if (sub) {
          const value = n === 0 ? empty : t('carsWaiting', { count: n });
          if (sub.textContent !== value) sub.textContent = value;
        }

        for (let k = 0; k < SQUARES_PER_LANE; k++) {
          squareRefs.current[i * SQUARES_PER_LANE + k]?.classList.toggle('f', k < n);
        }

        const more = moreRefs.current[i];
        if (more) {
          const value = n > SQUARES_PER_LANE ? `+${n - SQUARES_PER_LANE}` : '';
          if (more.textContent !== value) more.textContent = value;
        }

        const val = valRefs.current[i];
        if (val) {
          const value = n === 0 && j.phase !== i ? skip : `${Math.round(j.greenFor(i))}s`;
          if (val.textContent !== value) val.textContent = value;
        }
      });

      const interval =
        j.interval === 'G'
          ? j.resting
            ? intervals.resting
            : intervals.green
          : j.interval === 'Y'
            ? intervals.yellow
            : intervals.allRed;

      const label = phaseLabelRef.current;
      if (label) {
        const value = t('phaseLabel', {
          phase: j.phase + 1,
          lane: laneNames[APPROACHES[j.phase]],
          interval,
        });
        if (label.textContent !== value) label.textContent = value;
      }

      const limit =
        j.interval === 'G'
          ? j.greenFor(j.phase)
          : j.interval === 'Y'
            ? TIMING.yellow
            : TIMING.allred;
      const time = phaseTimeRef.current;
      if (time) {
        const value = `${Math.min(j.it, limit).toFixed(1)} / ${Math.round(limit)}s`;
        if (time.textContent !== value) time.textContent = value;
      }

      const progress = progressRef.current;
      if (progress) {
        progress.style.width = `${Math.min(100, (j.it / limit) * 100)}%`;
        progress.className = j.interval === 'G' ? '' : j.interval === 'Y' ? 'amber' : 'red';
      }

      if (logRef.current) writeLog(logRef.current, j.logs);
    },
    [empty, intervals, laneNames, skip, t]
  );

  const frame = useCallback(
    (dt: number, now: number) => {
      const m = model.current;
      if (!m) return;
      if (dt > 0) m.junction.step(dt * SIM_SPEED, m.demand.tick(dt * SIM_SPEED));

      const canvas = canvasRef.current;
      if (canvas) {
        if (!background.current) background.current = makeBackground(7);
        drawJunction(canvas, m.junction, background.current);
      }

      if (dt === 0 || now - lastPanel.current >= PANEL_INTERVAL_MS) {
        lastPanel.current = now;
        writePanel(m.junction);
      }
    },
    [writePanel]
  );

  const { renderOnce } = useRafLoop({ ref: rootRef, active: !reduced, frame });

  useEffect(() => {
    renderOnce();
  }, [renderOnce]);

  const surge = useCallback(
    (a: Approach) => {
      const m = model.current;
      if (!m) return;
      m.junction.surge(a, 7);
      m.junction.log(`SURGE — ${a === 'N' ? 'NORTH' : 'EAST'} +7`);
      renderOnce();
    },
    [renderOnce]
  );

  const reset = useCallback(() => {
    model.current = createJunction();
    renderOnce();
  }, [renderOnce]);

  return (
    <div className="flag-grid" ref={rootRef}>
      <div>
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
              width={JUNCTION_SIZE}
              height={JUNCTION_SIZE}
              role="img"
              aria-label={t('canvasLabel')}
            />
          </div>
        </div>
        <div className="controls">
          <button type="button" className="btn sm" onClick={() => surge('N')}>
            {t('controls.surgeNorth')}
          </button>
          <button type="button" className="btn sm" onClick={() => surge('E')}>
            {t('controls.surgeEast')}
          </button>
          <button type="button" className="btn sm" onClick={reset}>
            {t('controls.reset')}
          </button>
        </div>
      </div>

      <div>
        <div className="lane-head">
          <span>{t('columns.lane')}</span>
          <span>{t('columns.waiting')}</span>
          <span style={{ textAlign: 'right' }}>{t('columns.green')}</span>
        </div>

        {APPROACHES.map((a, i) => (
          <div
            className="lane"
            key={a}
            ref={(el) => {
              laneRefs.current[i] = el;
            }}
          >
            <div>
              <div className="nm">
                <span className="lamp" />
                {t('laneName', { lane: laneNames[a] })}
              </div>
              <div
                className="sub"
                ref={(el) => {
                  subRefs.current[i] = el;
                }}
              />
            </div>
            <div className="squares">
              {Array.from({ length: SQUARES_PER_LANE }, (_, k) => (
                <i
                  key={k}
                  ref={(el) => {
                    squareRefs.current[i * SQUARES_PER_LANE + k] = el;
                  }}
                />
              ))}
              <span
                className="more"
                ref={(el) => {
                  moreRefs.current[i] = el;
                }}
              />
            </div>
            <div
              className="val"
              ref={(el) => {
                valRefs.current[i] = el;
              }}
            />
          </div>
        ))}

        <div className="phasebox">
          <div className="row1">
            <span ref={phaseLabelRef} />
            <span ref={phaseTimeRef} />
          </div>
          <div className="prog">
            <i ref={progressRef} />
          </div>
          <div className="log" ref={logRef} />
        </div>

        <div className="callout">{t('callout')}</div>
      </div>
    </div>
  );
}
