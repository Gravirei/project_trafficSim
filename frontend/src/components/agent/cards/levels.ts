import type { ApiAssistantAction } from '@/lib/api/types';

/**
 * The four levels, defined once on the server and shown on every card. The
 * badge holds a message key, never words: the card that shows it translates
 * the key for the reader.
 */
export type LevelKey =
  'level.viewOnly' | 'level.oneClick' | 'level.typeToConfirm' | 'level.notAllowed';

export const LEVELS: Record<number, { key: LevelKey; className: string }> = {
  0: { key: 'level.viewOnly', className: 'r0' },
  1: { key: 'level.oneClick', className: 'r1' },
  2: { key: 'level.typeToConfirm', className: 'r2' },
  3: { key: 'level.notAllowed', className: 'r3' },
};

export function levelOf(level: number): { key: LevelKey; className: string } {
  return LEVELS[level] ?? LEVELS[1];
}

/** The badge text for a level, in the reader's language. */
export function levelLabel(t: (key: LevelKey) => string, level: number): string {
  return t(levelOf(level).key);
}

/** Whether the undo button may still be offered. */
export function undoOpen(action: ApiAssistantAction): boolean {
  if (action.status !== 'executed' || !action.preview.undoable || !action.undo) return false;
  if (!action.decidedAt) return false;
  return Date.now() - new Date(action.decidedAt).getTime() < 24 * 3_600_000;
}
