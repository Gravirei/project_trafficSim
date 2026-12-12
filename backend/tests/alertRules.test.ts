import { RULES, type RuleInput } from '../src/engine/alertEngine';

/**
 * Every rule is a pure predicate over one junction's state, so each is tested
 * on both sides: the condition that must fire it, and a healthy junction that
 * must not.
 */

const HEALTHY_DEVICE = {
  junction_id: 'cross',
  cabinet_id: 'CAB-J07',
  firmware: 'v4.2.1',
  comms_state: 'online' as const,
  power_state: 'mains' as const,
  last_heartbeat: new Date().toISOString(),
  detector_faults: 0,
  detector_total: 8,
};

function input(overrides: Partial<RuleInput> = {}): RuleInput {
  return {
    junctionId: 'cross',
    code: 'J07',
    device: HEALTHY_DEVICE,
    queues: [2, 3, 1, 4],
    currentMaxWait: 12,
    waitMax: 12,
    heartbeatAge: 1,
    served: 100,
    phase: 0,
    interval: 'G',
    mode: 'actuated',
    phaseAge: 5,
    aiFallbackAge: null,
    manualIdleMinutes: null,
    ...overrides,
  };
}

const rule = (name: string) => RULES.find((r) => r.name === name)!;

describe('a healthy junction raises nothing', () => {
  it('fires no rule at all', () => {
    const fired = RULES.filter((r) => r.fires(input())).map((r) => r.name);
    expect(fired).toEqual([]);
  });
});

describe('queue_overflow', () => {
  it('fires above the threshold', () => {
    expect(rule('queue_overflow').fires(input({ queues: [2, 25, 1, 3] }))).toBe(true);
  });

  it('stays silent at the threshold', () => {
    expect(rule('queue_overflow').fires(input({ queues: [18, 18, 18, 18] }))).toBe(false);
  });

  it('stays silent with no approaches', () => {
    expect(rule('queue_overflow').fires(input({ queues: [] }))).toBe(false);
  });
});

describe('long_wait', () => {
  it('fires past the limit', () => {
    expect(rule('long_wait').fires(input({ currentMaxWait: 180 }))).toBe(true);
  });

  it('stays silent below it', () => {
    expect(rule('long_wait').fires(input({ currentMaxWait: 60 }))).toBe(false);
  });

  it('ignores the lifetime maximum, so a past spike cannot stick the alert open', () => {
    expect(rule('long_wait').fires(input({ currentMaxWait: 10, waitMax: 9999 }))).toBe(false);
  });
});

describe('detector_fault', () => {
  it('fires when a loop reports a fault', () => {
    const device = { ...HEALTHY_DEVICE, detector_faults: 1 };
    expect(rule('detector_fault').fires(input({ device }))).toBe(true);
  });

  it('stays silent when all loops are healthy', () => {
    expect(rule('detector_fault').fires(input())).toBe(false);
  });

  it('stays silent when there is no device at all', () => {
    expect(rule('detector_fault').fires(input({ device: null }))).toBe(false);
  });
});

describe('comms_loss', () => {
  it('fires when the cabinet is offline', () => {
    const device = { ...HEALTHY_DEVICE, comms_state: 'offline' as const };
    expect(rule('comms_loss').fires(input({ device }))).toBe(true);
  });

  it('fires when the heartbeat is stale', () => {
    expect(rule('comms_loss').fires(input({ heartbeatAge: 120 }))).toBe(true);
  });

  it('is pure: the same input always gives the same verdict', () => {
    const first = rule('comms_loss').fires(input({ heartbeatAge: 120 }));
    const second = rule('comms_loss').fires(input({ heartbeatAge: 120 }));
    expect(first).toBe(second);
  });

  it('stays silent with a fresh heartbeat', () => {
    expect(rule('comms_loss').fires(input({ heartbeatAge: 5 }))).toBe(false);
  });

  it('stays silent when degraded but still reporting', () => {
    const device = { ...HEALTHY_DEVICE, comms_state: 'degraded' as const };
    expect(rule('comms_loss').fires(input({ device }))).toBe(false);
  });
});

describe('battery_power', () => {
  it('fires on battery', () => {
    const device = { ...HEALTHY_DEVICE, power_state: 'battery' as const };
    expect(rule('battery_power').fires(input({ device }))).toBe(true);
  });

  it('stays silent on mains', () => {
    expect(rule('battery_power').fires(input())).toBe(false);
  });
});

describe('phase_drift', () => {
  it('fires when a phase is held too long', () => {
    expect(rule('phase_drift').fires(input({ phaseAge: 400 }))).toBe(true);
  });

  it('stays silent within the limit', () => {
    expect(rule('phase_drift').fires(input({ phaseAge: 30 }))).toBe(false);
  });

  it('stays silent in manual mode, where holding is the point', () => {
    expect(rule('phase_drift').fires(input({ phaseAge: 400, mode: 'manual' }))).toBe(false);
  });
});

describe('ai_fallback', () => {
  it('fires shortly after a fallback', () => {
    expect(rule('ai_fallback').fires(input({ aiFallbackAge: 30 }))).toBe(true);
  });

  it('stays silent once the window has passed', () => {
    expect(rule('ai_fallback').fires(input({ aiFallbackAge: 900 }))).toBe(false);
  });

  it('stays silent when there has never been one', () => {
    expect(rule('ai_fallback').fires(input({ aiFallbackAge: null }))).toBe(false);
  });
});

describe('rule metadata', () => {
  it('every rule has a unique name and a valid severity', () => {
    const names = RULES.map((r) => r.name);
    expect(new Set(names).size).toBe(names.length);
    for (const r of RULES) {
      expect(['info', 'warning', 'critical']).toContain(r.severity);
    }
  });

  it('every rule produces a title and a detail that name the junction', () => {
    for (const r of RULES) {
      expect(r.title(input())).toContain('J07');
      expect(r.detail(input()).length).toBeGreaterThan(10);
    }
  });
});
