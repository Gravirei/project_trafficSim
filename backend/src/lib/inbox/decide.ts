import { AiModel } from '../../models/ai.model';
import { AuditModel } from '../../models/audit.model';
import { InboxModel, type SuggestionRow } from '../../models/inbox.model';
import { UserModel, type Role } from '../../models/user.model';
import { alertEngine } from '../../engine/alertEngine';
import { simServer } from '../../engine/simServer';
import { canControlJunction } from '../access';
import { executeCommand } from '../commands/service';
import { actionOf, mayPropose } from '../ai/agentConfig';
import { safetyCheck } from '../ai/safety';
import { isTimingOnly } from './timingOnly';
import { junctionCodes, notifyZoneMaintainers } from './notify';
import { actorName } from '../timing/notify';
import { text } from '../i18n/text';
import { KEYS } from '../i18n/keys/inbox';

export { isTimingOnly };

/**
 * Deciding a suggestion in the Agent inbox.
 *
 * The inbox buttons, the junction desk's Widen and Keep, and the assistant's
 * card all come through here, so whoever acts first wins and the item closes
 * for everyone, whichever surface they used.
 */

export type DecisionOutcome =
  | { ok: true; decided: SuggestionRow | null; applied?: Record<string, unknown> }
  | { ok: false; status: number; error: string; code?: string };

/** A suggestion that is still waiting for a decision. */
const OPEN = ['pending', 'snoozed'];

/**
 * Applies a suggestion's action through the same path a person's command
 * takes, re-checking safety and scope at the moment it is applied rather than
 * trusting whatever was checked when the suggestion was written.
 */
