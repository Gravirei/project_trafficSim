import { z } from 'zod';
import { AiActionModel, type AiActionRow } from '../../../models/aiAction.model';
import { AuditModel } from '../../../models/audit.model';
import { UserModel } from '../../../models/user.model';
import type { Role } from '../../../models/user.model';
import type { AgentConfig } from '../../../models/ai.model';
import { actionByKind } from './registry';
import type {
  ActionActor,
  ActionContext,
  ActionDefinition,
  ActionPreview,
  PreviewText,
} from './types';

/**
 * The life of an action: proposed, read, fixed, approved, cancelled, undone.
 *
 * Nothing here trusts the card. An approval re-reads the world, re-runs the
 * preview, compares it with the one the person saw, and only then executes
 * through the same service functions the HTTP routes use.
 */

const MAX_PENDING = 3;
const UNDO_WINDOW_MS = 24 * 3_600_000;

export class ActionError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'ActionError';
  }
}

export async function actorFor(userId: number, role: Role): Promise<ActionActor> {
  const user = await UserModel.findById(userId);
  const permissions = role === 'ADMIN' ? [] : await UserModel.permissions(userId);
  return { id: userId, role, username: user?.username ?? 'unknown', permissions };
}

export async function contextFor(opts: {
  userId: number;
  role: Role;
  junctionIds: string[] | null;
  config: AgentConfig;
  conversationId: string | null;
  actionId?: string;
}): Promise<ActionContext> {
  return {
    actor: await actorFor(opts.userId, opts.role),
    config: opts.config,
    junctionIds: opts.junctionIds,
    conversationId: opts.conversationId,
    actionId: opts.actionId,
  };
}

function parse<S extends z.ZodTypeAny>(def: ActionDefinition<S>, raw: unknown): z.infer<S> {
  const parsed = def.schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue.path.join('.');
    throw new ActionError(400, `Invalid arguments${path ? ` for ${path}` : ''}: ${issue.message}`);
  }
  return parsed.data;
}

/** The English sentence a keyed text carries, or the plain string it is. */
export function english(value: PreviewText | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : (value.text ?? value.key);
}

function hasBadCheck(preview: ActionPreview): string | null {
  return english(preview.checks.find((check) => check.level === 'bad')?.text);
}

/** A one-line summary the model is shown instead of the card, in English. */
export function summarise(preview: ActionPreview): string {
  return english(preview.title) ?? '';
}

export async function createAction(
  ctx: ActionContext,
  kind: string,
  rawParams: unknown
): Promise<{ actionId: string; preview: ActionPreview; summary: string }> {
  const def = actionByKind(kind);
  if (!def) throw new ActionError(400, `There is no action called "${kind}".`);
  if (!def.allowed(ctx.actor)) {
    throw new ActionError(403, 'That change is not one this account may make.');
  }
  const params = parse(def, rawParams);

  if (ctx.conversationId) {
    const pending = await AiActionModel.countPending(ctx.conversationId);
    if (pending >= MAX_PENDING) {
      throw new ActionError(
        409,
        `This conversation already has ${MAX_PENDING} cards waiting. Decide those first.`
      );
    }
  }

  const preview = await def.preview(ctx, params);
  const actionId = await AiActionModel.create({
    conversationId: ctx.conversationId,
    userId: ctx.actor.id,
    kind,
    level: def.level,
    params: params as Record<string, unknown>,
    preview: preview as unknown as Record<string, unknown>,
  });

  return { actionId, preview, summary: summarise(preview) };
}

/** An action this caller may see: its owner, or any administrator. */
export async function readAction(actor: ActionActor, id: string): Promise<AiActionRow> {
  const row = await AiActionModel.get(id);
  if (!row || (row.userId !== actor.id && actor.role !== 'ADMIN')) {
    // Ownership and existence answer identically, so ids cannot be probed.
    throw new ActionError(404, 'Action not found');
  }
  return row;
}

function assertOpen(row: AiActionRow): void {
  if (row.status === 'executed') {
    throw new ActionError(409, 'That action has already been approved.');
  }
  if (row.status !== 'pending') {
    throw new ActionError(409, `That action is ${row.status}.`);
  }
  if (new Date(row.expiresAt).getTime() <= Date.now()) {
    throw new ActionError(409, 'That card has expired. Ask again.');
  }
}

async function contextOfRow(
  actor: ActionActor,
  row: AiActionRow,
  config: AgentConfig,
  junctionIds: string[] | null
): Promise<ActionContext> {
  return {
    actor,
    config,
    junctionIds,
    conversationId: row.conversationId,
    actionId: row.id,
  };
}

export async function fixAction(
  actor: ActionActor,
  id: string,
  fixId: string,
  config: AgentConfig,
  junctionIds: string[] | null
): Promise<AiActionRow> {
  const row = await readAction(actor, id);
  assertOpen(row);
  const def = actionByKind(row.kind);
  if (!def) throw new ActionError(400, 'That action no longer exists.');

  const fixes = (row.preview.fixes as Array<{ id: string; params: Record<string, unknown> }>) ?? [];
  const fix = fixes.find((entry) => entry.id === fixId);
  if (!fix) throw new ActionError(404, 'That fix is no longer offered.');

  const merged = { ...row.params, ...fix.params };
  const params = parse(def, merged);
  const preview = await def.preview(await contextOfRow(actor, row, config, junctionIds), params);
  await AiActionModel.updatePreview(id, params, preview);
  return (await AiActionModel.get(id)) as AiActionRow;
}

