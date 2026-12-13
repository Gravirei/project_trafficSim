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
 *
 * The timing editor lives on the junction's timing page now, so the desk only
 * has to point at it — and to send an old link there.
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
vi.mock('./timing/TimingPlanCard', () => ({
  TimingPlanCard: ({ editHref }: { editHref?: string }) =>
    editHref ? <a href={editHref}>Edit timing plan</a> : null,
}));
vi.mock('./timing/TimingHistoryCard', () => ({ TimingHistoryCard: () => null }));
vi.mock('./timing/CyclePreview', () => ({ CyclePreview: () => null }));

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

// The timing plan is read from the API; this suite is about the mode buttons
// and about where the desk sends an operator who wants to edit it.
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
    useLocale: () => 'en',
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
  router.replace.mockReset();
  timingData.plan = null;
  timingData.suggest = null;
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

describe('the timing editor, which lives on its own page now', () => {
  const draw = (openTiming = false) => {
    act(() => {
      root.render(
        <JunctionDeskView
          junctionId="j1"
          onBack={() => {}}
          backLabel="Back"
          openTiming={openTiming}
        />
      );
    });
  };

  it('sends the plan card there, asking for the editor', () => {
    draw();

    expect(container.querySelector('a')?.getAttribute('href')).toBe(
      '/app/timing/j1?from=desk&edit=1'
    );
  });

  it('sends an old link that asked for the editor here to that page', () => {
    draw(true);

    expect(router.replace).toHaveBeenCalledWith('/app/timing/j1?from=desk&edit=1');
  });

  it('stays on the desk when nothing asked for the editor', () => {
    draw();

    expect(router.replace).not.toHaveBeenCalled();
  });
});
