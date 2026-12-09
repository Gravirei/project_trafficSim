import { describe, expect, it } from 'vitest';
import { APPROACHES, Demand, Junction, TIMING } from './junction';

const STEP = 0.05;

function run(j: Junction, seconds: number, arrivals: () => ReturnType<Demand['tick']>): void {
  for (let t = 0; t < seconds; t += STEP) j.step(STEP, arrivals());
}

describe('adaptive green time', () => {
  it('stays inside the 5 s to 60 s bounds whatever the queues look like', () => {
    const shapes: [number, number, number, number][] = [
      [0, 0, 0, 0],
      [1, 0, 0, 0],
      [40, 0, 0, 0],
      [0, 30, 0, 1],
      [3, 9, 2, 7],
      [60, 60, 60, 60],
    ];
    for (const [n, e, s, w] of shapes) {
      const j = new Junction('adaptive');
      j.surge('N', n);
      j.surge('E', e);
      j.surge('S', s);
      j.surge('W', w);
      for (let i = 0; i < APPROACHES.length; i++) {
        expect(j.greenFor(i)).toBeGreaterThanOrEqual(TIMING.minGreen);
        expect(j.greenFor(i)).toBeLessThanOrEqual(TIMING.maxGreen);
      }
    }
  });

  it('gives a lane with twice the average queue twice the plan', () => {
    const j = new Junction('adaptive');
    j.surge('N', 8);
    j.surge('E', 4);
    j.surge('S', 2);
    j.surge('W', 2);
    // average queue is 4, so N holds 2× the average
    expect(j.greenFor(0)).toBeCloseTo(TIMING.plan * 2, 5);
  });

  it('fixed mode always returns the plan', () => {
    const j = new Junction('fixed');
    j.surge('N', 30);
    expect(j.greenFor(0)).toBe(TIMING.plan);
    expect(j.greenFor(1)).toBe(TIMING.plan);
  });
});

describe('phase selection', () => {
  it('serves the longest waiting approach next', () => {
    const j = new Junction('adaptive');
    j.surge('N', 3);
    j.surge('E', 9);
    j.surge('W', 2);

    const chosen: string[] = [];
    let previous = j.phase;
    for (let i = 0; i < 4000; i++) {
      j.step(STEP, []);
      if (j.phase !== previous) {
        previous = j.phase;
        if (j.total() > 0) chosen.push(APPROACHES[j.phase]);
      }
    }

    expect(chosen[0]).toBe('E');
    expect(chosen).not.toContain('S');
  });

  it('skips approaches with no demand', () => {
    const j = new Junction('adaptive');
    let tick = 0;
    for (let i = 0; i < 6000; i++) {
      tick++;
      const arrivals = tick % 20 === 0 ? (['N', 'E'] as const).map((a) => ({ a, c: '#fff' })) : [];
      j.step(STEP, arrivals);
      if (j.total() > 0) expect(['S', 'W']).not.toContain(APPROACHES[j.phase]);
    }
  });

  it('fixed mode rotates in sequence order', () => {
    const j = new Junction('fixed');
    j.surge('W', 20);
    const seen: number[] = [];
    let previous = j.phase;
    for (let i = 0; i < 4000; i++) {
      j.step(STEP, []);
      if (j.phase !== previous) {
        previous = j.phase;
        seen.push(j.phase);
      }
    }
    expect(seen.slice(0, 4)).toEqual([1, 2, 3, 0]);
  });
});

describe('clearance intervals', () => {
  it('keeps yellow at 3 s and all-red at 2 s in every mode', () => {
    for (const mode of ['fixed', 'adaptive'] as const) {
      const j = new Junction(mode);
      j.surge('N', 8);
      j.surge('E', 8);

      const yellows: number[] = [];
      const allReds: number[] = [];
      let previous = j.interval;
      let enteredAt = 0;
      let clock = 0;

      for (let i = 0; i < 6000; i++) {
        j.step(STEP, []);
        clock += STEP;
        if (j.interval === previous) continue;
        const spent = clock - enteredAt;
        if (previous === 'Y') yellows.push(spent);
        if (previous === 'R') allReds.push(spent);
        previous = j.interval;
        enteredAt = clock;
      }

      expect(yellows.length).toBeGreaterThan(0);
      expect(allReds.length).toBeGreaterThan(0);
      for (const d of yellows) {
        expect(d).toBeGreaterThanOrEqual(TIMING.yellow - 1e-6);
        expect(d).toBeLessThanOrEqual(TIMING.yellow + STEP + 1e-6);
      }
      for (const d of allReds) {
        expect(d).toBeGreaterThanOrEqual(TIMING.allred - 1e-6);
        expect(d).toBeLessThanOrEqual(TIMING.allred + STEP + 1e-6);
      }
    }
  });
});

describe('average wait', () => {
  it('counts cars still queued, not only the ones already served', () => {
    const j = new Junction('fixed');
    // East is held red behind the opening North phase, so nobody is released.
    j.surge('E', 6);
    run(j, 8, () => []);
    expect(j.served).toBe(0);
    expect(j.avgWait()).toBeGreaterThan(0);
  });

  it('adaptive waits less than fixed on the same arrivals', () => {
    let adaptiveWins = 0;
    let fixedTotal = 0;
    let adaptiveTotal = 0;

    for (let seed = 1; seed <= 20; seed++) {
      const demand = new Demand(seed);
      const fixed = new Junction('fixed');
      const adaptive = new Junction('adaptive');
      for (let t = 0; t < 600; t += STEP) {
        const arrivals = demand.tick(STEP);
        fixed.step(STEP, arrivals);
        adaptive.step(
          STEP,
          arrivals.map((v) => ({ ...v }))
        );
      }
      if (adaptive.avgWait() < fixed.avgWait()) adaptiveWins++;
      fixedTotal += fixed.avgWait();
      adaptiveTotal += adaptive.avgWait();
    }

    expect(adaptiveWins).toBe(20);
    expect(adaptiveTotal / 20).toBeLessThan(fixedTotal / 20);
  });
});
