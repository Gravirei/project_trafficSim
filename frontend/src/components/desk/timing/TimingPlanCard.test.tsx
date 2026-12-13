import { act } from 'react';
import type { ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimingPlanCard } from './TimingPlanCard';
import type { ApiTimingPlan, ApiTimingSuggestion } from '@/lib/api/types';

/**
 * The timing plan a desk shows, and what it does with the two things that
 * reach it: a maintainer's change and the AI's request to widen a limit.
 */

const api = vi.hoisted(() => ({
  undoTiming: vi.fn(),
  closeIncident: vi.fn(),
  approveSuggestion: vi.fn(),
  rejectSuggestion: vi.fn(),
}));
const account = vi.hoisted(() => ({ role: 'ADMIN' }));

vi.mock('@/components/auth/SessionProvider', () => ({
  useSession: () => ({ session: { user: { role: account.role } }, status: 'ready', api }),
}));

vi.mock('next-intl', async () => (await import('./testIntl')).nextIntlMock());

// The workspace hoists a second copy of React to the root, which `next/link`
// resolves to; a link from there cannot share a renderer with this tree.
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return {
    default: ({ href, children, ...rest }: { href: string; children: ReactNode }) =>
      createElement('a', { href, ...rest }, children),
  };
});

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

const notice = {
  id: '7',
  actor: 'nusrat',
  at: '2026-12-12T09:00:00.000Z',
  reason: 'Queue on the north approach',
  via: null,
  previous: {
    yellow: 3,
    allred: 2,
    phases: [
      { idx: 0, green: 10, minGreen: 5, maxGreen: 60 },
      { idx: 1, green: 7, minGreen: 5, maxGreen: 60 },
    ],
  },
};

const widen = {
  id: '12',
  idx: 0,
  to: 45,
  why: ['It keeps maxing out'],
  whyI18n: [],
  test: {
    experimentId: 3,
    now: { avgWait: 30, p95Queue: 5, served: 100 },
    proposed: { avgWait: 24, p95Queue: 4, served: 110 },
    changePct: -20,
  },
  testReason: null,
  createdAt: '2026-12-12T08:00:00.000Z',
  expiresAt: null,
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const onEdit = vi.fn();
const onChanged = vi.fn();
const notify = vi.fn();

function draw(
  current: ApiTimingPlan,
  mode: 'fixed' | 'actuated' | 'ai' = 'fixed',
  editHref?: string
) {
  act(() => {
    root.render(
      <TimingPlanCard
        junctionId="j1"
        code="T01"
        mode={mode}
        plan={current}
        suggest={suggest}
        loading={false}
        error={null}
        onEdit={onEdit}
        editHref={editHref}
        onChanged={onChanged}
        notify={notify}
      />
    );
  });
}

const button = (label: string): HTMLButtonElement =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent === label
  )!;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  account.role = 'ADMIN';
  for (const mock of [onEdit, onChanged, notify, ...Object.values(api)]) mock.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('the plan card', () => {
  it('shows every phase with its green, its range and its load', () => {
    draw(plan());

    const rows = [...container.querySelectorAll('.tm-table > div')];
    expect(rows).toHaveLength(3);
    expect(rows[1].textContent).toContain('N · S · through');
    expect(rows[1].textContent).toContain('14 s');
    expect(rows[1].textContent).toContain('5–60 s');
    // 600 veh/h against what a 14 s green of a 31 s cycle can serve.
    expect(rows[1].textContent).toContain('23%');
    expect(rows[2].textContent).toContain('E · W · right turn');
    expect(rows[2].textContent).toContain('15%');

    expect(container.querySelector('.tm-plan')!.textContent).toContain('3 · 2 s');
    expect(container.querySelector('.tm-plan')!.textContent).toContain('31 s');
  });

  it('says what the plan does in the mode the junction is in', () => {
    draw(plan(), 'fixed');
    expect(container.querySelector('.tm-uses')!.textContent).toContain('T01 is in fixed mode');

    draw(plan(), 'actuated');
    expect(container.querySelector('.tm-uses')!.textContent).toContain('T01 is in adaptive mode');
  });

  it('offers the editor to whoever may edit, and says why not otherwise', () => {
    draw(plan({ canEdit: true }));
    act(() => button('Edit timing plan').click());
    expect(onEdit).toHaveBeenCalled();

    draw(plan({ canEdit: false }));
    expect(button('Edit timing plan')).toBeUndefined();
    expect(container.querySelector('.tm-readonly')!.textContent).toContain('Edit timing plans');
  });

  it('goes to the page that owns the editor when it is not beside this card', () => {
    draw(plan({ canEdit: true }), 'fixed', '/app/timing/j1?from=desk&edit=1');

    const link = container.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/app/timing/j1?from=desk&edit=1');
    expect(link?.textContent).toBe('Edit timing plan');
    expect(button('Edit timing plan')).toBeUndefined();
  });
});

