import pool from '../../config/db';
import { simServer } from '../../engine/simServer';
import { TIMING_LIMITS } from '../../engine/sim/constants';
import { InboxModel } from '../../models/inbox.model';
import { AiModel } from '../../models/ai.model';
import { DEFAULT_LIMITS, boundsFromLimits } from '../ai/agentConfig';
import { effectiveRange } from '../ai/safety';
import { PhaseTimingModel } from '../../models/phaseTiming.model';
import { UserModel, type Role } from '../../models/user.model';
import type { JunctionDef } from '../../models/junction.model';
import { canControlJunction } from '../access';
import { junctionCodes, notifyUser } from '../inbox/notify';
import { actorName } from './notify';
import { executeCommand } from '../commands/service';
import { text } from '../i18n/text';
import { KEYS } from '../i18n/keys/inbox';

/**
 * The one way a timing plan is read, changed and put back.
 *
 * The console's editor, the assistant's cards and the administrator's Undo all
 * come through here, so none of them is a second, looser path: every change is
 * a `setTiming` command with the same limits and the same audit entry, and a
 * maintainer's change raises the same notice for the administrators.
 */

export interface PlanView {
  yellow: number;
  allred: number;
  phases: Array<{ idx: number; green: number; minGreen: number; maxGreen: number }>;
}

export interface TimingActor {
  id: number;
  role: Role;
}

export interface TimingPatch {
  yellow?: number;
  allred?: number;
  phases?: Array<{ idx: number; green?: number; minGreen?: number; maxGreen?: number }>;
  /** Kept with the audit entry, and sent to the administrators. */
  reason?: string;
  /** Also switch the junction to fixed mode, which needs the mode permission. */
  alsoSetFixed?: boolean;
}

export interface TimingNotice {
  id: string;
  actor: string | null;
  at: string;
  reason: string | null;
  via: string | null;
  previous: PlanView;
}

export interface WidenRequest {
  id: string;
  idx: number;
  to: number;
  why: string[];
  whyI18n: Array<{ key: string; params?: Record<string, string | number>; text?: string | null }>;
  test: unknown;
  testReason: string | null;
  createdAt: string;
  expiresAt: string | null;
}

export interface TimingView {
  yellow: number;
  allred: number;
  /** The leg codes, so the console can name a phase by what it serves. */
  legNames: string[];
  phases: Array<{
    idx: number;
    name: string;
    kind: 'thru' | 'left';
    legs: number[];
    /** Which approach each movement uses. */
    moves: Array<[number, string]>;
    green: number;
    minGreen: number;
    maxGreen: number;
    aiMinGreen: number | null;
    aiMaxGreen: number | null;
    aiSetAt: string | null;
    /** The box the AI may tune inside: the limits, narrowed to the AI bounds. */
    effective: { min: number; max: number } | null;
  }>;
  limits: typeof TIMING_LIMITS;
  /** The AI's own bounds, from AI control. */
  aiBounds: { min: number; max: number };
  updatedAt: Date | null;
  updatedBy: string | null;
  canEdit: boolean;
  notice: TimingNotice | null;
  widenRequest: WidenRequest | null;
}

export type TimingOutcome =
  { ok: true; status: unknown } | { ok: false; reason: string; status: number };

/** Whether this account may change the timing plan at this junction. */
export async function mayEditTiming(user: TimingActor, junctionId: string): Promise<boolean> {
  if (user.role === 'ADMIN') return true;
  const held = await UserModel.permissions(user.id);
  return held.includes('timing') && (await canControlJunction(user.id, user.role, junctionId));
}

/** The open notice that a maintainer changed this plan, for an administrator. */
export async function openTimingNotice(junctionId: string): Promise<TimingNotice | null> {
  const rows = await pool.query<{
    id: string;
    opened_at: Date;
    steps: {
      actor?: string;
      reason?: string | null;
      via?: string | null;
      previous?: PlanView;
    };
  }>(
    `SELECT id, steps, opened_at FROM incident
      WHERE kind = 'timing_changed' AND status = 'open' AND junction_ids @> ARRAY[$1]::text[]
      ORDER BY opened_at DESC LIMIT 1`,
    [junctionId]
  );
  const row = rows.rows[0];
  if (!row?.steps?.previous) return null;
  return {
    id: row.id,
    actor: row.steps.actor ?? null,
    at: row.opened_at.toISOString(),
    reason: row.steps.reason ?? null,
    via: row.steps.via ?? null,
    previous: row.steps.previous,
  };
}

