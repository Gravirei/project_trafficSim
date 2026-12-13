import { act } from 'react';
import type { ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimingJunctionView } from './TimingJunctionView';
import type {
  ApiJunction,
  ApiTimingOverviewRow,
  ApiTimingPlan,
  ApiTimingSuggestion,
} from '@/lib/api/types';
import type { JunctionDef } from '@/lib/sim/types';

/**
 * One junction's timing page: the editor opening when a link asks for it, the
 * URL forgetting that it asked, and the ways back.
 */

const api = vi.hoisted(() => ({
  getTimingOverview: vi.fn(),
  getJunctions: vi.fn(),
  undoTiming: vi.fn(),
  closeIncident: vi.fn(),
  approveSuggestion: vi.fn(),
  rejectSuggestion: vi.fn(),
  updateTiming: vi.fn(),
  testTiming: vi.fn(),
}));
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn() }));
const account = vi.hoisted(() => ({
  role: 'ADMIN' as 'ADMIN' | 'MAINTAINER',
  permissions: ['timing'] as string[],
}));
const state = vi.hoisted(() => ({
  plan: null as ApiTimingPlan | null,
  suggest: null as ApiTimingSuggestion | null,
  feedCalls: 0,
  def: null as JunctionDef | null,
}));

vi.mock('@/components/auth/SessionProvider', () => ({
  useSession: () => ({
    status: 'ready',
    session: {
      user: { id: 1, role: account.role },
      permissions: account.permissions,
      controllableJunctionIds: null,
    },
    api,
  }),
}));

vi.mock('next-intl', async () => {
  const { nextIntlMock } = await import('@/components/desk/timing/testIntl');
  return { ...nextIntlMock(), useLocale: () => 'en', useNow: () => new Date() };
});