async function applyAction(
  suggestion: Awaited<ReturnType<typeof InboxModel.getSuggestion>>,
  actor: { id: number; role: Role },
  decisionId: string
): Promise<{ ok: true; applied: Record<string, unknown> } | { ok: false; reason: string }> {
  if (!suggestion) return { ok: false, reason: 'suggestion not found' };
  const action = suggestion.action;
  const junctionId = suggestion.junction_ids[0];
  const applied: Record<string, unknown> = {};

  const config = await AiModel.getPublicConfig();
  if (!config) return { ok: false, reason: 'the agent is not configured' };
  // The policy is read now, not when the suggestion was written: an action
  // switched off since then is refused at the moment it would be applied.
  const governed = actionOf(suggestion.kind);
  if (governed && !mayPropose(config, governed)) {
    return {
      ok: false,
      reason: `${suggestion.kind} changes by the AI are switched off in AI control`,
    };
  }
  const safety = safetyCheck(action, config.limits);
  if (!safety.ok) return { ok: false, reason: safety.text };

  // A green wave is offsets for a corridor, and applying offsets needs
  // coordinated control in the controller. This build has the analysis and not
  // that, so an approval says so rather than pretending to have applied it.
  if (action.wave !== undefined) {
    return {
      ok: false,
      reason:
        'Applying a green wave needs coordinated control in the controller, which this build does not have. The plan is here to review.',
    };
  }

  // An alert-rule change touches no junction at all.
  if (typeof action.rule === 'string' && typeof action.debounceS === 'number') {
    await alertEngine.setDebounce(action.rule, action.debounceS);
    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'ai.rule',
      after: { rule: action.rule, debounceS: action.debounceS, suggestionId: suggestion.id },
    });
    return { ok: true, applied: { rule: action.rule, debounceS: action.debounceS } };
  }

  if (!junctionId) return { ok: false, reason: 'the suggestion names no junction' };
  if (!(await canControlJunction(actor.id, actor.role, junctionId))) {
    return { ok: false, reason: 'You are not assigned to this junction' };
  }

  if (typeof action.mode === 'string') {
    const before = simServer.snapshot(junctionId)?.mode ?? null;
    const result = await executeCommand({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId,
      action: 'setMode',
      command: { kind: 'setMode', mode: action.mode as 'fixed' | 'actuated' | 'manual' | 'ai' },
      via: `suggestion:${suggestion.id}`,
    });
    if (!result.ok) return { ok: false, reason: result.reason };
    applied.mode = action.mode;
    // A mode change is undone the same way a timing change is, so it is
    // recorded with what it replaced.
    await AiModel.recordApplied({
      junctionId,
      param: 'mode',
      before,
      after: action.mode,
      decisionId,
      suggestionId: suggestion.id,
    });
  }

  // A suggestion names the phases it changes; the greens and the limits go
  // through the command path, and an AI range through the parameter the AI
  // layer owns.
  const phases = Array.isArray(action.phases)
    ? (action.phases as Array<Record<string, unknown>>)
    : [];
  const planPhases = phases
    .filter(
      (phase) =>
        typeof phase.idx === 'number' &&
        (typeof phase.green === 'number' ||
          typeof phase.minGreen === 'number' ||
          typeof phase.maxGreen === 'number')
    )
    .map((phase) => ({
      idx: phase.idx as number,
      ...(typeof phase.green === 'number' ? { green: phase.green } : {}),
      ...(typeof phase.minGreen === 'number' ? { minGreen: phase.minGreen } : {}),
      ...(typeof phase.maxGreen === 'number' ? { maxGreen: phase.maxGreen } : {}),
    }));
  const clearance: { yellow?: number; allred?: number } = {};
  if (typeof action.yellow === 'number') clearance.yellow = action.yellow;
  if (typeof action.allred === 'number') clearance.allred = action.allred;

  if (planPhases.length > 0 || Object.keys(clearance).length > 0) {
    const before = simServer.plan(junctionId);
    const result = await executeCommand({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId,
      action: 'setTiming',
      command: {
        kind: 'setTiming',
        ...clearance,
        ...(planPhases.length > 0 ? { phases: planPhases } : {}),
      },
      via: `suggestion:${suggestion.id}`,
    });
    if (!result.ok) return { ok: false, reason: result.reason };
    for (const phase of planPhases) {
      for (const field of ['green', 'minGreen', 'maxGreen'] as const) {
        const value = phase[field];
        if (value === undefined) continue;
        applied[`${field}:${phase.idx}`] = value;
        await AiModel.recordApplied({
          junctionId,
          param: `${field}:${phase.idx}`,
          before:
            before &&
            (field === 'green'
              ? before.greens[phase.idx]
              : field === 'minGreen'
                ? before.minGreens[phase.idx]
                : before.maxGreens[phase.idx]),
          after: value,
          decisionId,
          suggestionId: suggestion.id,
        });
      }
    }
  }

  for (const phase of phases) {
    if (typeof phase.idx !== 'number') continue;
    for (const [field, param] of [
      ['aiMinGreen', 'aiMin'],
      ['aiMaxGreen', 'aiMax'],
    ] as const) {
      const value = phase[field];
      if (typeof value !== 'number') continue;
      const live = simServer.plan(junctionId);
      const current = live
        ? param === 'aiMin'
          ? live.aiMin[phase.idx]
          : live.aiMax[phase.idx]
        : null;
      const result = await simServer.setControllerParam(junctionId, param, value, phase.idx);
      if (!result.ok) return { ok: false, reason: result.reason };
      applied[`${param}:${phase.idx}`] = value;
      await AiModel.recordApplied({
        junctionId,
        param: `${param}:${phase.idx}`,
        before: current,
        after: value,
        decisionId,
        suggestionId: suggestion.id,
      });
    }
  }

  if (typeof action.preferredPhase === 'number') {
    const current = simServer.preferredPhase(junctionId);
    await simServer.setControllerParam(junctionId, 'preferredPhase', action.preferredPhase);
    applied.preferredPhase = action.preferredPhase;
    await AiModel.recordApplied({
      junctionId,
      param: 'preferredPhase',
      before: current,
      after: action.preferredPhase,
      decisionId,
      suggestionId: suggestion.id,
    });
  }

  return { ok: true, applied };
}

/** Why this account may not decide this suggestion, or null when it may. */
async function decisionRefusal(
  user: { id: number; role: Role },
  suggestion: SuggestionRow,
  verb: 'approve' | 'decline'
): Promise<string | null> {
  if (user.role === 'ADMIN') return null;
  const junctionId = suggestion.junction_ids[0];
  const timingOnly = isTimingOnly(suggestion.action);
  const held = timingOnly ? await UserModel.permissions(user.id) : [];
  const allowed =
    timingOnly &&
    held.includes('timing') &&
    junctionId !== undefined &&
    (await canControlJunction(user.id, user.role, junctionId));
  if (allowed) return null;
  return timingOnly
    ? `${verb === 'approve' ? 'Approving' : 'Declining'} a timing change needs "Edit timing plans" for this junction's zone`
    : `Only an administrator may ${verb} this`;
}

