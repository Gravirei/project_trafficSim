import {
  DEFAULT_LIMITS,
  HARD_LIMITS,
  NEVER_AUTO,
  boundsFromLimits,
  capabilitiesSchema,
  configPatchSchema,
  limitsSchema,
  mayApplyAutomatically,
  planSteps,
  policySchema,
  privacySchema,
} from '../src/lib/ai/agentConfig';
import { aiModeAllowed, cooldownRemaining } from '../src/lib/ai/safety';
import { TIMING_LIMITS } from '../src/engine/sim/constants';

/**
 * The agent's configuration is the boundary between "the AI may do this" and
 * "a person decides". Every rule here is enforced on the server, so a browser
 * that sends something else is refused rather than obeyed.
 */

describe('the action policy', () => {
  it('refuses Auto for mode, wave and rule', () => {
    for (const action of NEVER_AUTO) {
      const result = policySchema.safeParse({
        timing: 'suggest',
        prefer: 'suggest',
        wo: 'suggest',
        mode: action === 'mode' ? 'auto' : 'off',
        wave: action === 'wave' ? 'auto' : 'off',
        rule: action === 'rule' ? 'auto' : 'off',
      });
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error?.issues)).toContain('never be automatic');
    }
  });

  it('allows Auto for timing, prefer and work orders', () => {
    const result = policySchema.safeParse({
      timing: 'auto',
      prefer: 'auto',
      wo: 'auto',
      mode: 'suggest',
      wave: 'off',
      rule: 'off',
    });
    expect(result.success).toBe(true);
  });

  it('rejects an unknown policy value', () => {
    const result = policySchema.safeParse({
      timing: 'yolo',
      prefer: 'off',
      wo: 'off',
      mode: 'off',
      wave: 'off',
      rule: 'off',
    });
    expect(result.success).toBe(false);
  });
});

describe('the limits', () => {
  it('accepts the defaults', () => {
    expect(limitsSchema.safeParse(DEFAULT_LIMITS).success).toBe(true);
  });

  it('refuses a floor below the hard minimum', () => {
    expect(
      limitsSchema.safeParse({ ...DEFAULT_LIMITS, minFloor: HARD_LIMITS.minFloor - 1 }).success
    ).toBe(false);
  });

  it('refuses a ceiling above the hard maximum', () => {
    expect(
      limitsSchema.safeParse({ ...DEFAULT_LIMITS, maxCeil: HARD_LIMITS.maxCeil + 1 }).success
    ).toBe(false);
  });

  it('refuses a step larger than the hard maximum', () => {
    expect(
      limitsSchema.safeParse({ ...DEFAULT_LIMITS, stepPct: HARD_LIMITS.stepPct + 1 }).success
    ).toBe(false);
  });

  it('refuses a cooldown below one minute', () => {
    expect(limitsSchema.safeParse({ ...DEFAULT_LIMITS, cooldownMin: 0 }).success).toBe(false);
  });

  it('refuses a floor above the ceiling', () => {
    expect(limitsSchema.safeParse({ ...DEFAULT_LIMITS, minFloor: 60, maxCeil: 30 }).success).toBe(
      false
    );
  });

  it('refuses unknown keys', () => {
    expect(limitsSchema.safeParse({ ...DEFAULT_LIMITS, nonsense: 1 }).success).toBe(false);
  });
});

describe('bounds derived from the limits', () => {
  it('maps the floor and ceiling onto the through range', () => {
    const bounds = boundsFromLimits({ ...DEFAULT_LIMITS, minFloor: 10, maxCeil: 45 });
    expect(bounds.thruRange).toEqual([10, 45]);
    expect(bounds.minGreenFloor).toBe(10);
    expect(bounds.maxGreenCeiling).toBe(45);
  });

  it('never lets the AI floor sit under the controller’s own', () => {
    // A configured floor below the controller's minimum would let the AI
    // propose a plan the controller refuses, which is not a proposal.
    const bounds = boundsFromLimits({ ...DEFAULT_LIMITS, minFloor: 3, maxCeil: 45 });
    expect(bounds.thruRange).toEqual([TIMING_LIMITS.thru.min, 45]);
    expect(bounds.leftRange[0]).toBe(TIMING_LIMITS.left.min);
    expect(bounds.minGreenFloor).toBe(3);
  });

  it('keeps a left-turn ceiling however wide the configured one is', () => {
    const bounds = boundsFromLimits({ ...DEFAULT_LIMITS, maxCeil: 120 });
    expect(bounds.leftRange[1]).toBe(30);
  });

  it('never produces an inverted left range', () => {
    const bounds = boundsFromLimits({ ...DEFAULT_LIMITS, minFloor: 30, maxCeil: 30 });
    expect(bounds.leftRange[0]).toBeLessThanOrEqual(bounds.leftRange[1]);
  });
});