/** The AI's open request to widen a limit at this junction. */
export async function openWidenRequest(junctionId: string): Promise<WidenRequest | null> {
  const pending = await InboxModel.listSuggestions([junctionId], 20, ['pending']);
  const row = pending.find((suggestion) => suggestion.key.startsWith(`widen:${junctionId}:`));
  const phases = Array.isArray(row?.action.phases)
    ? (row.action.phases as Array<{ idx?: unknown; maxGreen?: unknown }>)
    : [];
  const phase = phases[0];
  if (!row || typeof phase?.idx !== 'number' || typeof phase.maxGreen !== 'number') return null;
  return {
    id: row.id,
    idx: phase.idx,
    to: phase.maxGreen,
    why: row.why,
    whyI18n: row.why_i18n,
    test: row.test,
    testReason: row.test_reason,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

/** The plan as the console shows it: every phase, with what it serves. */
export async function timingView(
  id: string,
  junction: JunctionDef | null,
  user: TimingActor
): Promise<TimingView> {
  const rows = await PhaseTimingModel.list(id);
  const plan = simServer.plan(id);
  // What the console shows is the plan it is about to run: the one in force,
  // or the one saved for the next cycle while the current one finishes.
  const current = simServer.stagedPlan(id) ?? plan;
  const updatedAt = rows.reduce<Date | null>(
    (newest, row) => (!newest || row.updated_at > newest ? row.updated_at : newest),
    null
  );
  const last = await pool.query<{ username: string | null; at: Date }>(
    `SELECT u.username, a.created_at AS at
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.junction_id = $1 AND a.action = 'command.setTiming'
      ORDER BY a.created_at DESC LIMIT 1`,
    [id]
  );
  const canEdit = await mayEditTiming(user, id);
  const config = await AiModel.getPublicConfig();
  const bounds = boundsFromLimits(config?.limits ?? DEFAULT_LIMITS);

  return {
    yellow: current?.yellow ?? 3,
    allred: current?.allred ?? 2,
    legNames: junction?.leg_names ?? [],
    phases: (junction?.phases ?? []).map((phase, idx) => ({
      idx,
      name: phase.name,
      kind: phase.dur,
      legs: [...new Set(phase.moves.map(([leg]) => leg))],
      moves: phase.moves,
      green: current?.greens[idx] ?? rows[idx]?.green ?? 0,
      minGreen: current?.minGreens[idx] ?? rows[idx]?.min_green ?? 5,
      maxGreen: current?.maxGreens[idx] ?? rows[idx]?.max_green ?? 60,
      // The saved range is the one a change has just pulled inside a limit.
      aiMinGreen: rows[idx]?.ai_min_green ?? plan?.aiMin[idx] ?? null,
      aiMaxGreen: rows[idx]?.ai_max_green ?? plan?.aiMax[idx] ?? null,
      aiSetAt: rows[idx]?.ai_set_at?.toISOString() ?? null,
      effective: effectiveRange(
        {
          minGreen: current?.minGreens[idx] ?? rows[idx]?.min_green ?? 5,
          maxGreen: current?.maxGreens[idx] ?? rows[idx]?.max_green ?? 60,
        },
        bounds
      ),
    })),
    limits: TIMING_LIMITS,
    aiBounds: { min: bounds.minGreenFloor, max: bounds.maxGreenCeiling },
    updatedAt,
    updatedBy: last.rows[0]?.username ?? null,
    canEdit,
    notice: user.role === 'ADMIN' ? await openTimingNotice(id) : null,
    widenRequest: canEdit ? await openWidenRequest(id) : null,
  };
}

/**
 * Changes a plan through the command path, and switches to fixed mode as well
 * when asked. The junction's mode change is a second command, so it needs the
 * mode permission on top of the timing one.
 */
export async function applyTiming(opts: {
  actor: TimingActor;
  junctionId: string;
  patch: TimingPatch;
  /** What the audit entry says did it: console, assistant, an undo. */
  via: string;
  aiActionId?: string;
  conversationId?: string | null;
}): Promise<TimingOutcome> {
  const { actor, junctionId, patch, via } = opts;
  const result = await executeCommand({
    actorId: actor.id,
    actorRole: actor.role,
    junctionId,
    action: 'setTiming',
    command: {
      kind: 'setTiming',
      ...(patch.yellow !== undefined ? { yellow: patch.yellow } : {}),
      ...(patch.allred !== undefined ? { allred: patch.allred } : {}),
      ...(patch.phases ? { phases: patch.phases } : {}),
    },
    via,
    ...(opts.aiActionId ? { aiActionId: opts.aiActionId } : {}),
    ...(opts.conversationId ? { conversationId: opts.conversationId } : {}),
    ...(patch.reason ? { reason: patch.reason } : {}),
  });
  if (!result.ok) return result;

  if (patch.alsoSetFixed) {
    const mode = await executeCommand({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId,
      action: 'setMode',
      command: { kind: 'setMode', mode: 'fixed' },
      via,
      ...(opts.aiActionId ? { aiActionId: opts.aiActionId } : {}),
      ...(opts.conversationId ? { conversationId: opts.conversationId } : {}),
    });
    if (!mode.ok) return mode;
  }
  return result;
}

interface StoredPlan {
  yellow?: number;
  allred?: number;
  greens?: number[];
  minGreens?: number[];
  maxGreens?: number[];
}

interface StoredAfter {
  mode?: string;
  reason?: string;
  via?: string;
  yellow?: number;
  allred?: number;
  phases?: Array<{ phaseIdx: number; green: number; minGreen: number; maxGreen: number }>;
}

function beforePlan(stored: StoredPlan | null | undefined): PlanView | null {
  return Array.isArray(stored?.greens)
    ? {
        yellow: stored.yellow ?? 3,
        allred: stored.allred ?? 2,
        phases: stored.greens.map((green, idx) => ({
          idx,
          green,
          minGreen: stored.minGreens?.[idx] ?? 5,
          maxGreen: stored.maxGreens?.[idx] ?? 60,
        })),
      }
    : null;
}

function afterPlan(stored: StoredAfter | null | undefined): PlanView | null {
  return Array.isArray(stored?.phases)
    ? {
        yellow: stored.yellow ?? 3,
        allred: stored.allred ?? 2,
        phases: stored.phases.map((phase) => ({
          idx: phase.phaseIdx,
          green: phase.green,
          minGreen: phase.minGreen,
          maxGreen: phase.maxGreen,
        })),
      }
    : null;
}

export interface TimingHistoryRow {
  id: string;
  at: string;
  actor: string | null;
  kind: 'plan' | 'mode';
  reason: string | null;
  via: string | null;
  plan: { before: PlanView | null; after: PlanView | null } | null;
  mode: { before: string | null; after: string | null } | null;
}

/**
 * The plan changes at a junction, from the audit log: who, when, why, and the
 * plan each one replaced, so the console can show what moved.
 */
export async function timingHistory(junctionId: string, limit = 20): Promise<TimingHistoryRow[]> {
  const rows = await pool.query<{
    id: string;
    action: string;
    before: (StoredPlan & { mode?: string; plan?: StoredPlan }) | null;
    after: StoredAfter | null;
    created_at: Date;
    username: string | null;
  }>(
    `SELECT a.id, a.action, a.before, a.after, a.created_at, u.username
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.junction_id = $1 AND a.action IN ('command.setTiming', 'command.setMode')
      ORDER BY a.created_at DESC, a.id DESC LIMIT $2`,
    [junctionId, limit]
  );

  return rows.rows.map((row) => {
    const mode = row.action === 'command.setMode';
    return {
      id: row.id,
      at: row.created_at.toISOString(),
      actor: row.username ?? null,
      kind: mode ? 'mode' : 'plan',
      reason: typeof row.after?.reason === 'string' ? row.after.reason : null,
      via: typeof row.after?.via === 'string' ? row.after.via : null,
      plan: mode ? null : { before: beforePlan(row.before?.plan), after: afterPlan(row.after) },
      mode: mode ? { before: row.before?.mode ?? null, after: row.after?.mode ?? null } : null,
    };
  });
}

export interface PendingUndo {
  /** The audit entry of the change. */
  id: string;
  /** Who made the change, and the account it was. */
  actor: string | null;
  actorId: number | null;
  /** The plan it replaced. */
  before: PlanView;
}

/** The last plan change at a junction, and whether it is still in force. */
export async function lastChangeInForce(junctionId: string): Promise<PendingUndo | null> {
  const current = simServer.stagedPlan(junctionId);
  if (!current) return null;

  // The newest change that was not itself an undo. A change that has been put
  // back is not in force, so there is nothing to undo until the plan is
  // changed again.
  const rows = await pool.query<{
    id: string;
    before: { plan?: StoredPlan } | null;
    after: StoredAfter | null;
    username: string | null;
    actor_id: number | null;
  }>(
    `SELECT a.id, a.before, a.after, u.username, a.actor_id
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.junction_id = $1 AND a.action = 'command.setTiming'
        AND COALESCE(a.after->>'via', '') NOT LIKE 'undo:%'
      ORDER BY a.created_at DESC, a.id DESC LIMIT 1`,
    [junctionId]
  );
  const row = rows.rows[0];
  if (!row) return null;

  const before = beforePlan(row.before?.plan);
  const after = afterPlan(row.after);
  const inForce =
    after !== null &&
    after.yellow === current.yellow &&
    after.allred === current.allred &&
    after.phases.length === current.greens.length &&
    after.phases.every(
      (phase, idx) =>
        phase.green === current.greens[idx] &&
        phase.minGreen === current.minGreens[idx] &&
        phase.maxGreen === current.maxGreens[idx]
    );
  return before && inForce
    ? { id: row.id, actor: row.username, actorId: row.actor_id, before }
    : null;
}

/**
 * Puts back the plan the last change at this junction replaced, for whoever
 * may edit it. It goes through the same command path, is audited as "Undid
 * <name>'s change", closes the notice the change raised and leaves an inbox
 * item so the person who made it knows.
 */
export async function undoLastTimingChange(opts: {
  actor: TimingActor;
  junctionId: string;
  via: string;
  aiActionId?: string;
  conversationId?: string | null;
}): Promise<TimingOutcome & { undone?: { by: string | null } }> {
  const { actor, junctionId, via } = opts;
  const change = await lastChangeInForce(junctionId);
  if (!change) {
    return { ok: false, reason: 'There is no timing change to undo at this junction', status: 404 };
  }

  const name = change.actor ?? 'a maintainer';
  const result = await applyTiming({
    actor,
    junctionId,
    patch: {
      yellow: change.before.yellow,
      allred: change.before.allred,
      phases: change.before.phases,
      reason: `Undid ${name}'s change`,
    },
    // Marked as an undo, so undoing again finds nothing to do.
    via: `undo:${via}`,
    ...(opts.aiActionId ? { aiActionId: opts.aiActionId } : {}),
    ...(opts.conversationId ? { conversationId: opts.conversationId } : {}),
  });
  if (!result.ok) return result;

  const notice = await openTimingNotice(junctionId);
  if (notice) await InboxModel.closeIncident(notice.id);

  // The maintainer whose change it was hears about it, with the name of the
  // person who put the plan back.
  if (change.actorId !== null && change.actorId !== actor.id) {
    const [by, codes] = await Promise.all([actorName(actor.id), junctionCodes([junctionId])]);
    const title = `${by} undid your timing change`;
    const body = `${by} put the previous plan back at ${codes}.`;
    await notifyUser(change.actorId, {
      kind: 'timing_undone',
      title,
      titleI18n: text(KEYS.outcome.timingUndoneTitle, title, { name: by }),
      body,
      bodyI18n: text(KEYS.outcome.timingUndoneBody, body, { name: by, junctions: codes }),
      junctionIds: [junctionId],
    });
  }
  await InboxModel.upsertIncident({
    key: `timing_undone:${junctionId}:${change.id}`,
    kind: 'timing_undone',
    title: `Timing change undone at this junction`,
    titleI18n: text(KEYS.undone.title, 'Timing change undone at this junction'),
    severity: 'info',
    rules: [],
    junctionIds: [junctionId],
    analysis: `An administrator put the previous plan back after ${name}'s change.`,
    analysisI18n: text(
      KEYS.undone.analysis,
      `An administrator put the previous plan back after ${name}'s change.`,
      { name }
    ),
    confidence: 1,
  });

  return { ...result, undone: { by: change.actor } };
}