export interface Approval {
  action: AiActionRow;
  result: Record<string, unknown> | null;
  /** Only ever in this response; never stored, never logged, never shown to the model. */
  secret?: { kind: 'inviteUrl' | 'temporaryPassword'; value: string };
  alreadyDecided: boolean;
}

export async function approveAction(
  actor: ActionActor,
  id: string,
  input: { typed?: string; fields?: Record<string, string> },
  config: AgentConfig,
  junctionIds: string[] | null
): Promise<Approval> {
  const row = await readAction(actor, id);

  // Approving twice changes nothing the second time.
  if (row.status === 'executed') {
    return { action: row, result: row.result, alreadyDecided: true };
  }
  assertOpen(row);

  const def = actionByKind(row.kind);
  if (!def) throw new ActionError(400, 'That action no longer exists.');
  if (!def.allowed(actor)) {
    throw new ActionError(403, 'That change is not one this account may make.');
  }

  let raw: Record<string, unknown> = row.params;
  if (input.fields && Object.keys(input.fields).length > 0) {
    if (!def.mergeFields) throw new ActionError(400, 'This action takes no fields.');
    const merged = def.mergeFields(raw, input.fields);
    if (!merged.ok) throw new ActionError(400, merged.reason);
    raw = merged.params;
  }
  const params = parse(def, raw);
  const ctx = await contextOfRow(actor, row, config, junctionIds);

  // The world may have moved since the card was built.
  const fresh = await def.preview(ctx, params);
  if (fresh.fields && fresh.fields.length > 0) {
    const names = fresh.fields.map((field) => english(field.label)).join(', ');
    throw new ActionError(400, `This card still needs: ${names}.`);
  }
  const bad = hasBadCheck(fresh);
  if (bad) {
    throw new ActionError(409, `This can no longer be done: ${bad}`);
  }
  const shown = row.preview as unknown as ActionPreview;
  if (shown.fingerprint && fresh.fingerprint !== shown.fingerprint) {
    throw new ActionError(
      409,
      'Something changed since this card was built. Ask again so the card shows what is true now.'
    );
  }
  if (shown.typed && input.typed !== shown.typed) {
    throw new ActionError(400, `Type ${shown.typed} to confirm.`);
  }
  if (def.revalidate) {
    const reason = await def.revalidate(ctx, params);
    if (reason) throw new ActionError(409, reason);
  }

  let outcome;
  try {
    outcome = await def.execute(ctx, params);
  } catch (err) {
    await AiActionModel.decide(id, 'failed', { decidedBy: actor.id });
    throw new ActionError(
      409,
      err instanceof Error ? err.message : 'The change could not be applied.'
    );
  }

  const decided = await AiActionModel.decide(id, 'executed', {
    decidedBy: actor.id,
    result: outcome.result,
    undo: outcome.undo,
  });
  if (!decided) {
    // Someone else closed it between the read and the write.
    const now = await AiActionModel.get(id);
    return { action: now as AiActionRow, result: now?.result ?? null, alreadyDecided: true };
  }

  await AuditModel.append({
    actorId: actor.id,
    actorRole: actor.role,
    junctionId: null,
    action: `ai.action.${row.kind}`,
    after: {
      aiActionId: row.id,
      kind: row.kind,
      level: row.level,
      via: 'ai',
      result: outcome.result,
    },
  });

  const action = (await AiActionModel.get(id)) as AiActionRow;
  return { action, result: outcome.result, secret: outcome.secret, alreadyDecided: false };
}

export async function cancelAction(actor: ActionActor, id: string): Promise<AiActionRow> {
  const row = await readAction(actor, id);
  if (row.status === 'pending')
    await AiActionModel.decide(id, 'cancelled', { decidedBy: actor.id });
  return (await AiActionModel.get(id)) as AiActionRow;
}

export async function undoAction(
  actor: ActionActor,
  id: string,
  config: AgentConfig,
  junctionIds: string[] | null
): Promise<AiActionRow> {
  const row = await readAction(actor, id);
  if (row.status !== 'executed')
    throw new ActionError(409, 'Only an approved action can be undone.');

  const def = actionByKind(row.kind);
  if (!def?.undo || !row.undo) throw new ActionError(409, 'That change cannot be undone.');
  if (row.decidedAt && Date.now() - new Date(row.decidedAt).getTime() > UNDO_WINDOW_MS) {
    throw new ActionError(409, 'The undo window has closed.');
  }

  const ctx = await contextOfRow(actor, row, config, junctionIds);
  try {
    await def.undo(ctx, row.undo);
  } catch (err) {
    throw new ActionError(
      409,
      err instanceof Error ? err.message : 'The change could not be put back.'
    );
  }

  await AiActionModel.markUndone(id);
  await AuditModel.append({
    actorId: actor.id,
    actorRole: actor.role,
    junctionId: null,
    action: `ai.action.${row.kind}.undone`,
    after: { aiActionId: row.id, kind: row.kind, via: 'ai' },
  });

  return (await AiActionModel.get(id)) as AiActionRow;
}
