import { act } from 'react';
import type { ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimingPlansView } from './TimingPlansView';
import type { ApiTimingOverviewRow } from '@/lib/api/types';

/**
 * The Timing plans list: what each account is shown, what every filter does to
 * it, and where a card leads.
 */

const api = vi.hoisted(() => ({ getTimingOverview: vi.fn() }));
const account = vi.hoisted(() => ({
  role: 'ADMIN' as 'ADMIN' | 'MAINTAINER',
  rows: [] as ApiTimingOverviewRow[],
}));

vi.mock('@/components/auth/SessionProvider', () => ({
  useSession: () => ({ status: 'ready', session: { user: { role: account.role } }, api }),
}));

vi.mock('next-intl', async () => {
  const { nextIntlMock } = await import('@/components/desk/timing/testIntl');
  return { ...nextIntlMock(), useLocale: () => 'en', useNow: () => new Date() };
});

vi.mock('next/navigation', () => ({
  usePathname: () => '/app/timing',
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ replace: () => {}, push: () => {}, back: () => {} }),
}));

vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return {
    default: ({ href, children, ...rest }: { href: string; children: ReactNode }) =>
      createElement('a', { href, ...rest }, children),
  };
});

// The icons resolve to the workspace's other copy of React, which this renderer cannot share.
vi.mock('lucide-react', () => ({ Search: () => null, LayoutGrid: () => null, List: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (over: Partial<ApiTimingOverviewRow> = {}): ApiTimingOverviewRow => ({
  id: 'osm2157270760',
  code: 'T14',
  name: 'Jalaluddin Ahmad Road',
  zone: 'North',
  mode: 'actuated',
  lanes: 1,
  legs: [
    { name: 'N', angle: 0 },
    { name: 'E', angle: 90 },
    { name: 'S', angle: 180 },
    { name: 'W', angle: 270 },
  ],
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
      load: 0.5,
    },
    {
      idx: 1,
      name: 'E · W THROUGH',
      kind: 'thru',
      legs: [1, 3],
      moves: [
        [1, 'T'],
        [3, 'T'],
      ],
      green: 14,
      load: 0.4,
    },
  ],
  yellow: 3,
  allred: 2,
  cycle: 38,
  busiest: { idx: 0, load: 0.5 },
  estWait: 22,
  updatedAt: '2026-12-10T08:00:00.000Z',
  flags: { nearCapacity: false, aiRequest: false, changedAt: null, changedBy: null },
  canEdit: true,
  ...over,
});

const calm = { nearCapacity: false, aiRequest: false, changedAt: null, changedBy: null };

let container: HTMLDivElement;
let root: Root;

async function draw(): Promise<void> {
  await act(async () => {
    root.render(<TimingPlansView />);
  });
}

/** The list again, as a browser would rebuild it from the URL. */
async function redraw(): Promise<void> {
  act(() => root.unmount());
  container.remove();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await draw();
}

const cards = (): HTMLElement[] => [
  ...container.querySelectorAll<HTMLElement>('.tp-card:not(.tp-skeleton)'),
];
const zoneNames = (): (string | null)[] =>
  [...container.querySelectorAll('.tp-zname')].map((node) => node.textContent);
const calls = (): (string | null)[] =>
  [...container.querySelectorAll('.tp-go')].map((node) => node.textContent);
const text = (selector: string): string | null =>
  container.querySelector(selector)?.textContent ?? null;

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find(
    (node) => node.textContent?.trim() === label
  );
  if (!found) throw new Error(`no button reading "${label}"`);
  return found;
}

function titled(title: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(`button[title="${title}"]`);
  if (!found) throw new Error(`no button titled "${title}"`);
  return found;
}

function click(node: HTMLElement): void {
  act(() => node.click());
}

