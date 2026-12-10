'use client';

import { useEffect, useRef, type RefObject } from 'react';
import type { Chart, ChartConfiguration } from 'chart.js';
import { applyChartDefaults, chartColors, type ChartColors } from './theme';

interface ChartCanvasProps {
  /**
   * Builds the chart from the current palette. Must be memoised by the caller
   * (useCallback/useMemo over its inputs): a new identity rebuilds the chart.
   */
  build: (colors: ChartColors) => ChartConfiguration;
  /** Receives the live instance, so a caller can redraw without rebuilding. */
  instanceRef?: RefObject<Chart | null>;
  className?: string;
  ariaLabel?: string;
}

/**
 * A thin wrapper over Chart.js, the same shape as `CH.make` in the demos:
 * `build` is re-run when the theme changes, and the previous instance is
 * destroyed first so two charts never share a canvas.
 *
 * Chart.js is imported inside the effect so it only reaches the browser, and
 * only on the pages that draw a chart.
 */
export function ChartCanvas({ build, instanceRef, className, ariaLabel }: ChartCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let alive = true;
    let generation = 0;
    let instance: Chart | null = null;

    const create = () => {
      const mine = ++generation;
      instance?.destroy();
      instance = null;
      if (instanceRef) instanceRef.current = null;

      void import('chart.js/auto').then(({ default: ChartCtor }) => {
        if (!alive || mine !== generation) return;
        const colors = chartColors(canvas);
        applyChartDefaults(ChartCtor, colors);
        instance = new ChartCtor(canvas, build(colors));
        if (instanceRef) instanceRef.current = instance;
      });
    };

    create();

    // The theme attribute is written by a parent effect, which runs after this
    // one, so the rebuild is driven by the attribute itself rather than by a
    // mode prop that would still be one render behind.
    const observer = new MutationObserver(create);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });

    return () => {
      alive = false;
      observer.disconnect();
      instance?.destroy();
      instance = null;
      if (instanceRef) instanceRef.current = null;
    };
  }, [build, instanceRef]);

  return <canvas ref={canvasRef} className={className} role="img" aria-label={ariaLabel} />;
}
