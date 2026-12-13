import { findFlappingRules } from '../src/lib/ai/analysers/flapping';
import { findJunctionIncidents } from '../src/lib/ai/analysers/junctionIncident';
import { findModeMismatches } from '../src/lib/ai/analysers/modeMismatch';
import { findMaxOuts } from '../src/lib/ai/analysers/maxOut';
import { buildBriefing } from '../src/lib/ai/analysers/briefing';
import { safetyCheck } from '../src/lib/ai/safety';
import { DEFAULT_LIMITS } from '../src/lib/ai/agentConfig';
import type { AlertSample, JunctionSample } from '../src/lib/ai/analysers/types';

/**
 * The analysers are pure functions over data, so everything that decides what
 * reaches the inbox is tested here rather than through a database.
 */

const NOW = new Date('2026-12-10T12:00:00.000Z');
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);

function alert(overrides: Partial<AlertSample> = {}): AlertSample {
  return {
    id: '1',
    junctionId: 'osm1',
    rule: 'detector_fault',
    severity: 'critical',
    openedAt: ago(120),
    resolvedAt: ago(100),
    ...overrides,
  };
}

function junction(overrides: Partial<JunctionSample> = {}): JunctionSample {
  return {
    junctionId: 'osm1',
    code: 'T01',
    name: 'Greater Road',
    mode: 'actuated',
    avgWait: 12,
    baselineWait: 12,
    demand: 2,
    cycles: 40,
    maxOuts: 4,
    watchdogTrips: 0,
    legNames: ['N', 'E', 'S', 'W'],
    phases: [],
    ...overrides,
  };
}

describe('flapping hardware rules', () => {
  const many = (count: number, junctions: number, openSeconds: number) =>
    Array.from({ length: count }, (_, i) =>
      alert({
        id: String(i),
        junctionId: `osm${(i % junctions) + 1}`,
        openedAt: ago(openSeconds + 60),
        resolvedAt: ago(60),
      })
    );

  it('finds a rule that opens everywhere and clears itself in seconds', () => {
    const [finding] = findFlappingRules({
      now: NOW,
      windowMinutes: 60,
      junctionCount: 28,
      alerts: many(280, 28, 20),
    });

    expect(finding.rule).toBe('detector_fault');
    expect(finding.junctionIds).toHaveLength(28);
    expect(finding.openCount).toBe(280);
    expect(finding.medianOpenSeconds).toBe(20);
  });

  it('proposes a debounce that covers the p95 open time', () => {
    const alerts = [...many(90, 28, 10), ...many(10, 28, 100)];
    const [finding] = findFlappingRules({
      now: NOW,
      windowMinutes: 60,
      junctionCount: 28,
      alerts,
    });
    expect(finding.debounceSeconds).toBeGreaterThanOrEqual(finding.p95OpenSeconds);
    expect(finding.debounceSeconds).toBeGreaterThanOrEqual(60);
  });

  it('ignores a rule that only fires at a few junctions', () => {
    expect(
      findFlappingRules({
        now: NOW,
        windowMinutes: 60,
        junctionCount: 28,
        alerts: many(30, 3, 20),
      })
    ).toEqual([]);
  });

  it('ignores a rule whose alerts stay open', () => {
    const alerts = Array.from({ length: 60 }, (_, i) =>
      alert({ id: String(i), junctionId: `osm${(i % 28) + 1}`, resolvedAt: null })
    );
    expect(findFlappingRules({ now: NOW, windowMinutes: 60, junctionCount: 28, alerts })).toEqual(
      []
    );
  });

  it('ignores a rule that takes longer than two minutes to clear', () => {
    expect(
      findFlappingRules({
        now: NOW,
        windowMinutes: 60,
        junctionCount: 28,
        alerts: many(280, 28, 300),
      })
    ).toEqual([]);
  });

  it('ignores a rule whose rate varies wildly between junctions', () => {
    // One junction carries almost every alert: that is a real fault there.
    const alerts = [
      ...Array.from({ length: 400 }, (_, i) => alert({ id: `a${i}`, junctionId: 'osm1' })),
      ...Array.from({ length: 4 }, (_, i) => alert({ id: `b${i}`, junctionId: `osm${i + 2}` })),
    ];
    expect(findFlappingRules({ now: NOW, windowMinutes: 60, junctionCount: 28, alerts })).toEqual(
      []
    );
  });

  it('has nothing to say about an empty window', () => {
    expect(
      findFlappingRules({ now: NOW, windowMinutes: 60, junctionCount: 28, alerts: [] })
    ).toEqual([]);
  });
});