function type(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function choose(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

const flexOf = (node: Element): number =>
  Number(/flex:\s*([\d.]+)/.exec(node.getAttribute('style') ?? '')?.[1]);

beforeEach(() => {
  window.history.replaceState(null, '', '/app/timing');
  account.role = 'ADMIN';
  account.rows = [];
  api.getTimingOverview.mockReset();
  api.getTimingOverview.mockImplementation(() => Promise.resolve(account.rows));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/* --------------------------------------------------------------- the list */

describe('what an account is shown', () => {
  it('sits in the console page wrapper, under its own heading', async () => {
    account.rows = [row()];
    await draw();

    expect(container.firstElementChild?.className).toContain('content');
    expect(text('.pagehead .crumb')).toBe('Operations · Rajshahi network');
    expect(text('.pagehead h1')).toBe('Timing plans');
  });

  it('is every junction by zone for an administrator, each one editable', async () => {
    account.rows = [
      row(),
      row({ id: 'osm2', code: 'T15', name: 'Greater Road' }),
      row({ id: 'osm3', code: 'T01', name: 'Dhaka Road', zone: 'West' }),
    ];
    await draw();

    expect(cards()).toHaveLength(3);
    expect(zoneNames()).toEqual(['North', 'West']);
    expect(text('.tp-who')).toBe('All 3 junctions');
    expect(text('.tp-hello .tp-hint')).toBe('You can edit every plan.');
    expect(calls()).toEqual(['Edit →', 'Edit →', 'Edit →']);
  });

  it('is their own junctions for a maintainer, read only without the permission', async () => {
    account.role = 'MAINTAINER';
    account.rows = [
      row({ canEdit: false }),
      row({ id: 'osm2', code: 'T15', name: 'Greater Road', canEdit: false }),
    ];
    await draw();

    expect(cards()).toHaveLength(2);
    expect(text('.tp-who')).toBe('Your 2 junctions · North');
    expect(text('.tp-hello .tp-hint')).toBe('Read only — editing needs “Edit timing plans”.');
    expect(calls()).toEqual(['View →', 'View →']);
  });

  it('says a maintainer with the permission is watched by the administrators', async () => {
    account.role = 'MAINTAINER';
    account.rows = [row()];
    await draw();

    expect(text('.tp-hello .tp-hint')).toBe(
      'You can edit these plans; admins are notified of each change.'
    );
  });

  it('links a card to its junction, carrying the filters and never asking for the editor', async () => {
    account.rows = [
      row({ code: 'T14', canEdit: true }),
      row({ id: 'osm2', code: 'T15', canEdit: false }),
    ];
    window.history.replaceState(null, '', '/app/timing?zone=North');
    await draw();

    expect(cards().map((card) => card.getAttribute('href'))).toEqual([
      '/app/timing/T14?zone=North',
      '/app/timing/T15?zone=North',
    ]);
    // The footer still says what the reader may do there.
    expect(calls()).toEqual(['Edit →', 'View →']);
  });

  it('links a compact row the same way', async () => {
    account.rows = [row({ code: 'T14', canEdit: true })];
    window.history.replaceState(null, '', '/app/timing?view=compact');
    await draw();

    expect(container.querySelector('.tp-row')?.getAttribute('href')).toBe(
      '/app/timing/T14?view=compact'
    );
  });
});

/* ------------------------------------------------------------- the flags */

describe('what brings a card forward', () => {
  it('counts the junctions that need attention and says why', async () => {
    account.rows = [
      row({
        busiest: { idx: 0, load: 1.2 },
        flags: { ...calm, nearCapacity: true },
      }),
      row({ id: 'osm2', code: 'T15', flags: { ...calm, aiRequest: true } }),
      row({ id: 'osm3', code: 'T01' }),
    ];
    await draw();

    expect(text('.tp-need b')).toBe('2');
    expect(text('.tp-flag.tp-hot')).toBe('over capacity');
    expect(text('.tp-flag.tp-ai')).toBe('AI asks');
    expect(cards()[0].className).toContain('tp-att');
    expect(cards()[2].className).not.toContain('tp-att');
  });

  it('says near capacity below 100%, and shows no wait past three minutes', async () => {
    account.rows = [
      row({
        busiest: { idx: 0, load: 0.94 },
        estWait: null,
        flags: { ...calm, nearCapacity: true },
      }),
    ];
    await draw();

    expect(text('.tp-flag.tp-hot')).toBe('near capacity');
    expect(cards()[0].textContent).toContain('3m+');
  });

  it('names the maintainer whose change an administrator has not read', async () => {
    account.rows = [
      row({
        flags: {
          ...calm,
          changedBy: { name: 'Salma Senior' },
          changedAt: '2026-12-10T08:00:00.000Z',
        },
      }),
    ];
    await draw();

    expect(text('.tp-flag.tp-ch')).toBe('changed by Salma Senior');
  });

  it('says changed today for a change the reader cannot be told about', async () => {
    account.rows = [
      row({ flags: { ...calm, changedAt: new Date(Date.now() - 3_600_000).toISOString() } }),
    ];
    await draw();

    expect(text('.tp-flag.tp-ch')).toBe('changed today');
  });

  it('falls back to what the plan is when nothing needs attention', async () => {
    account.rows = [row()];
    await draw();

    expect(text('.tp-foot .tp-hint')).toContain('2 phases');
    expect(text('.tp-foot .tp-hint')).toContain('saved 10 Dec');
  });
});

/* ----------------------------------------------------------- the drawing */

describe('how a junction is drawn', () => {
  it('colours each road by the busiest phase that serves it', async () => {
    account.rows = [
      row({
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
            load: 0.5,
          },
          {
            idx: 1,
            name: 'E · W THROUGH',
            kind: 'thru',
            legs: [1, 3],
            moves: [
              [1, 'T'],
              [3, 'T'],
            ],
            green: 20,
            load: 1.05,
          },
        ],
        busiest: { idx: 1, load: 1.05 },
      }),
    ];
    await draw();

    const roads = [...container.querySelectorAll('.tp-glyph line[stroke]')].map((line) =>
      line.getAttribute('stroke')
    );
    expect(roads).toEqual(['var(--mint-2)', 'var(--pink-2)', 'var(--mint-2)', 'var(--pink-2)']);
  });

  it('marks a phase between 90% and capacity amber', async () => {
    account.rows = [
      row({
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
            load: 0.95,
          },
          {
            idx: 1,
            name: 'E · W THROUGH',
            kind: 'thru',
            legs: [1, 3],
            moves: [
              [1, 'T'],
              [3, 'T'],
            ],
            green: 14,
            load: 0.4,
          },
        ],
        busiest: { idx: 0, load: 0.95 },
      }),
    ];
    await draw();

    const first = container.querySelector('.tp-strip .tp-sg');
    // jsdom writes the colour it was given back as rgb().
    expect(first?.getAttribute('style')).toContain('rgb(242, 193, 75)');
  });

  it('sizes each block by its green and leaves the clearance between', async () => {
    account.rows = [
      row({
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
            load: 0.5,
          },
          {
            idx: 1,
            name: 'E · W THROUGH',
            kind: 'thru',
            legs: [1, 3],
            moves: [
              [1, 'T'],
              [3, 'T'],
            ],
            green: 20,
            load: 0.4,
          },
        ],
        busiest: { idx: 0, load: 0.5 },
      }),
    ];
    await draw();

    const blocks = [...container.querySelectorAll('.tp-strip .tp-sg')];
    const gaps = [...container.querySelectorAll('.tp-strip .tp-sc')];
    expect(blocks.map(flexOf)).toEqual([14, 20]);
    expect(gaps.map(flexOf)).toEqual([5, 5]);
    expect(blocks[0].textContent).toBe('P1');
    expect(container.querySelector('.tp-strip')?.getAttribute('title')).toBe('Fixed cycle 38 s');
  });
});