describe('planSteps', () => {
  it("splits 45 to 55 at 20% into the demo's 50 and 55", () => {
    expect(planSteps(45, 55, 20)).toEqual([50, 55]);
  });

  it('takes one step when the change is within the limit', () => {
    expect(planSteps(45, 50, 20)).toEqual([50]);
  });

  it('splits a large change into equal steps that reach the target', () => {
    const steps = planSteps(10, 40, 20);
    expect(steps.length).toBeGreaterThan(1);
    expect(steps[0]).toBeCloseTo(12, 10);
    expect(steps[steps.length - 1]).toBeCloseTo(40, 10);
    // Equal steps: every gap is the same size.
    const gap = steps[0] - 10;
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i] - steps[i - 1]).toBeCloseTo(gap, 9);
    }
  });

  it('takes one step when the whole change is within the limit', () => {
    // 10 s out of 55 is 18%, so it does not need splitting.
    expect(planSteps(55, 45, 20)).toEqual([45]);
  });

  it('splits a long walk in either direction', () => {
    expect(planSteps(100, 10, 20).length).toBeGreaterThan(1);
    expect(planSteps(10, 100, 20).length).toBeGreaterThan(1);
  });

  it('has nothing to do when the target is the current value', () => {
    expect(planSteps(45, 45, 20)).toEqual([]);
  });

  it('never lets a single step exceed the limit, in either direction', () => {
    for (const [from, to] of [
      [45, 55],
      [10, 100],
      [100, 10],
      [5, 60],
      [60, 5],
    ]) {
      let current = from;
      for (const step of planSteps(from, to, 20)) {
        expect(Math.abs(step - current)).toBeLessThanOrEqual(Math.abs(current) * 0.2 + 1e-9);
        current = step;
      }
      expect(current).toBeCloseTo(to, 9);
    }
  });
});

describe('cooldownRemaining', () => {
  const now = new Date('2026-12-10T12:00:00.000Z');

  it('is zero when nothing was ever applied', () => {
    expect(cooldownRemaining(null, 15, now)).toBe(0);
  });

  it('counts down from the last change', () => {
    const fiveMinutesAgo = new Date(now.getTime() - 5 * 60_000);
    expect(cooldownRemaining(fiveMinutesAgo, 15, now)).toBeCloseTo(10, 5);
  });

  it('is zero once the cooldown has passed', () => {
    const longAgo = new Date(now.getTime() - 60 * 60_000);
    expect(cooldownRemaining(longAgo, 15, now)).toBe(0);
  });
});

describe('aiModeAllowed', () => {
  it('allows one more junction below the cap', () => {
    expect(aiModeAllowed(7, 8)).toBe(true);
  });

  it('refuses once the cap is reached', () => {
    expect(aiModeAllowed(8, 8)).toBe(false);
  });

  it('refuses everything at a cap of zero', () => {
    expect(aiModeAllowed(0, 0)).toBe(false);
  });
});

describe('mayApplyAutomatically', () => {
  const policy = {
    timing: 'auto',
    prefer: 'auto',
    wo: 'auto',
    mode: 'suggest',
    wave: 'suggest',
    rule: 'suggest',
  } as const;

  it('applies nothing unless autonomy is Auto', () => {
    expect(mayApplyAutomatically('off', policy, 'timing')).toBe(false);
    expect(mayApplyAutomatically('suggest', policy, 'timing')).toBe(false);
  });

  it('applies an Auto action under Auto autonomy', () => {
    expect(mayApplyAutomatically('auto', policy, 'timing')).toBe(true);
  });

  it('never applies mode, wave or rule, whatever the policy says', () => {
    const reckless = { ...policy, mode: 'auto', wave: 'auto', rule: 'auto' } as never;
    for (const action of NEVER_AUTO) {
      expect(mayApplyAutomatically('auto', reckless, action)).toBe(false);
    }
  });
});

describe('privacy and capabilities', () => {
  it('refuses to turn history or alerts off', () => {
    expect(privacySchema.safeParse({ hist: false, alerts: true, names: true }).success).toBe(false);
    expect(privacySchema.safeParse({ hist: true, alerts: false, names: true }).success).toBe(false);
  });

  it('allows names to be turned off', () => {
    expect(privacySchema.safeParse({ hist: true, alerts: true, names: false }).success).toBe(true);
  });

  it('rejects an unknown capability', () => {
    expect(
      capabilitiesSchema.safeParse({
        orb: true,
        review: true,
        incidents: true,
        brief: true,
        test: true,
        wave: false,
        telepathy: true,
      }).success
    ).toBe(false);
  });
});

describe('the config patch', () => {
  it('accepts a partial update', () => {
    expect(configPatchSchema.safeParse({ autonomy: 'suggest' }).success).toBe(true);
  });

  it('rejects unknown fields', () => {
    expect(configPatchSchema.safeParse({ enabled: true }).success).toBe(false);
  });

  it('rejects a junction id that is not an id', () => {
    expect(
      configPatchSchema.safeParse({ junctionScope: ["osm1'; DROP TABLE users--"] }).success
    ).toBe(false);
  });
});
