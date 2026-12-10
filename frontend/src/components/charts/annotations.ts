/**
 * Vertical annotation lines on a category x-axis, ported from
 * prototypes/console/charts.js.
 *
 * A controller release is a labelled dashed line; a backend restart is a short
 * tick on the time axis, because 28 junctions restarting together is one event
 * and a label for each would bury the series.
 */
import type { ChartType, Plugin } from 'chart.js';

export interface AnnotationLine {
  /** Index of the category the line sits in. */
  index: number;
  /** How far into the gap to the next category, 0–1. */
  frac?: number;
  label?: string;
  color: string;
  dash?: number[];
  /** Stacks labels that would otherwise overlap. */
  row?: number;
  /** A minor event: a tick on the axis, no label. */
  tick?: boolean;
}

declare module 'chart.js' {
  // The type parameter has to be declared for the merge to match Chart.js's
  // own declaration, even though this plugin does not vary by chart type.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface PluginOptionsByType<TType extends ChartType> {
    gwAnnotations?: { lines: AnnotationLine[] };
  }
}

export const annotationsPlugin: Plugin = {
  id: 'gwAnnotations',
  afterDatasetsDraw(chart, _args, opts) {
    const lines = (opts as { lines?: AnnotationLine[] } | undefined)?.lines;
    if (!lines || lines.length === 0) return;

    const {
      ctx,
      chartArea: area,
      scales: { x },
    } = chart;
    const step = x.getPixelForValue(1) - x.getPixelForValue(0);

    for (const line of lines) {
      const px = x.getPixelForValue(line.index) + (line.frac || 0) * step;
      if (px < area.left || px > area.right) continue;

      ctx.save();
      if (line.tick) {
        ctx.fillStyle = line.color;
        ctx.fillRect(px - 1, area.bottom - 10, 2, 10);
        ctx.restore();
        continue;
      }

      ctx.strokeStyle = line.color;
      ctx.lineWidth = 2;
      ctx.setLineDash(line.dash || []);
      ctx.beginPath();
      ctx.moveTo(px, area.top);
      ctx.lineTo(px, area.bottom);
      ctx.stroke();
      ctx.setLineDash([]);

      if (line.label) {
        ctx.font = "700 10px 'JetBrains Mono', monospace";
        const width = ctx.measureText(line.label).width + 10;
        const left = px + width + 4 > area.right ? px - width - 2 : px + 2;
        const top = area.top + (line.row || 0) * 18;
        ctx.fillStyle = line.color;
        ctx.fillRect(left, top, width, 16);
        ctx.fillStyle = '#0b1030';
        ctx.fillText(line.label, left + 5, top + 11.5);
      }
      ctx.restore();
    }
  },
};
