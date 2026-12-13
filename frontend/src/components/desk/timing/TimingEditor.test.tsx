import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimingEditor } from './TimingEditor';
import type { ApiTimingPlan, ApiTimingSuggestion } from '@/lib/api/types';
import type { JunctionDef } from '@/lib/sim/types';

/**
 * The editor drawer: what a person changes, what it refuses, and what it
 * sends. Nothing is saved before the review step, so most of what is checked
 * here is what the draft does before it is applied.
 */

const api = vi.hoisted(() => ({
  updateTiming: vi.fn(),
  testTiming: vi.fn(),
}));

vi.mock('@/components/auth/SessionProvider', () => ({
  useSession: () => ({
    session: { user: { role: 'ADMIN' } },
    status: 'ready',
    api,
  }),
}));

vi.mock('next-intl', async () => (await import('./testIntl')).nextIntlMock());

const limits = {
  thru: { min: 7, max: 120 },
  left: { min: 5, max: 60 },
  yellow: { min: 3, max: 6 },
  allred: { min: 1, max: 4 },
  range: { min: 5, max: 60 },
};

const plan = (over: Partial<ApiTimingPlan> = {}): ApiTimingPlan => ({
  yellow: 3,
  allred: 2,
  legNames: ['N', 'E', 'S', 'W'],
  phases: [
    {
      idx: 0,
      name: 'N · S THROUGH',
      kind: 'thru',
      legs: [0, 2],
      moves: [
        [0, 'T'],
        [2, 'T'],
      ],
      green: 14,
      minGreen: 5,
      maxGreen: 60,
      aiMinGreen: null,
      aiMaxGreen: null,
      aiSetAt: null,
      effective: { min: 5, max: 60 },
    },
    {
      idx: 1,
      name: 'E · W RIGHT',
      kind: 'left',
      legs: [1, 3],
      moves: [
        [1, 'R'],
        [3, 'R'],
      ],
      green: 7,
      minGreen: 5,
      maxGreen: 60,
      aiMinGreen: null,
      aiMaxGreen: null,
      aiSetAt: null,
      effective: { min: 5, max: 60 },
    },
  ],
  limits,
  aiBounds: { min: 5, max: 60 },
  updatedAt: '2026-12-12T10:00:00.000Z',
  updatedBy: 'admin',
  canEdit: true,
  notice: null,
  widenRequest: null,
  ...over,
});

const suggest: ApiTimingSuggestion = {
  greens: [20, 12],
  cycle: 60,
  source: 'controller',
  days: 7,
  phases: [
    {
      idx: 0,
      name: 'N · S THROUGH',
      kind: 'thru',
      flow: 600,
      lanes: 2,
      moves: [{ leg: 0, flow: 600, lanes: 2 }],
    },
    {
      idx: 1,
      name: 'E · W RIGHT',
      kind: 'left',
      flow: 100,
      lanes: 1,
      moves: [{ leg: 1, flow: 100, lanes: 1 }],
    },
  ],
  legs: [600, 100, 600, 100],
};

const def: JunctionDef = {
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
  phases: [
    {
      name: 'N · S THROUGH',
      short: 'N·S',
      dur: 'thru',
      moves: [
        [0, 'T'],
        [2, 'T'],
      ],
    },
    {
      name: 'E · W RIGHT',
      short: 'E·W·R',
      dur: 'left',
      moves: [
        [1, 'R'],
        [3, 'R'],
      ],
    },
  ],
  mapPos: { lat: 24.3, lng: 88.5 },
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const onDraft = vi.fn();
const onClose = vi.fn();
const onApplied = vi.fn();
const notify = vi.fn();

function draw(current: ApiTimingPlan = plan(), mode: 'fixed' | 'actuated' | 'ai' = 'fixed') {
  act(() => {
    root.render(
      <TimingEditor
        junctionId="j1"
        code="T01"
        def={def}
        mode={mode}
        plan={current}
        suggest={suggest}
        isAdmin
        initial={null}
        onDraft={onDraft}
        onClose={onClose}
        onApplied={onApplied}
        notify={notify}
      />
    );
  });
}

const button = (label: string): HTMLButtonElement =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent === label
  )!;
