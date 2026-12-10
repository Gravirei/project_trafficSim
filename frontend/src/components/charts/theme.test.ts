import { describe, expect, it, vi } from 'vitest';
import type { Chart } from 'chart.js';
import { MODE_COLORS, RULE_COLORS, alpha, applyChartDefaults, chartColors } from './theme';

/** A stand-in for Chart.js's global defaults, with the real animation keys. */
function fakeChart(): typeof Chart {
  const defaults = {
    font: { family: '', size: 0 },
    color: '',
    borderColor: '',
    plugins: {
      legend: { labels: { boxWidth: 0, boxHeight: 0 } },
      tooltip: { titleFont: {}, bodyFont: {} },
    },
    elements: { bar: { borderRadius: 0 }, point: { pointStyle: 'circle' } },
    animation: {
      delay: undefined,
      duration: 1000,
      easing: 'easeOutQuart',
      fn: undefined,
      from: undefined,
      loop: undefined,
      to: undefined,
      type: undefined,
    },
    maintainAspectRatio: true,
  };
  return { defaults } as unknown as typeof Chart;
}

describe('alpha', () => {
  it('turns a hex colour into rgba', () => {
    expect(alpha('#3fcfb6', 0.16)).toBe('rgba(63,207,182,0.16)');
  });

  it('keeps the alpha it is given', () => {
    expect(alpha('#000000', 1)).toBe('rgba(0,0,0,1)');
  });
});

describe('chartColors', () => {
  it('reads the console tokens from the element it is given', () => {
    const scope = document.createElement('div');
    scope.style.setProperty('--ink', '#e7eaff');
    scope.style.setProperty('--ink-2', '#a9b2ea');
    scope.style.setProperty('--rule-2', '#1c255f');
    document.body.append(scope);

    const colors = chartColors(scope);

    expect(colors.ink).toBe('#e7eaff');
    expect(colors.ink2).toBe('#a9b2ea');
    expect(colors.rule2).toBe('#1c255f');
    scope.remove();
  });

  it('keeps the series colours fixed in both themes', () => {
    const colors = chartColors(document.documentElement);
    expect(colors.mint).toBe('#3fcfb6');
    expect(colors.amber).toBe('#f2c14b');
    expect(colors.pink).toBe('#e2588f');
  });
});

describe('series palettes', () => {
  it('gives every control mode a colour', () => {
    expect(Object.keys(MODE_COLORS).sort()).toEqual(['actuated', 'ai', 'fixed', 'manual']);
  });

  it('gives every alert rule a colour', () => {
    for (const rule of ['detector_fault', 'comms_loss', 'long_wait', 'queue_overflow']) {
      expect(RULE_COLORS[rule]).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});

describe('applyChartDefaults', () => {
  it('shortens the animation without dropping an option', () => {
    const chart = fakeChart();
    const before = Object.keys(chart.defaults.animation as object).sort();

    applyChartDefaults(chart, chartColors(document.documentElement));

    // `Animations.configure` copies exactly these keys onto every animated
    // property, so losing one silently changes how that property animates.
    expect(Object.keys(chart.defaults.animation as object).sort()).toEqual(before);
    expect((chart.defaults.animation as { duration: number }).duration).toBe(350);
  });

  it('keeps `type`, which is what picks the interpolator', () => {
    const chart = fakeChart();
    applyChartDefaults(chart, chartColors(document.documentElement));
    // Without it, a colour property resolves `interpolators['string']`, which
    // does not exist, and Chart.js throws "this._fn is not a function".
    expect('type' in (chart.defaults.animation as object)).toBe(true);
  });

  it('applies the theme fonts and tooltip style', () => {
    const chart = fakeChart();
    applyChartDefaults(chart, chartColors(document.documentElement));
    expect(chart.defaults.font.family).toContain('DM Sans');
    expect(chart.defaults.plugins.tooltip.cornerRadius).toBe(0);
    expect(chart.defaults.maintainAspectRatio).toBe(false);
  });
});

describe('getComputedStyle fallback', () => {
  it('falls back to the document element when no scope is given', () => {
    const spy = vi.spyOn(window, 'getComputedStyle');
    chartColors(null);
    expect(spy).toHaveBeenCalledWith(document.documentElement);
    spy.mockRestore();
  });
});