describe('a maintainer’s change on the card', () => {
  it('shows an administrator who changed what, and why', () => {
    draw(plan({ notice }));

    expect(container.textContent).toContain('nusrat changed this plan');
    const row = container.querySelector('.tm-notice .tm-drow')!;
    expect(row.textContent).toContain('Green, P1 N · S · through');
    expect(row.querySelector('.a')!.textContent).toContain('10 s');
    expect(row.querySelector('.b')!.textContent).toContain('14 s');
    expect(container.textContent).toContain('Queue on the north approach');
  });

  it('says an AI request was approved when the change came from one', () => {
    draw(plan({ notice: { ...notice, via: 'suggestion:12' } }));
    expect(container.textContent).toContain('nusrat approved an AI request');
  });

  it('puts the previous plan back, and closes the notice', async () => {
    draw(plan({ notice }));

    await act(async () => button('Undo').click());
    expect(api.undoTiming).toHaveBeenCalledWith('j1');
    expect(onChanged).toHaveBeenCalled();
    expect(notify.mock.calls[0][0]).toContain('nusrat');

    await act(async () => button('Mark as seen').click());
    expect(api.closeIncident).toHaveBeenCalledWith('7');
  });
});

describe('the AI’s request to widen a limit', () => {
  const aiPlan = plan({
    phases: [
      { ...plan().phases[0], maxGreen: 35, aiMinGreen: 6, aiMaxGreen: 28 },
      plan().phases[1],
    ],
    widenRequest: widen,
  });

  it('shows the request, its evidence and what the simulator said', () => {
    draw(aiPlan, 'ai');

    expect(container.textContent).toContain('The AI asks to widen a limit');
    const row = container.querySelector('.tm-aireq .tm-drow')!;
    expect(row.textContent).toContain('Longest limit, P1 N · S · through');
    expect(row.querySelector('.a')!.textContent).toContain('35 s');
    expect(row.querySelector('.b')!.textContent).toContain('45 s');
    expect(container.textContent).toContain('It keeps maxing out');
    expect(container.textContent).toContain('-20%');
    // The limits column carries what the AI uses now.
    expect(container.querySelector('.tm-table .rng small')!.textContent).toContain('AI 6–28');
  });

  it('says so when a phase falls outside the AI bounds', () => {
    draw(
      plan({
        phases: [
          { ...plan().phases[0], minGreen: 40, maxGreen: 60, effective: null },
          plan().phases[1],
        ],
        aiBounds: { min: 5, max: 30 },
      }),
      'ai'
    );

    const first = container.querySelectorAll('.tm-table > div')[1];
    expect(first.querySelector('.rng small')!.textContent).toContain(
      'the AI does not tune this phase'
    );
  });

  it('widens the limit, and tells the person what changed', async () => {
    draw(aiPlan, 'ai');

    await act(async () => button('Widen to 45 s').click());
    expect(api.approveSuggestion).toHaveBeenCalledWith('12');
    expect(onChanged).toHaveBeenCalled();
    expect(notify.mock.calls[0][0]).toContain('P1');
  });

  it('keeps the limit, and says why', async () => {
    draw(aiPlan, 'ai');

    await act(async () => button('Keep 35 s').click());
    expect(api.rejectSuggestion).toHaveBeenCalledWith('12', expect.stringContaining('35'));
    expect(notify.mock.calls[0][0]).toContain('24 h');
  });

  it('tells a maintainer who widened it that the administrators know', async () => {
    account.role = 'MAINTAINER';
    draw(aiPlan, 'ai');

    await act(async () => button('Widen to 45 s').click());
    expect(notify.mock.calls[0][0]).toContain('admins');
  });
});