const numberBox = (label: string): HTMLInputElement =>
  container.querySelector<HTMLInputElement>(`input[type="number"][aria-label="${label}"]`)!;
const slider = (label: string): HTMLInputElement =>
  container.querySelector<HTMLInputElement>(`input[type="range"][aria-label="${label}"]`)!;

/** Types into a controlled field the way a person would. */
function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype,
    'value'
  )!.set!;
  act(() => {
    setter.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const GREEN_ONE = 'Green, P1 N · S · through in seconds';

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  for (const mock of [onDraft, onClose, onApplied, notify, ...Object.values(api)]) mock.mockReset();
  api.updateTiming.mockResolvedValue(plan());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('editing a draft', () => {
  it('shows the plan in force and what each phase serves', () => {
    draw();
    expect(numberBox(GREEN_ONE).value).toBe('14');
    expect(container.textContent).toContain('N 600 veh/h');
    // 600 veh/h against a 14 s green of a 31 s cycle.
    expect(container.textContent).toContain('load 23%');
    expect(container.querySelector('.tm-impact')!.textContent).toContain('31 s');
  });

  it('keeps a slider and its number box in step, and tells the preview', () => {
    draw();
    type(slider('Green, P1 N · S · through'), '30');
    expect(numberBox(GREEN_ONE).value).toBe('30');
    expect(onDraft).toHaveBeenLastCalledWith(expect.objectContaining({ greens: [30, 7] }));
  });

  it('will not review a draft that has not changed', () => {
    draw();
    expect(button('Review changes').disabled).toBe(true);
    expect(container.textContent).toContain('No changes yet');

    type(numberBox(GREEN_ONE), '20');
    expect(button('Review changes').disabled).toBe(false);
    expect(container.textContent).toContain('1 change');
  });

  it('refuses a value the controller would refuse', () => {
    draw();
    type(numberBox(GREEN_ONE), '6');

    const message = container.querySelector('.tm-sl .tm-msg.bad')!;
    expect(message.textContent).toContain('Green');
    expect(message.textContent).toContain('shorter than 7 s');
    expect(button('Review changes').disabled).toBe(true);
  });

  it('calls a clearance under its minimum a safety minimum', () => {
    draw();
    type(numberBox('Yellow in seconds'), '2');

    expect(container.querySelector('.tm-sl .tm-msg.bad')!.textContent).toContain('safety minimum');
  });

  it('warns about a short green, and still lets it be reviewed', () => {
    draw();
    type(numberBox(GREEN_ONE), '9');

    expect(container.querySelector('.tm-sl .tm-msg.warn')!.textContent).toContain('pedestrians');
    expect(button('Review changes').disabled).toBe(false);
  });

  it('refuses a range whose longest is not above its shortest', () => {
    draw();
    type(numberBox('Shortest green, P1 N · S · through'), '60');

    expect(container.querySelector('.tm-rg .tm-msg.bad')!.textContent).toContain(
      'Longest must be more than the shortest'
    );
  });

  it('resets the draft to the plan in force', () => {
    draw();
    type(numberBox(GREEN_ONE), '20');
    act(() => button('Reset').click());
    expect(numberBox(GREEN_ONE).value).toBe('14');
    expect(button('Review changes').disabled).toBe(true);
  });
});

describe('the suggestion from traffic', () => {
  it('fills the greens, says where they came from, and takes them back', () => {
    draw();
    act(() => button('Suggest from traffic').click());

    expect(numberBox(GREEN_ONE).value).toBe('20');
    expect(numberBox('Green, P2 E · W · right turn in seconds').value).toBe('12');
    expect(container.querySelector('.tm-sugg')!.textContent).toContain('last 7 days');
    expect(notify).toHaveBeenCalled();

    act(() => button('Undo suggestion').click());
    expect(numberBox(GREEN_ONE).value).toBe('14');
    expect(numberBox('Green, P2 E · W · right turn in seconds').value).toBe('7');
  });
});

describe('the AI’s range on an AI junction', () => {
  const aiPlan = plan({
    phases: [{ ...plan().phases[0], aiMinGreen: 6, aiMaxGreen: 35 }, plan().phases[1]],
  });

  it('shows the limits and what the AI uses inside them', () => {
    draw(aiPlan, 'ai');
    expect(container.textContent).toContain('Limits per phase');
    expect(container.querySelector('.tm-ainow')!.textContent).toContain('6–35');
    expect(container.querySelector('.tm-rviz')).not.toBeNull();
  });

  it('warns when a new limit would cut the range the AI uses', () => {
    draw(aiPlan, 'ai');
    type(numberBox('Longest limit, P1 N · S · through'), '30');

    const warning = container.querySelector('.tm-rg .tm-msg.warn')!;
    expect(warning.textContent).toContain('6–35');
    expect(warning.textContent).toContain('pulled inside your new limits');
    expect(button('Review changes').disabled).toBe(false);
  });
});

describe('testing the draft in the simulator', () => {
  it('runs both plans and shows what came back', async () => {
    api.testTiming.mockResolvedValue({ experimentId: 9, currentWait: 30, draftWait: 24 });
    draw();
    type(numberBox(GREEN_ONE), '20');

    await act(async () => button('Run 15-minute test · same arrivals').click());

    const [id, patch] = api.testTiming.mock.calls[0];
    expect(id).toBe('j1');
    expect(patch.phases[0]).toMatchObject({ idx: 0, green: 20 });
    expect(container.textContent).toContain('Simulator result');
    expect(container.textContent).toContain('30.0');
    expect(container.textContent).toContain('24.0');
    expect(container.textContent).toContain('-20%');
  });

  it('needs a change before it will run', () => {
    draw();
    expect(button('Run 15-minute test · same arrivals').disabled).toBe(true);
    expect(container.textContent).toContain('Change something first');
  });
});

describe('the review step', () => {
  it('lists what changes, checks it, and applies it from the next cycle', async () => {
    draw(plan(), 'actuated');
    type(numberBox(GREEN_ONE), '20');
    act(() => button('Review changes').click());

    expect(container.textContent).toContain('What changes at T01');
    const row = container.querySelector('.tm-diff .tm-drow')!;
    expect(row.textContent).toContain('Green, P1 N · S · through');
    expect(row.querySelector('.a')!.textContent).toContain('14 s');
    expect(row.querySelector('.b')!.textContent).toContain('20 s');
    expect(container.textContent).toContain('Every value is inside the safety limits');
    expect(container.textContent).toContain('Takes effect from the next cycle');

    act(() => container.querySelector<HTMLInputElement>('.tm-check input')!.click());
    type(container.querySelector('textarea')!, 'Evening peak');
    await act(async () => button('Apply from next cycle').click());

    expect(api.updateTiming).toHaveBeenCalledWith('j1', {
      yellow: 3,
      allred: 2,
      phases: [
        { idx: 0, green: 20, minGreen: 5, maxGreen: 60 },
        { idx: 1, green: 7, minGreen: 5, maxGreen: 60 },
      ],
      reason: 'Evening peak',
      alsoSetFixed: true,
    });
    expect(onApplied.mock.calls[0][0]).toContain('T01');
  });

  it('goes back to the draft without applying anything', () => {
    draw();
    type(numberBox(GREEN_ONE), '20');
    act(() => button('Review changes').click());
    act(() => button('Back').click());

    expect(api.updateTiming).not.toHaveBeenCalled();
    expect(numberBox(GREEN_ONE).value).toBe('20');
  });

  it('says the simulator has not been run when it has not', () => {
    draw();
    type(numberBox(GREEN_ONE), '20');
    act(() => button('Review changes').click());
    expect(container.textContent).toContain('Not tested in the simulator');
  });
});
