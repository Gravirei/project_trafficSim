import { describe, expect, it, vi } from 'vitest';
import { MODE_COLORS, RULE_COLORS, alpha, chartColors } from './theme';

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

describe('getComputedStyle fallback', () => {
  it('falls back to the document element when no scope is given', () => {
    const spy = vi.spyOn(window, 'getComputedStyle');
    chartColors(null);
    expect(spy).toHaveBeenCalledWith(document.documentElement);
    spy.mockRestore();
  });
});
