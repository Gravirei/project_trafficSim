import { z } from 'zod';
import type { Role } from '../../../models/user.model';
import type { I18nText } from '../../i18n/text';
import type { AgentConfig } from '../../../models/ai.model';

/**
 * What an action is, and what the server shows the person who decides it.
 *
 * Four levels, defined once here and carried on every card. The model never
 * sees the preview and never writes it: a write tool validates its arguments
 * and the server builds the card from real data.
 */

export const LEVELS = [
  { level: 0, key: 'read', label: 'Read only' },
  { level: 1, key: 'one-click', label: 'One click' },
  { level: 2, key: 'type-to-confirm', label: 'Type to confirm' },
  { level: 3, key: 'never', label: 'Not allowed' },
] as const;

export type ActionLevel = 0 | 1 | 2 | 3;

export function levelLabel(level: ActionLevel): string {
  return LEVELS[level].label;
}

export interface ActionActor {
  id: number;
  role: Role;
  username: string;
  /** What a maintainer may do; an administrator has everything. */
  permissions: string[];
}

export interface ActionContext {
  actor: ActionActor;
  config: AgentConfig;
  /** Junctions this actor may act on; null means every junction. */
  junctionIds: string[] | null;
  conversationId: string | null;
  /** The action being approved, so every audit entry can name it. */
  actionId?: string;
}

/** What an approval adds to the audit entries it causes. */
export function auditMeta(ctx: ActionContext): { via: string; aiActionId?: string } {
  return { via: 'ai', ...(ctx.actionId ? { aiActionId: ctx.actionId } : {}) };
}

/** What a card shows: a keyed text from the server, or a plain string. */
export type PreviewText = string | I18nText;

export interface Check {
  level: 'ok' | 'warn' | 'bad';
  text: PreviewText;
}

export interface DiffRow {
  label: PreviewText;
  before: PreviewText;
  after: PreviewText;
}

export interface Field {
  name: string;
  label: PreviewText;
  placeholder: PreviewText;
  /** What the server suggests, already in the box for the person to change. */
  value?: string;
  type: 'text' | 'email';
}

export interface Fix {
  id: string;
  label: PreviewText;
  /** Merged into the action's parameters, then the preview is rebuilt. */
  params: Record<string, unknown>;
}

export interface ActionPreview {
  title: PreviewText;
  /** What the confirm button says: Approve, Create invite, Switch mode… */
  verb: PreviewText;
  lead?: PreviewText;
  rows: DiffRow[];
  checks: Check[];
  /** The word that must be typed before this can be approved. */
  typed?: string;
  fields?: Field[];
  fixes?: Fix[];
  junction?: string | null;
  undoable: boolean;
  doneNote?: PreviewText;
  /**
   * A hash of everything the preview was built from. Approving re-reads the
   * state and compares, so a card built on stale data is refused.
   */
  fingerprint: string;
}

export interface ActionResult {
  /** What the card shows afterwards. Never a secret. */
  result: Record<string, unknown>;
  /** What undo needs. Never a secret. */
  undo?: Record<string, unknown>;
  /**
   * Returned to the approving client only. It is never stored, never logged
   * and never shown to the model.
   */
  secret?: { kind: 'inviteUrl' | 'temporaryPassword'; value: string };
}

export type FieldMerge =
  { ok: true; params: Record<string, unknown> } | { ok: false; reason: string };

export interface ActionDefinition<S extends z.ZodTypeAny = z.ZodTypeAny> {
  kind: string;
  level: 1 | 2;
  /** What the model is told this action is for. */
  description: string;
  schema: S;
  /** The same arguments as JSON Schema, which is what the model is shown. */
  parameters: Record<string, unknown>;
  /** Words that make this action relevant to a message. */
  keywords: string[];
  /** Whether this caller may be offered the action at all. */
  allowed(actor: ActionActor): boolean;
  preview(ctx: ActionContext, params: z.infer<S>): Promise<ActionPreview>;
  execute(ctx: ActionContext, params: z.infer<S>): Promise<ActionResult>;
  /** Folds the fields the person typed into the parameters. */
  mergeFields?(params: Record<string, unknown>, fields: Record<string, string>): FieldMerge;
  /** Refuses at approve time when the world has moved on. */
  revalidate?(ctx: ActionContext, params: z.infer<S>): Promise<string | null>;
  /** Puts back what the approval changed. */
  undo?(ctx: ActionContext, undo: Record<string, unknown>): Promise<void>;
}

/** A short hash of whatever the preview was built from. */
export function fingerprint(value: unknown): string {
  const text = JSON.stringify(value) ?? '';
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 33) ^ text.charCodeAt(i);
  return (hash >>> 0).toString(36);
}
