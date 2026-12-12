import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CyclePreview } from './CyclePreview';
import type { JunctionDef, Phase } from '@/lib/sim/types';
import type { TimingValues } from '@/lib/timing/plan';

/**
 * The cycle preview: the junction drawn at its real leg angles, and the plan
 * played on it. What is checked is which head and which arrow a phase lights,
 * because that is what makes the picture true to the controller.
 */

vi.mock('next-intl', async () => (await import('./testIntl')).nextIntlMock());

const def = (phases: Phase[]): JunctionDef => ({
  id: 'j1',
  code: 'T01',
  name: 'Test junction',
  shape: 'cross',
  legs: [0, 90, 180, 270],
  legNames: ['N', 'E', 'S', 'W'],
  legFull: ['NORTH', 'EAST', 'SOUTH', 'WEST'],
  legLabel: ['N', 'E', 'S', 'W'],
  hw: 68,
  moveW: { T: 1, L: 1, R: 1, '*': 1 },
  phases,
  mapPos: { lat: 24.3, lng: 88.5 },
});

const through: Phase = {
  name: 'N · S THROUGH',
  short: 'N·S',
  dur: 'thru',
  moves: [
    [0, 'T'],
    [2, 'T'],
  ],
};
const right: Phase = {
  name: 'E · W RIGHT',
  short: 'E·W·R',
  dur: 'left',
  moves: [
    [1, 'R'],
    [3, 'R'],
  ],
};

const current: TimingValues = {
  yellow: 3,
  allred: 2,
  greens: [14, 7],
  minGreens: [5, 5],
  maxGreens: [60, 60],
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function draw(junction: JunctionDef, draft: TimingValues | null = null) {
  act(() => {
    root.render(
      <CyclePreview def={junction} current={current} draft={draft} legs={[600, 100, 600, 100]} />
    );
  });
}

const button = (label: string): HTMLButtonElement =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent === label
  )!;

/** The green lamp of each leg's head, in leg order. */
const greenLamps = (): Element[] => [...container.querySelectorAll('circle[fill="#35e0bd"]')];
const litArrows = (): Element[] => [...container.querySelectorAll('.arw.lit')];

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('the junction diagram', () => {
  it('draws every leg with a signal head and its flow', () => {
    draw(def([through, right]));

    expect([...container.querySelectorAll('rect.head')].length).toBe(4);
    const flows = [...container.querySelectorAll('.tagq')].map((tag) => tag.textContent);
    expect(flows).toEqual(['600 veh/h', '100 veh/h', '600 veh/h', '100 veh/h']);
  });

  it('lights the heads of the legs the running phase serves', () => {
    draw(def([through, right]));

    // The first segment is the first phase's green: legs 0 and 2 run, 1 and 3 wait.
    expect(greenLamps().map((lamp) => lamp.getAttribute('opacity'))).toEqual([
      '1',
      '0.14',
      '1',
      '0.14',
    ]);
    expect(litArrows().length).toBe(2);
  });

  it('lights only the arrow when the running phase is a right turn', () => {
    draw(def([right, through]));

    expect(greenLamps().map((lamp) => lamp.getAttribute('opacity'))).toEqual([
      '0.14',
      '0.14',
      '0.14',
      '0.14',
    ]);
    expect(litArrows().length).toBe(2);
  });

  it('has no right-turn arrow where no phase runs right turns alone', () => {
    draw(
      def([
        {
          name: 'N ALL',
          short: 'N',
          dur: 'thru',
          moves: [
            [0, 'T'],
            [0, 'L'],
            [0, 'R'],
          ],
        },
        {
          name: 'S ALL',
          short: 'S',
          dur: 'thru',
          moves: [
            [2, 'T'],
            [2, 'L'],
            [2, 'R'],
          ],
        },
      ])
    );

    expect([...container.querySelectorAll('rect.head')].length).toBe(4);
    // One arrow a leg: the straight one, lit for the one leg the first phase serves.
    expect([...container.querySelectorAll('path.arw')].length).toBe(4);
    expect(litArrows().length).toBe(1);
  });
});

describe('the cycle bar', () => {
  it('has a green, a yellow and an all-red for every phase', () => {
    draw(def([through, right]));

    const bar = container.querySelector('.tm-cyclebar')!;
    expect([...bar.querySelectorAll(':scope > div')].length).toBe(6);
    expect([...bar.querySelectorAll('.g')].length).toBe(2);
    expect(bar.querySelector('.g')!.textContent).toContain('P1 14s');
    expect(container.querySelector('.tm-cycleaxis')!.textContent).toContain('31 s cycle');
  });

  it('plays the plan in force, and the draft while one is open', () => {
    draw(def([through, right]));
    expect(container.querySelector('.tm-src')!.textContent).toBe('Current plan');

    draw(def([through, right]), { ...current, greens: [30, 7] });
    expect(container.querySelector('.tm-src')!.textContent).toBe('Draft');
    expect(container.querySelector('.tm-cycleaxis')!.textContent).toContain('47 s cycle');
  });

  it('falls back to the plan in force when the draft is not whole', () => {
    draw(def([through, right]), { ...current, greens: [Number.NaN, 7] });
    expect(container.querySelector('.tm-src')!.textContent).toBe('Current plan');
  });

  it('pauses and plays', () => {
    draw(def([through, right]));
    expect(button('Pause')).toBeDefined();

    act(() => button('Pause').click());
    expect(button('Play')).toBeDefined();

    act(() => button('Play').click());
    expect(button('Pause')).toBeDefined();
  });
});
