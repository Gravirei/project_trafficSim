import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JunctionDeskView } from './JunctionDeskView';
import type { ApiTimingPlan, ApiTimingSuggestion } from '@/lib/api/types';

/**
 * The mode buttons say what this account may not do.
 *
 * A maintainer who may switch modes but not hold phases must not be able to
 * strand a junction in manual, so the button is marked unavailable and says
 * why instead of quietly sending a command the server will refuse.
 */

const feed = vi.hoisted(() => {
  const command = vi.fn();
  // One object, built once: the view keys an effect on the definition, and a
  // fresh object on every render would keep re-running it.
  return {
    command,
    value: {
      def: {
        id: 'j1',
        code: 'T01',
        name: 'Test junction',
        shape: 'cross',
        legs: [0, 90, 180, 270],
        legNames: ['N', 'E', 'S', 'W'],
        legFull: ['NORTH', 'EAST', 'SOUTH', 'WEST'],
        legLabel: ['N', 'E', 'S', 'W'],
        hw: 34,
        moveW: { T: 1, L: 1, R: 1 },
        phases: [{ name: 'N·S', short: 'NS', dur: 'thru', moves: [[0, 'T']] }],
        mapPos: { lat: 24.3, lng: 88.5 },
      },
      paths: null,
      snapshot: {
        id: 'j1',
        simT: 10,
        mode: 'actuated',
        phase: 0,
        interval: 'G',
        phaseT: 3,
        plans: [14],
        resting: false,
        pedPending: false,
        pedActive: false,
        pedSide: 0,
        preempt: null,
        vehicles: [],
        peds: [],
        served: 0,
        waitAvg: 0,
        waitMax: 0,
        queues: [0, 0, 0, 0],
      },
      logs: [],
      presence: null,
      error: null,
      connected: true,
      command,
      takeControl: vi.fn(),
      releaseControl: vi.fn(),
    },
  };
});

vi.mock('./useJunctionFeed', () => ({ useJunctionFeed: () => feed.value }));

vi.mock('./DeskCanvas', () => ({ DeskCanvas: () => null }));
vi.mock('./AiPanel', () => ({ AiPanel: () => null }));
vi.mock('./timing/TimingPlanCard', () => ({ TimingPlanCard: () => null }));
vi.mock('./timing/TimingHistoryCard', () => ({ TimingHistoryCard: () => null }));
vi.mock('./timing/CyclePreview', () => ({ CyclePreview: () => null }));

// The timing plan is read from the API; this suite is about the mode buttons
// and about the link that asks for the timing editor.
const timingData = vi.hoisted(() => ({
  plan: null as null | ApiTimingPlan,
  suggest: null as null | ApiTimingSuggestion,
}));
vi.mock('./timing/useTimingData', () => ({
  useTimingData: () => ({
    plan: timingData.plan,
    suggest: timingData.suggest,
    history: [],
    loading: timingData.plan === null,
    error: null,
    historyHidden: true,
    refresh: vi.fn(),
  }),
}));

const editor = vi.hoisted(() => ({ onClose: null as null | (() => void) }));
vi.mock('./timing/TimingEditor', () => ({
  TimingEditor: ({ onClose }: { onClose: () => void }) => {
    editor.onClose = onClose;
    return <div data-testid="timing-editor" />;
  },
}));

const account = vi.hoisted(() => ({
  current: null as null | {
    user: { id: number; role: string };
    controllableJunctionIds: string[] | null;
    permissions: string[];
  },
}));

vi.mock('@/components/auth/SessionProvider', () => ({
  useSession: () => ({ session: account.current, status: 'ready' }),
}));