describe('junction incidents', () => {
  const junctions = [{ junctionId: 'osm1', code: 'T01', name: 'Greater Road' }];

  it('groups three or more alerts at one junction', () => {
    const alerts = [
      alert({ id: '1', openedAt: ago(600) }),
      alert({ id: '2', rule: 'long_wait', openedAt: ago(500) }),
      alert({ id: '3', rule: 'queue_overflow', openedAt: ago(400) }),
    ];
    const [finding] = findJunctionIncidents({
      now: NOW,
      windowMinutes: 60,
      alerts,
      junctions,
      commands: [],
    });

    expect(finding.code).toBe('T01');
    expect(finding.alertIds).toHaveLength(3);
    expect(finding.rules.sort()).toEqual(['detector_fault', 'long_wait', 'queue_overflow']);
    expect(finding.cause).toBeNull();
    expect(finding.analysis).toContain('cause is not yet visible');
  });

  it('names a command just before the first alert as the likely cause', () => {
    const alerts = [
      alert({ id: '1', openedAt: ago(600) }),
      alert({ id: '2', openedAt: ago(500) }),
      alert({ id: '3', openedAt: ago(400) }),
    ];
    const [finding] = findJunctionIncidents({
      now: NOW,
      windowMinutes: 60,
      alerts,
      junctions,
      commands: [{ junctionId: 'osm1', action: 'setMode', at: ago(660), actor: '1' }],
    });

    expect(finding.cause).toBe('setMode');
    expect(finding.analysis).toContain('setMode');
  });

  it('ignores two alerts', () => {
    const alerts = [alert({ id: '1' }), alert({ id: '2' })];
    expect(
      findJunctionIncidents({ now: NOW, windowMinutes: 60, alerts, junctions, commands: [] })
    ).toEqual([]);
  });

  it('ignores alerts older than the window', () => {
    const alerts = [
      alert({ id: '1', openedAt: ago(3600) }),
      alert({ id: '2', openedAt: ago(3500) }),
      alert({ id: '3', openedAt: ago(3400) }),
    ];
    expect(
      findJunctionIncidents({ now: NOW, windowMinutes: 60, alerts, junctions, commands: [] })
    ).toEqual([]);
  });

  it('is critical when any of the alerts is', () => {
    const alerts = [
      alert({ id: '1', severity: 'warning' }),
      alert({ id: '2', severity: 'warning' }),
      alert({ id: '3', severity: 'critical' }),
    ];
    expect(
      findJunctionIncidents({ now: NOW, windowMinutes: 60, alerts, junctions, commands: [] })[0]
        .severity
    ).toBe('critical');
  });
});

describe('mode mismatch', () => {
  it('proposes adaptive when fixed wait is twice the baseline', () => {
    const [finding] = findModeMismatches({
      now: NOW,
      windowMinutes: 15,
      junctions: [junction({ mode: 'fixed', avgWait: 67, baselineWait: 18 })],
    });

    expect(finding.code).toBe('T01');
    expect(finding.ratio).toBeCloseTo(3.72, 1);
    expect(finding.title).toContain('back to adaptive');
  });

  it('says nothing under twice the baseline', () => {
    expect(
      findModeMismatches({
        now: NOW,
        windowMinutes: 15,
        junctions: [junction({ mode: 'fixed', avgWait: 30, baselineWait: 18 })],
      })
    ).toEqual([]);
  });

  it('ignores a junction already adaptive', () => {
    expect(
      findModeMismatches({
        now: NOW,
        windowMinutes: 15,
        junctions: [junction({ mode: 'actuated', avgWait: 67, baselineWait: 18 })],
      })
    ).toEqual([]);
  });

  it('ignores a junction whose baseline is noise', () => {
    expect(
      findModeMismatches({
        now: NOW,
        windowMinutes: 15,
        junctions: [junction({ mode: 'fixed', avgWait: 67, baselineWait: 0.5 })],
      })
    ).toEqual([]);
  });

  it('covers manual mode too', () => {
    expect(
      findModeMismatches({
        now: NOW,
        windowMinutes: 15,
        junctions: [junction({ mode: 'manual', avgWait: 40, baselineWait: 18 })],
      })
    ).toHaveLength(1);
  });
});