vi.mock('next/navigation', () => ({
  usePathname: () => window.location.pathname,
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

// The icons resolve to the workspace's other copy of React, which this renderer cannot share.
vi.mock('lucide-react', () => ({ MonitorDot: () => null }));

vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return {
    default: ({ href, children, ...rest }: { href: string; children: ReactNode }) =>
      createElement('a', { href, ...rest }, children),
  };
});

vi.mock('@/components/desk/useJunctionFeed', () => ({
  useJunctionFeed: (id: string) => {
    state.feedCalls += 1;
    return {
      def: state.def,
      paths: null,
      snapshot: { id, mode: 'fixed' },
      logs: [],
      presence: null,
      error: null,
      connected: true,
      command: vi.fn(),
      takeControl: vi.fn(),
      releaseControl: vi.fn(),
    };
  },
}));

vi.mock('@/components/desk/timing/useTimingData', () => ({
  useTimingData: () => ({
    plan: state.plan,
    suggest: state.suggest,
    history: [],
    loading: false,
    error: null,
    historyHidden: false,
    refresh: vi.fn(),
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const def: JunctionDef = {
  id: 'osm2157270760',
  code: 'T14',
  name: 'Jalaluddin Ahmad Road',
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

const row = (over: Partial<ApiTimingOverviewRow> = {}): ApiTimingOverviewRow => ({
  id: 'osm2157270760',
  code: 'T14',
  name: 'Jalaluddin Ahmad Road',
  zone: 'North',
  mode: 'fixed',
  lanes: 2,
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
      name: 'E · W RIGHT',
      kind: 'left',
      legs: [1, 3],
      moves: [
        [1, 'R'],
        [3, 'R'],
      ],
      green: 7,
      load: 0.3,
    },
  ],
  yellow: 3,
  allred: 2,
  cycle: 29,
  busiest: { idx: 0, load: 0.5 },
  estWait: 20,
  updatedAt: '2026-12-12T10:00:00.000Z',
  flags: { nearCapacity: false, aiRequest: false, changedAt: null, changedBy: null },
  canEdit: true,
  ...over,
});

const junction = (over: Partial<ApiJunction> = {}): ApiJunction =>
  ({
    id: 'osm2157270760',
    code: 'T14',
    name: 'Jalaluddin Ahmad Road',
    zone: 'North',
    ...over,
  }) as ApiJunction;

let container: HTMLDivElement;
let root: Root;

async function draw(param = 'T14'): Promise<void> {
  await act(async () => {
    root.render(<TimingJunctionView param={param} />);
  });
}

/** The page again, as a reload or a step back would build it. */
async function redraw(param = 'T14'): Promise<void> {
  act(() => root.unmount());
  container.remove();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await draw(param);
}

const drawer = (): Element | null => container.querySelector('.tm-drawer');
const text = (selector: string): string | null =>
  container.querySelector(selector)?.textContent ?? null;

function click(node: Element): void {
  act(() => (node as HTMLElement).click());
}

function type(field: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  window.history.replaceState(null, '', '/app/timing/T14');
  account.role = 'ADMIN';
  account.permissions = ['timing'];
  state.plan = plan();
  state.suggest = suggest;
  state.def = def;
  state.feedCalls = 0;
  for (const mock of [...Object.values(api), ...Object.values(router)]) mock.mockReset();
  router.replace.mockImplementation((url: string) => window.history.replaceState(null, '', url));
  api.getTimingOverview.mockResolvedValue([
    row({ id: 'osm13', code: 'T13', name: 'Fultola Ghat Road' }),
    row(),
    row({ id: 'osm15', code: 'T15', name: 'Greater Road' }),
  ]);
  api.getJunctions.mockResolvedValue([
    junction({ id: 'osm13', code: 'T13', name: 'Fultola Ghat Road' }),
    junction(),
    junction({ id: 'osm15', code: 'T15', name: 'Greater Road' }),
    junction({ id: 'osm01', code: 'T01', name: 'Dhaka Road', zone: 'West' }),
  ]);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/* ------------------------------------------------------------- the editor */

describe('the editor panel', () => {
  it('opens once when the link asks for it, and the URL forgets that it asked', async () => {
    window.history.replaceState(null, '', '/app/timing/T14?edit=1');
    await draw();

    expect(drawer()).not.toBeNull();
    expect(window.location.search).toBe('');
    expect(router.replace).toHaveBeenCalledTimes(1);
  });

  it('stays closed on a reload, because the URL no longer asks', async () => {
    window.history.replaceState(null, '', '/app/timing/T14?edit=1');
    await draw();
    expect(drawer()).not.toBeNull();

    await redraw();
    expect(drawer()).toBeNull();
  });

  it('leaves the reader on the page when it is closed', async () => {
    window.history.replaceState(null, '', '/app/timing/T14?edit=1');
    await draw();

    click(container.querySelector('.tm-xbtn')!);
    expect(drawer()).toBeNull();
    expect(text('.pagehead h1')).toBe('T14 · Jalaluddin Ahmad Road');
    expect(router.push).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/app/timing/T14');
  });

  it('asks before throwing an unsaved draft away', async () => {
    window.history.replaceState(null, '', '/app/timing/T14?edit=1');
    await draw();

    const green = container.querySelector<HTMLInputElement>(
      'input[type="number"][aria-label="Green, P1 N · S · through in seconds"]'
    );
    if (!green) throw new Error('no green field');
    type(green, '30');
    click(container.querySelector('.tm-xbtn')!);

    expect(drawer()).not.toBeNull();
    expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(text('.tp-confirm')).toContain('not been applied');

    // Keeping the draft puts the question away and leaves the panel open.
    click([...container.querySelectorAll('.tp-confirm button')][0]);
    expect(drawer()).not.toBeNull();
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();

    // Asking again and discarding closes it.
    click(container.querySelector('.tm-xbtn')!);
    click([...container.querySelectorAll('.tp-confirm button')][1]);
    expect(drawer()).toBeNull();
  });

  it('stays closed when no link asked for it', async () => {
    await draw();

    expect(drawer()).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('opens for the link the junction desk builds', async () => {
    window.history.replaceState(null, '', '/app/timing/T14?from=desk&edit=1');
    await draw();

    expect(drawer()).not.toBeNull();
    expect(window.location.search).toBe('?from=desk');
  });

  it('does not open for an account that may not change the plan', async () => {
    state.plan = plan({ canEdit: false });
    window.history.replaceState(null, '', '/app/timing/T14?edit=1');
    await draw();

    expect(drawer()).toBeNull();
    expect(text('.tm-readonly')).toContain('Read only');
  });
});

/* ------------------------------------------------------------- the header */

describe('the way back', () => {
  it('sits in the console page wrapper, under its own heading', async () => {
    await draw();

    expect(container.firstElementChild?.className).toContain('content');
    expect(text('.pagehead .crumb')).toBe('Timing plans');
    expect(text('.pagehead h1')).toBe('T14 · Jalaluddin Ahmad Road');
  });

  it('returns to the list, keeping the filters it was opened with', async () => {
    window.history.replaceState(null, '', '/app/timing/T14?zone=North&need=1');
    await draw();

    expect(container.querySelector('.tp-back')?.getAttribute('href')).toBe(
      '/app/timing?zone=North&need=1'
    );
    expect(text('.tp-back')).toBe('← All timing plans');
  });

  it('is the same however the page was opened', async () => {
    window.history.replaceState(null, '', '/app/timing/T14?from=desk&zone=North&need=1');
    await draw();

    const back = [...container.querySelectorAll('.tp-head a')].filter(
      (link) => link.getAttribute('href') === '/app/timing?zone=North&need=1'
    );
    expect(back).toHaveLength(1);
    expect(back[0].textContent).toBe('← All timing plans');
    expect(container.querySelector('.tp-back')).toBe(back[0]);
    // The desk is the button on the right, and the only way there from here.
    const desk = [...container.querySelectorAll('.tp-head a')].filter((link) =>
      link.getAttribute('href')?.startsWith('/app/map?junction=')
    );
    expect(desk).toHaveLength(1);
    expect(desk[0].getAttribute('href')).toBe('/app/map?junction=osm2157270760');
    expect(desk[0].textContent).toBe('Go to junction desk');
    expect([...container.querySelectorAll('.tp-head > *')].at(-1)).toBe(desk[0]);
  });

  it.each([
    ['an administrator', 'ADMIN', ['timing']],
    ['a maintainer with timing', 'MAINTAINER', ['timing']],
    ['a technician', 'MAINTAINER', []],
  ])('offers the desk to %s', async (_who, role, permissions) => {
    account.role = role as 'ADMIN' | 'MAINTAINER';
    account.permissions = permissions as string[];
    await draw();

    const desk = [...container.querySelectorAll('.tp-head a')].find(
      (link) => link.getAttribute('href') === '/app/map?junction=osm2157270760'
    );
    expect(desk?.textContent).toBe('Go to junction desk');
  });

  it('asks before leaving for the desk with an unsaved draft', async () => {
    window.history.replaceState(null, '', '/app/timing/T14?from=desk&edit=1');
    await draw();

    const green = container.querySelector<HTMLInputElement>(
      'input[type="number"][aria-label="Green, P1 N · S · through in seconds"]'
    );
    if (!green) throw new Error('no green field');
    type(green, '30');

    const desk = [...container.querySelectorAll('.tp-head a')].find(
      (link) => link.getAttribute('href') === '/app/map?junction=osm2157270760'
    )!;
    click(desk);
    expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(router.push).not.toHaveBeenCalled();

    // Keeping the draft stays on the page with the panel open.
    click([...container.querySelectorAll('.tp-confirm button')][0]);
    expect(drawer()).not.toBeNull();
    expect(router.push).not.toHaveBeenCalled();

    // Discarding leaves for the desk.
    click(desk);
    click([...container.querySelectorAll('.tp-confirm button')][1]);
    expect(router.push).toHaveBeenCalledWith('/app/map?junction=osm2157270760');
  });

  it('steps through the junctions the reader can see, in code order', async () => {
    await draw();
    const steps = [...container.querySelectorAll('.tp-head a.btn.sm')];
    expect(steps.map((link) => link.getAttribute('href'))).toEqual([
      '/app/timing/T13',
      '/app/timing/T15',
    ]);
    expect(steps[0].getAttribute('title')).toBe('T13 · Fultola Ghat Road');
    expect(text('.pagehead h1')).toBe('T14 · Jalaluddin Ahmad Road');
    expect(text('.tp-head .tp-hint')).toBe('North zone · 2 phases');
  });
});

/* -------------------------------------------------------------- the rights */

describe('a junction the reader may not see', () => {
  it('says which zone it is in, and loads nothing', async () => {
    await draw('T01');

    expect(text('.tp-blocked')).toBe(
      "T01 · Dhaka Road is in the West zone, which isn't one of yours. Ask an admin if you need it."
    );
    expect(state.feedCalls).toBe(0);
    expect(container.querySelector('.tp-desk')).toBeNull();
    expect(container.querySelector('.tp-back')?.getAttribute('href')).toBe('/app/timing');
  });

  it('says so when there is no such junction', async () => {
    await draw('T99');

    expect(text('.tp-blocked')).toBe('There is no junction “T99”.');
    expect(state.feedCalls).toBe(0);
  });
});
