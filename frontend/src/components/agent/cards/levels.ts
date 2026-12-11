import type { ApiAssistantAction } from '@/lib/api/types';

/** The four levels, defined once on the server and shown on every card. */
export const LEVELS: Record<number, { label: string; className: string }> = {
  0: { label: 'Read only', className: 'r0' },
  1: { label: 'One click', className: 'r1' },
  2: { label: 'Type to confirm', className: 'r2' },
  3: { label: 'Not allowed', className: 'r3' },
};

export function levelOf(level: number): { label: string; className: string } {
  return LEVELS[level] ?? LEVELS[1];
}

/** Whether the undo button may still be offered. */
export function undoOpen(action: ApiAssistantAction): boolean {
  if (action.status !== 'executed' || !action.preview.undoable || !action.undo) return false;
  if (!action.decidedAt) return false;
  return Date.now() - new Date(action.decidedAt).getTime() < 24 * 3_600_000;
}