describe('max-out timing', () => {
  /** One phase that maxed out `maxOuts` times in `greens` greens. */
  const phases = (greens: number, maxOuts: number, maxGreen = 60): JunctionSample['phases'] => [
    {
      name: 'N all movements',
      moves: [
        [0, 'T'],
        [0, 'L'],
        [0, 'R'],
      ],
      greens,
      maxOuts,
      maxGreen,
    },
  ];

  it('proposes a longer limit when half a phase’s greens max out', () => {
    const [finding] = findMaxOuts({
      now: NOW,
      windowMinutes: 60,
      junctions: [junction({ mode: 'ai', phases: phases(40, 24) })],
      maxCeil: 90,
    });

    expect(finding.maxOutShare).toBe(0.6);
    expect(finding.phaseIndex).toBe(0);
    expect(finding.proposedMaxGreen).toBe(70);
  });

  it('names the phase it is about, so two phases can each be raised', () => {
    const findings = findMaxOuts({
      now: NOW,
      windowMinutes: 60,
      junctions: [
        junction({
          mode: 'ai',
          phases: [
            {
              name: 'N all movements',
              moves: [
                [0, 'T'],
                [0, 'L'],
                [0, 'R'],
              ],
              greens: 40,
              maxOuts: 30,
              maxGreen: 60,
            },
            {
              name: 'E all movements',
              moves: [
                [1, 'T'],
                [1, 'L'],
                [1, 'R'],
              ],
              greens: 40,
              maxOuts: 20,
              maxGreen: 60,
            },
          ],
        }),
      ],
      maxCeil: 90,
    });

    expect(findings.map((f) => f.phaseIndex)).toEqual([0, 1]);
    expect(findings[0].title).toContain('P1');
  });

  it('never proposes beyond the configured ceiling', () => {
    const [finding] = findMaxOuts({
      now: NOW,
      windowMinutes: 60,
      junctions: [junction({ mode: 'ai', phases: phases(40, 30, 85) })],
      maxCeil: 90,
    });
    expect(finding.proposedMaxGreen).toBe(90);
  });

  it('says nothing when the limit is already at the ceiling', () => {
    expect(
      findMaxOuts({
        now: NOW,
        windowMinutes: 60,
        junctions: [junction({ mode: 'ai', phases: phases(40, 30, 90) })],
        maxCeil: 90,
      })
    ).toEqual([]);
  });

  it('ignores a junction that is not in AI mode', () => {
    expect(
      findMaxOuts({
        now: NOW,
        windowMinutes: 60,
        junctions: [junction({ mode: 'actuated', phases: phases(40, 30) })],
        maxCeil: 90,
      })
    ).toEqual([]);
  });

  it('ignores too few greens to mean anything', () => {
    expect(
      findMaxOuts({
        now: NOW,
        windowMinutes: 60,
        junctions: [junction({ mode: 'ai', phases: phases(4, 4) })],
        maxCeil: 90,
      })
    ).toEqual([]);
  });
});

describe('the briefing', () => {
  it('states every figure it was given and adds none', () => {
    const body = buildBriefing({
      windowFrom: new Date(NOW.getTime() - 8 * 3_600_000),
      windowTo: NOW,
      avgWait: 17.6,
      served: 198864,
      busiest: { code: 'T22', name: 'RAJSHAHI T22', p95Queue: 27 },
      openIncidents: [{ title: 'Hardware alerts flapping', severity: 'warning' }],
      pendingSuggestions: 4,
      spendUsd: 1.37,
      alertsOpened: 14726,
      mutedAlerts: 11350,
    });

    expect(body).toContain('17.6 s');
    expect(body).toContain('198,864');
    expect(body).toContain('T22');
    expect(body).toContain('Hardware alerts flapping');
    expect(body).toContain('4 suggestions');
    expect(body).toContain('$1.37');
    expect(body).toContain('11,350');
  });

  it('says so when nothing needs a decision', () => {
    const body = buildBriefing({
      windowFrom: new Date(NOW.getTime() - 8 * 3_600_000),
      windowTo: NOW,
      avgWait: 12,
      served: 100,
      busiest: null,
      openIncidents: [],
      pendingSuggestions: 0,
      spendUsd: 0,
      alertsOpened: 0,
      mutedAlerts: 0,
    });

    expect(body).toContain('Nothing is waiting for you.');
    expect(body).toContain('No alerts were opened.');
    expect(body).toContain('No junction had a queue worth reporting.');
  });
});

describe('safetyCheck', () => {
  it('passes a mode change and says no timing was touched', () => {
    const result = safetyCheck({ mode: 'actuated' }, DEFAULT_LIMITS);
    expect(result.ok).toBe(true);
    expect(result.text).toContain('no timing values touched');
  });

  it('passes a timing change inside the limits', () => {
    expect(safetyCheck({ thru: 40 }, DEFAULT_LIMITS).ok).toBe(true);
  });

  it('refuses a timing change beyond the ceiling', () => {
    const result = safetyCheck({ thru: 500 }, DEFAULT_LIMITS);
    expect(result.ok).toBe(false);
    expect(result.text).toContain('outside');
  });

  it('refuses a left green beyond its own hard ceiling', () => {
    expect(safetyCheck({ left: 45 }, DEFAULT_LIMITS).ok).toBe(false);
  });

  it('passes a debounce change', () => {
    const result = safetyCheck({ rule: 'detector_fault', debounceS: 60 }, DEFAULT_LIMITS);
    expect(result.ok).toBe(true);
    expect(result.text).toContain('debounce 60 s');
  });
});
