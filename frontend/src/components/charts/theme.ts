/**
 * Chart.js theming for the console, ported from prototypes/console/charts.js.
 *
 * Colours are read from the console's CSS custom properties rather than
 * hard-coded, so a chart follows the theme without a second palette to keep in
 * step. The fixed series colours are the ones that have to stay legible on
 * both surfaces.
 */
import type { Chart } from 'chart.js';

export interface ChartColors {
  ink: string;
  ink2: string;
  ink3: string;
  rule: string;
  rule2: string;
  surface: string;
  surface2: string;
  mint: string;
  amber: string;
  pink: string;
  blue: string;
  lav: string;
  frame: string;
  off: string;
}

/** Control-mode colours, shared by every chart and legend that names a mode. */
export const MODE_COLORS: Record<string, string> = {
  actuated: '#3fcfb6',
  ai: '#e88ac6',
  fixed: '#8a93c9',
  manual: '#f2c14b',
};

/** Alert-rule colours, so a rule keeps its colour across the page. */
export const RULE_COLORS: Record<string, string> = {
  detector_fault: '#e2588f',
  comms_loss: '#c0458f',
  long_wait: '#f2c14b',
  queue_overflow: '#f29a4b',
  battery_power: '#8fa2ff',
  phase_drift: '#b9b5f0',
  ai_fallback: '#7a82b8',
};

/**
 * Resolves the chart palette from the element the chart is drawn into, so the
 * `.gw-console` token layer is what a chart reads.
 */
export function chartColors(scope: Element | null): ChartColors {
  const style = getComputedStyle(scope ?? document.documentElement);
  const css = (name: string) => style.getPropertyValue(name).trim();
  return {
    ink: css('--ink'),
    ink2: css('--ink-2'),
    ink3: css('--ink-3'),
    rule: css('--rule'),
    rule2: css('--rule-2'),
    surface: css('--surface'),
    surface2: css('--surface-2'),
    mint: '#3fcfb6',
    amber: '#f2c14b',
    pink: '#e2588f',
    blue: '#8fa2ff',
    lav: '#b9b5f0',
    frame: '#5163c9',
    off: '#8a93c9',
  };
}

export function alpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

/** Chart.js globals. Applied before every chart is built or rebuilt. */
export function applyChartDefaults(ChartCtor: typeof Chart, colors: ChartColors): void {
  const defaults = ChartCtor.defaults;
  defaults.font.family = "'DM Sans', system-ui, sans-serif";
  defaults.font.size = 11;
  defaults.color = colors.ink2;
  defaults.borderColor = colors.rule2;
  defaults.plugins.legend.labels.boxWidth = 10;
  defaults.plugins.legend.labels.boxHeight = 10;
  defaults.plugins.tooltip.backgroundColor = '#0d1338';
  defaults.plugins.tooltip.titleFont = {
    family: "'JetBrains Mono', monospace",
    size: 11,
    weight: 700,
  };
  defaults.plugins.tooltip.bodyFont = { family: "'JetBrains Mono', monospace", size: 11 };
  defaults.plugins.tooltip.cornerRadius = 0;
  defaults.plugins.tooltip.padding = 8;
  defaults.elements.bar.borderRadius = 0;
  defaults.elements.point.pointStyle = 'rect';
  // Mutated, never replaced. `Animations.configure` reads
  // `Object.keys(Chart.defaults.animation)` to decide which options every
  // animated property inherits, so a replacement would drop `type` — the
  // option that picks the interpolator — and leave `Animation._fn` undefined
  // for any colour property.
  if (defaults.animation && typeof defaults.animation === 'object') {
    defaults.animation.duration = 350;
  }
  defaults.maintainAspectRatio = false;
}