/** Tells the zone's maintainers what was decided, as information. */
export async function notifySuggestionOutcome(
  suggestion: SuggestionRow,
  actor: { id: number },
  outcome: 'approved' | 'rejected' | 'undone',
  reason?: string | null
): Promise<void> {
  if (suggestion.junction_ids.length === 0) return;
  const [name, codes] = await Promise.all([
    actorName(actor.id),
    junctionCodes(suggestion.junction_ids),
  ]);
  const title =
    outcome === 'approved'
      ? `${name} approved a suggestion`
      : outcome === 'rejected'
        ? `${name} declined a suggestion`
        : `${name} undid a suggestion`;
  const body =
    outcome === 'approved'
      ? `${name} approved “${suggestion.title}” for ${codes}.`
      : outcome === 'rejected'
        ? `${name} declined “${suggestion.title}” for ${codes}.${reason ? ` Reason: “${reason}”.` : ''}`
        : `${name} put back what “${suggestion.title}” had changed for ${codes}.`;
  await notifyZoneMaintainers(
    {
      kind: `suggestion_${outcome}`,
      title,
      titleI18n: text(
        outcome === 'approved'
          ? KEYS.outcome.suggestionApprovedTitle
          : outcome === 'rejected'
            ? KEYS.outcome.suggestionRejectedTitle
            : KEYS.outcome.suggestionUndoneTitle,
        title,
        { name }
      ),
      body,
      bodyI18n: text(
        outcome === 'approved'
          ? KEYS.outcome.suggestionApprovedBody
          : outcome === 'rejected'
            ? KEYS.outcome.suggestionRejectedBody
            : KEYS.outcome.suggestionUndoneBody,
        body,
        { name, suggestion: suggestion.title, junctions: codes, reason: reason ?? 'none' }
      ),
      junctionIds: suggestion.junction_ids,
    },
    suggestion.junction_ids,
    actor.id
  );
}

export async function approveSuggestion(opts: {
  actor: { id: number; role: Role };
  id: string;
}): Promise<DecisionOutcome> {
  const suggestion = await InboxModel.getSuggestion(opts.id);
  if (!suggestion)
    return { ok: false, status: 404, error: 'Suggestion not found', code: 'NOT_FOUND' };
  // Whoever acts first wins: a second approval finds it already decided.
  if (!OPEN.includes(suggestion.status)) {
    return {
      ok: false,
      status: 409,
      error: `This suggestion is already ${suggestion.status}`,
      code: 'CONFLICT',
    };
  }

  const refusal = await decisionRefusal(opts.actor, suggestion, 'approve');
  if (refusal) return { ok: false, status: 403, error: refusal, code: 'FORBIDDEN' };

  const decisionId = await AiModel.recordDecision({
    junctionId: suggestion.junction_ids[0] ?? null,
    inputState: { suggestion: suggestion.id, action: suggestion.action },
    proposed: suggestion.action,
    applied: {},
    accepted: true,
    reasoning: suggestion.why.join(' '),
    costUsd: 0,
  });

  const result = await applyAction(suggestion, opts.actor, decisionId);
  if (!result.ok) {
    await InboxModel.decideSuggestion(suggestion.id, 'pending', null, result.reason);
    return { ok: false, status: 409, error: result.reason };
  }

  await AiModel.setDecisionApplied(decisionId, result.applied);
  const decided = await InboxModel.decideSuggestion(suggestion.id, 'applied', opts.actor.id, null);
  await notifySuggestionOutcome(suggestion, opts.actor, 'approved');
  return { ok: true, decided, applied: result.applied };
}

export async function rejectSuggestion(opts: {
  actor: { id: number; role: Role };
  id: string;
  reason: string;
}): Promise<DecisionOutcome> {
  const suggestion = await InboxModel.getSuggestion(opts.id);
  if (!suggestion)
    return { ok: false, status: 404, error: 'Suggestion not found', code: 'NOT_FOUND' };
  if (!OPEN.includes(suggestion.status)) {
    return {
      ok: false,
      status: 409,
      error: `This suggestion is already ${suggestion.status}`,
      code: 'CONFLICT',
    };
  }

  const refusal = await decisionRefusal(opts.actor, suggestion, 'decline');
  if (refusal) return { ok: false, status: 403, error: refusal, code: 'FORBIDDEN' };

  await AuditModel.append({
    actorId: opts.actor.id,
    actorRole: opts.actor.role,
    junctionId: suggestion.junction_ids[0] ?? null,
    action: 'ai.suggestion.rejected',
    after: { suggestionId: suggestion.id, reason: opts.reason },
  });

  const decided = await InboxModel.decideSuggestion(
    suggestion.id,
    'rejected',
    opts.actor.id,
    opts.reason
  );
  await notifySuggestionOutcome(suggestion, opts.actor, 'rejected', opts.reason);
  return { ok: true, decided };
}