vi.mock('next-intl', async () => {
  const { default: messages } = await import('@/messages/en.json');
  const table: Record<string, unknown> = messages;
  return {
    useTranslations:
      (namespace?: string) =>
      (key: string): string => {
        const value = (namespace ? `${namespace}.${key}` : key)
          .split('.')
          .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], table);
        return typeof value === 'string' ? value : key;
      },
    useFormatter: () => ({ number: (value: number) => String(value) }),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const modeButton = (label: string): HTMLButtonElement =>
  [...container.querySelectorAll<HTMLButtonElement>('button.toggle')].find(
    (button) => button.textContent === label
  )!;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  feed.command.mockReset();
  timingData.plan = null;
  timingData.suggest = null;
  editor.onClose = null;
  act(() => {
    root.render(<JunctionDeskView junctionId="j1" onBack={() => {}} backLabel="Back" />);
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('the manual mode button', () => {
  it('is unavailable to a maintainer without the permission, and says why', () => {
    account.current = {
      user: { id: 2, role: 'MAINTAINER' },
      controllableJunctionIds: ['j1'],
      permissions: ['control', 'mode', 'preempt'],
    };
    act(() => root.render(<JunctionDeskView junctionId="j1" onBack={() => {}} backLabel="Back" />));

    const manual = modeButton('Manual');
    expect(manual.getAttribute('aria-disabled')).toBe('true');
    expect(manual.getAttribute('title')).toContain('manual');

    act(() => manual.click());
    expect(feed.command).not.toHaveBeenCalled();
    expect(container.querySelector('[role="status"]')?.textContent).toContain('manual');
  });

  it('still switches the other modes for that account', () => {
    account.current = {
      user: { id: 2, role: 'MAINTAINER' },
      controllableJunctionIds: ['j1'],
      permissions: ['control', 'mode', 'preempt'],
    };
    act(() => root.render(<JunctionDeskView junctionId="j1" onBack={() => {}} backLabel="Back" />));

    const fixed = modeButton('Fixed');
    expect(fixed.getAttribute('aria-disabled')).toBeNull();
    act(() => fixed.click());
    expect(feed.command).toHaveBeenCalledWith({ kind: 'setMode', mode: 'fixed' });
  });

  it('is available to a maintainer who holds the permission', () => {
    account.current = {
      user: { id: 3, role: 'MAINTAINER' },
      controllableJunctionIds: ['j1'],
      permissions: ['control', 'mode', 'manual', 'preempt'],
    };
    act(() => root.render(<JunctionDeskView junctionId="j1" onBack={() => {}} backLabel="Back" />));

    const manual = modeButton('Manual');
    expect(manual.getAttribute('aria-disabled')).toBeNull();
    act(() => manual.click());
    expect(feed.command).toHaveBeenCalledWith({ kind: 'setMode', mode: 'manual' });
  });

  it('is available to an administrator, who holds no permissions at all', () => {
    account.current = {
      user: { id: 1, role: 'ADMIN' },
      controllableJunctionIds: null,
      permissions: [],
    };
    act(() => root.render(<JunctionDeskView junctionId="j1" onBack={() => {}} backLabel="Back" />));

    expect(modeButton('Manual').getAttribute('aria-disabled')).toBeNull();
  });
});

const plan = (canEdit: boolean): ApiTimingPlan => ({
  yellow: 3,
  allred: 2,
  phases: [
    {
      idx: 0,
      name: 'N · S',
      kind: 'thru',
      legs: [0],
      green: 14,
      minGreen: 5,
      maxGreen: 60,
      aiMinGreen: null,
      aiMaxGreen: null,
      aiSetAt: null,
      effective: { min: 5, max: 60 },
    },
  ],
  limits: {
    thru: { min: 7, max: 120 },
    left: { min: 5, max: 60 },
    yellow: { min: 3, max: 6 },
    allred: { min: 1, max: 4 },
    range: { min: 5, max: 60 },
  },
  aiBounds: { min: 5, max: 60 },
  updatedAt: null,
  updatedBy: null,
  canEdit,
  notice: null,
  widenRequest: null,
});

const suggest: ApiTimingSuggestion = {
  greens: [20],
  cycle: 60,
  source: 'controller',
  days: 7,
  phases: [
    {
      idx: 0,
      name: 'N · S',
      kind: 'thru',
      flow: 600,
      lanes: 2,
      moves: [{ leg: 0, flow: 600, lanes: 2 }],
    },
  ],
  legs: [600],
};

describe('a link that asks for the timing editor', () => {
  const draw = (props: { openTiming: boolean; onTimingClosed: () => void }) => {
    act(() => {
      root.render(
        <JunctionDeskView
          junctionId="j1"
          onBack={() => {}}
          backLabel="Back"
          openTiming={props.openTiming}
          onTimingClosed={props.onTimingClosed}
        />
      );
    });
  };

  it('opens it once the plan is there and this account may change it', () => {
    timingData.plan = plan(true);
    timingData.suggest = suggest;
    draw({ openTiming: true, onTimingClosed: () => {} });

    expect(container.querySelector('[data-testid="timing-editor"]')).not.toBeNull();
  });

  it('leaves it closed for an account that may not change the plan', () => {
    timingData.plan = plan(false);
    timingData.suggest = suggest;
    draw({ openTiming: true, onTimingClosed: () => {} });

    expect(container.querySelector('[data-testid="timing-editor"]')).toBeNull();
  });

  it('stays closed when nothing asked for it', () => {
    timingData.plan = plan(true);
    timingData.suggest = suggest;
    draw({ openTiming: false, onTimingClosed: () => {} });

    expect(container.querySelector('[data-testid="timing-editor"]')).toBeNull();
  });

  it('tells the page when the editor closes, so the link stops asking', () => {
    const onTimingClosed = vi.fn();
    timingData.plan = plan(true);
    timingData.suggest = suggest;
    draw({ openTiming: true, onTimingClosed });

    act(() => editor.onClose?.());
    expect(onTimingClosed).toHaveBeenCalled();
    expect(container.querySelector('[data-testid="timing-editor"]')).toBeNull();
  });
});