/* -------------------------------------------------------------- the filters */

describe('the filters', () => {
  const set = () => {
    account.rows = [
      row({ id: 'a', code: 'T14', zone: 'North', mode: 'actuated' }),
      row({ id: 'b', code: 'T15', zone: 'North', mode: 'fixed' }),
      row({ id: 'c', code: 'T01', zone: 'West', mode: 'ai' }),
      row({
        id: 'd',
        code: 'T02',
        zone: 'West',
        mode: 'actuated',
        busiest: { idx: 0, load: 1.1 },
        flags: { ...calm, nearCapacity: true },
      }),
    ];
  };

  it('narrows by zone, and the URL says which', async () => {
    set();
    await draw();
    expect(cards()).toHaveLength(4);

    click(button('West'));
    expect(cards().map((card) => card.querySelector('.tp-code')?.textContent)).toEqual([
      'T02',
      'T01',
    ]);
    expect(window.location.search).toBe('?zone=West');
  });

  it('narrows by mode', async () => {
    set();
    await draw();

    click(button('Fixed'));
    expect(cards()).toHaveLength(1);
    expect(cards()[0].querySelector('.tp-code')?.textContent).toBe('T15');
    expect(window.location.search).toBe('?mode=fixed');
  });

  it('narrows by what is typed, on the code or the road', async () => {
    set();
    await draw();

    const search = container.querySelector<HTMLInputElement>('.tp-search input');
    if (!search) throw new Error('no search box');
    type(search, 'dhaka');
    expect(cards()).toHaveLength(0);
    expect(text('.tp-state')).toContain('No junction matches.');

    type(search, 't01');
    expect(cards().map((card) => card.querySelector('.tp-code')?.textContent)).toEqual(['T01']);
    expect(window.location.search).toBe('?q=t01');
  });

  it('narrows to what needs attention', async () => {
    set();
    await draw();

    click(container.querySelector<HTMLElement>('.tp-need')!);
    expect(cards().map((card) => card.querySelector('.tp-code')?.textContent)).toEqual(['T02']);
    expect(window.location.search).toBe('?need=1');
  });

  it('sorts by attention first, then by load or by code', async () => {
    account.rows = [
      row({ id: 'a', code: 'T14', busiest: { idx: 0, load: 1.5 } }),
      row({
        id: 'b',
        code: 'T02',
        busiest: { idx: 0, load: 1.1 },
        flags: { ...calm, nearCapacity: true },
      }),
      row({ id: 'c', code: 'T15', busiest: { idx: 0, load: 0.2 } }),
    ];
    await draw();
    const codes = () => cards().map((card) => card.querySelector('.tp-code')?.textContent);
    const select = () => container.querySelector<HTMLSelectElement>('.tp-sort select')!;

    // The junction that needs attention leads, though another is busier.
    expect(codes()).toEqual(['T02', 'T14', 'T15']);

    choose(select(), 'load');
    expect(codes()).toEqual(['T14', 'T02', 'T15']);
    expect(window.location.search).toBe('?sort=load');

    choose(select(), 'code');
    expect(codes()).toEqual(['T02', 'T14', 'T15']);
  });

  it('switches to the compact list', async () => {
    set();
    await draw();

    click(titled('Compact list'));
    expect(cards()).toHaveLength(0);
    expect(container.querySelectorAll('.tp-row')).toHaveLength(4);
    expect(window.location.search).toBe('?view=compact');
  });

  it('reopens the same filtered list from the URL', async () => {
    set();
    await draw();

    click(button('West'));
    click(container.querySelector<HTMLElement>('.tp-need')!);
    expect(window.location.search).toBe('?zone=West&need=1');
    expect(cards()).toHaveLength(1);

    await redraw();
    expect(cards().map((card) => card.querySelector('.tp-code')?.textContent)).toEqual(['T02']);
  });

  it('clears the filters from the empty state', async () => {
    set();
    await draw();

    const search = container.querySelector<HTMLInputElement>('.tp-search input');
    if (!search) throw new Error('no search box');
    type(search, 'nothing here');
    expect(cards()).toHaveLength(0);

    click(button('Clear filters'));
    expect(cards()).toHaveLength(4);
    expect(window.location.search).toBe('');
  });
});

/* ------------------------------------------------------------ the states */

describe('while the list is loading or fails', () => {
  it('shows skeleton cards until the junctions arrive', async () => {
    let resolve: (rows: ApiTimingOverviewRow[]) => void = () => {};
    api.getTimingOverview.mockImplementation(
      () => new Promise<ApiTimingOverviewRow[]>((done) => (resolve = done))
    );
    await draw();

    expect(container.querySelectorAll('.tp-skeleton')).toHaveLength(6);
    expect(text('.tp-state')).toBe('Loading timing plans…');

    await act(async () => {
      resolve([row()]);
    });
    expect(container.querySelectorAll('.tp-skeleton')).toHaveLength(0);
    expect(cards()).toHaveLength(1);
  });

  it('says what went wrong and asks again', async () => {
    api.getTimingOverview.mockRejectedValueOnce(new Error('the API is down'));
    await draw();

    expect(text('.tp-state')).toContain('the API is down');
    expect(cards()).toHaveLength(0);

    api.getTimingOverview.mockImplementation(() => Promise.resolve([row()]));
    click(button('Try again'));
    await act(async () => {});
    expect(cards()).toHaveLength(1);
  });
});
