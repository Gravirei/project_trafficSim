import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimingHistoryCard } from './TimingHistoryCard';
import type { ApiTimingHistoryRow, ApiTimingValues } from '@/lib/api/types';

/**
 * What the audit log says changed a junction's plan, and the one change that
 * can be taken back from here.
 */

vi.mock('next-intl', async () => (await import('./testIntl')).nextIntlMock());

const values = (green: number, right = 7): ApiTimingValues => ({
  yellow: 3,
  allred: 2,
  phases: [
    { idx: 0, green, minGreen: 5, maxGreen: 60 },
    { idx: 1, green: right, minGreen: 5, maxGreen: 60 },
  ],
});

const newest: ApiTimingHistoryRow = {
  id: '3',
  at: '2026-12-12T10:00:00.000Z',
  actor: 'nusrat',
  kind: 'plan',
  reason: 'Evening peak',
  via: 'console',
  plan: { before: values(10), after: values(20) },
  mode: null,
};
const modeChange: ApiTimingHistoryRow = {
  id: '2',
  at: '2026-12-12T09:00:00.000Z',
  actor: 'admin',
  kind: 'mode',
  reason: null,
  via: 'rest',
  plan: null,
  mode: { before: 'actuated', after: 'fixed' },
};
const older: ApiTimingHistoryRow = {
  id: '1',
  at: '2026-12-11T09:00:00.000Z',
  actor: 'admin',
  kind: 'plan',
  reason: null,
  via: 'console',
  plan: { before: values(14), after: values(10) },
  mode: null,
};

const PHASE_LABELS = ['N · S THROUGH', 'E · W RIGHT'];

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const onUndo = vi.fn();

function draw(history: ApiTimingHistoryRow[], canEdit = true, withUndo = true) {
  act(() => {
    root.render(
      <TimingHistoryCard
        history={history}
        canEdit={canEdit}
        mode="fixed"
        phaseLabels={PHASE_LABELS}
        onUndo={withUndo ? onUndo : undefined}
      />
    );
  });
}

const rows = (): Element[] => [...container.querySelectorAll('.tm-hist > div')];
const undoButtons = (): Element[] => [...container.querySelectorAll('.tm-linkbtn')];

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  onUndo.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('the history of the plan', () => {
  it('lists what changed, who changed it and why', () => {
    draw([newest, modeChange, older]);

    expect(rows().length).toBe(3);
    expect(rows()[0].textContent).toContain('Green, P1 N · S THROUGH 10 → 20');
    expect(rows()[0].textContent).toContain('Evening peak');
    expect(rows()[0].textContent).toContain('nusrat');
    expect(rows()[1].textContent).toContain('Mode Adaptive → Fixed');
    expect(rows()[2].textContent).toContain('Green, P1 N · S THROUGH 14 → 10');
  });

  it('offers to undo the newest plan change, and only that one', () => {
    draw([newest, modeChange, older]);

    expect(undoButtons().length).toBe(1);
    act(() => (undoButtons()[0] as HTMLButtonElement).click());
    expect(onUndo).toHaveBeenCalledWith(newest);
  });

  it('skips a change whose earlier plan was never recorded', () => {
    const unrecorded: ApiTimingHistoryRow = {
      ...newest,
      id: '4',
      plan: { before: null, after: values(25) },
    };
    draw([unrecorded, newest, older]);

    expect(rows()[0].textContent).toContain('Timing plan changed');
    expect(undoButtons().length).toBe(1);
    act(() => (undoButtons()[0] as HTMLButtonElement).click());
    expect(onUndo).toHaveBeenCalledWith(newest);
  });

  it('shows nothing to undo to an account that may not edit', () => {
    draw([newest, modeChange, older], false);
    expect(undoButtons().length).toBe(0);
  });

  it('shows nothing to undo where there is no editor to review the old plan in', () => {
    draw([newest, modeChange, older], true, false);
    expect(undoButtons().length).toBe(0);
  });

  it('says so when nothing has changed', () => {
    draw([]);
    expect(container.textContent).toContain('Nothing has changed here yet');
  });
});
