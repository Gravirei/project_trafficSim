import { z } from 'zod';
import { TIMING_LIMITS } from '../../../../engine/sim/constants';
import { simServer } from '../../../../engine/simServer';
import { InboxModel } from '../../../../models/inbox.model';
import { JunctionModel, type JunctionDef } from '../../../../models/junction.model';
import { approveSuggestion, rejectSuggestion } from '../../../inbox/decide';
import { text } from '../../../i18n/text';
import { KEYS } from '../../../i18n/keys/cards';
import { phaseLabel, phaseListParts, phaseParts } from '../../../i18n/phase';
import { CAPACITY_WAIT, estimate, type Estimate, type PlanValues } from '../../../timing/estimate';
import {
  applyTiming,
  lastChangeInForce,
  timingView,
  undoLastTimingChange,
  type TimingPatch,
} from '../../../timing/service';
import { suggestFor, type Suggestion } from '../../../timing/suggest';
import { findJunctionByCode } from '../../tools/lookup';
import { objectSchema } from '../../tools/types';
import { policyRefusal, scopeRefusal } from '../policy';
import {
  fingerprint,
  type ActionActor,
  type ActionContext,
  type ActionDefinition,
  type ActionPreview,
  type Check,
  type DiffRow,
  type PreviewText,
} from '../types';

/**
 * The timing actions a person asks the assistant for.
 *
 * A card here is the person's own change, approved by them: it takes the same
 * path as the desk's editor — the same limits, the same audit entry, the same
 * notice for the administrators and the same Undo — and it is never stepped or
 * held back by the AI's cooldown, because the desk's editor is not either.
 */

const mayEdit = (actor: ActionActor): boolean =>
  actor.role === 'ADMIN' || actor.permissions.includes('timing');

/** The junction a card acts on, or null when it is not in the caller's zones. */
async function junctionFor(ctx: ActionContext, code: string) {
  const junction = await findJunctionByCode(code);
  if (!junction) return null;
  if (ctx.junctionIds !== null && !ctx.junctionIds.includes(junction.id)) return null;
  return junction;
}

function secondsValue(seconds: number): PreviewText {
  return text(KEYS.value.seconds, `${seconds} s`, { seconds });
}

function waitValue(wait: number): PreviewText {
  if (wait === Infinity) return text(KEYS.value.overCapacity, 'over capacity');
  if (wait > CAPACITY_WAIT) return text(KEYS.value.nearCapacity, 'near capacity');
  return secondsValue(Math.round(wait));
}

/** A load as a card shows it; the symbol is the same in every language. */
function loadValue(load: number): string {
  return `${Math.round(load * 100)}%`;
}

/** "P1 N · all movements, P2 E · W · right turn" — every phase, in English. */
function phaseList(junction: JunctionDef): string {
  return junction.phases
    .map((phase, idx) => `P${idx + 1} ${phaseLabel(phase, junction.leg_names)}`)
    .join(', ');
}

type Resolution = { idx: number } | { matches: number[] } | null;

/**
 * The phase a person meant: "P2", "2", an approach such as "north" or "N", or
 * part of a phase's name. Several phases can answer to one word, so nothing is
 * guessed.
 */
export function resolvePhase(raw: string | number, junction: JunctionDef): Resolution {
  if (typeof raw === 'number') {
    return raw >= 1 && raw <= junction.phases.length ? { idx: raw - 1 } : null;
  }
  const wanted = raw.trim().toLowerCase();
  if (wanted === '') return null;

  const asNumber = /^p?\s*0*(\d+)$/.exec(wanted);
  if (asNumber) {
    const n = Number(asNumber[1]);
    return n >= 1 && n <= junction.phases.length ? { idx: n - 1 } : null;
  }

  const matched = new Set<number>();
  junction.phases.forEach((phase, idx) => {
    const name = phase.name.toLowerCase();
    const short = (phase.short ?? '').toLowerCase();
    if (name === wanted || short === wanted || name.includes(wanted)) matched.add(idx);
  });
  const leg = junction.leg_names.findIndex(
    (name, idx) =>
      name.toLowerCase() === wanted || (junction.leg_full[idx] ?? '').toLowerCase() === wanted
  );
  if (leg >= 0) {
    junction.phases.forEach((phase, idx) => {
      if (phase.moves.some(([served]) => served === leg)) matched.add(idx);
    });
  }

  if (matched.size === 1) return { idx: [...matched][0] };
  return matched.size > 1 ? { matches: [...matched].sort((a, b) => a - b) } : null;
}

/* --------------------------------------------------------------- set timing */

const phaseChangeSchema = z
  .object({
    /** "P2", 2, an approach such as "north", or part of a phase's name. */
    phase: z.union([z.string().min(1).max(60), z.number().int().min(1).max(16)]).optional(),
    /** What conversations from before this card called the phase. */
    idx: z.number().int().min(0).max(15).optional(),
    // The outer bound; the limit for the kind of phase is the card's own check.
    green: z.number().min(TIMING_LIMITS.range.min).max(TIMING_LIMITS.thru.max).optional(),
    minGreen: z.number().min(TIMING_LIMITS.range.min).max(TIMING_LIMITS.range.max).optional(),
    maxGreen: z.number().min(TIMING_LIMITS.range.min).max(TIMING_LIMITS.range.max).optional(),
  })
  .strict();

const setTimingSchema = z
  .object({
    code: z.string().min(1).max(16),
    yellow: z.number().min(TIMING_LIMITS.yellow.min).max(TIMING_LIMITS.yellow.max).optional(),
    allred: z.number().min(TIMING_LIMITS.allred.min).max(TIMING_LIMITS.allred.max).optional(),
    phases: z.array(phaseChangeSchema).max(8).optional(),
    /** Old conversations: a green for every phase of that kind. */
    thru: z.number().min(TIMING_LIMITS.thru.min).max(TIMING_LIMITS.thru.max).optional(),
    left: z.number().min(TIMING_LIMITS.left.min).max(TIMING_LIMITS.left.max).optional(),
    /** Fill every green from the suggestion measured from traffic. */
    useSuggestion: z.boolean().optional(),
    reason: z.string().trim().max(300).optional(),
    alsoSetFixed: z.boolean().optional(),
  })
  .strict();

type SetTimingParams = z.infer<typeof setTimingSchema>;

const FIELDS = ['green', 'minGreen', 'maxGreen'] as const;
type Field = (typeof FIELDS)[number];

interface ResolvedChange {
  junction: { id: string; code: string; name: string };
  def: JunctionDef;
  mode: string;
  before: PlanValues;
  after: PlanValues;
  patch: TimingPatch;
  rows: DiffRow[];
  checks: Check[];
  suggestion: Suggestion;
  ai: Array<{ min: number; max: number } | null>;
  /** True when nothing would change. */
  empty: boolean;
}

/** The junction, its plan and what the card asks for, checked against the limits. */
async function resolveChange(
  ctx: ActionContext,
  params: SetTimingParams
): Promise<{ ok: false; preview: ActionPreview } | { ok: true; change: ResolvedChange }> {
  const title = text(KEYS.title.setTiming, `Change ${params.code}'s timing`, {
    code: params.code,
  });
  const refusal = (checks: Check[]): { ok: false; preview: ActionPreview } => ({
    ok: false,
    preview: {
      title,
      verb: text(KEYS.verb.approve, 'Approve'),
      rows: [],
      checks,
      undoable: false,
      fingerprint: fingerprint(params),
    },
  });

  const off = policyRefusal(ctx, 'set_timing');
  if (off) return refusal([off]);

  const junction = await junctionFor(ctx, params.code);
  if (!junction) {
    return refusal([
      {
        level: 'bad',
        text: text(KEYS.check.noJunction, `No junction "${params.code}" is available to you.`, {
          code: params.code,
        }),
      },
    ]);
  }

  const outside = scopeRefusal(ctx, [junction.id]);
  if (outside) return refusal([outside]);

  const def = await JunctionModel.getById(junction.id);
  if (!def) {
    return refusal([
      {
        level: 'bad',
        text: text(KEYS.check.noJunction, `No junction "${params.code}" is available to you.`, {
          code: params.code,
        }),
      },
    ]);
  }

  const [view, suggestion] = await Promise.all([
    timingView(junction.id, def, ctx.actor),
    suggestFor(def),
  ]);
  const mode = simServer.snapshot(junction.id)?.mode ?? 'actuated';
  const kinds = def.phases.map((phase) => phase.dur);
  const isAi = mode === 'ai';

  const before: PlanValues = {
    yellow: view.yellow,
    allred: view.allred,
    greens: view.phases.map((phase) => phase.green),
    minGreens: view.phases.map((phase) => phase.minGreen),
    maxGreens: view.phases.map((phase) => phase.maxGreen),
  };
  const after: PlanValues = {
    yellow: before.yellow,
    allred: before.allred,
    greens: [...before.greens],
    minGreens: [...before.minGreens],
    maxGreens: [...before.maxGreens],
  };

  const checks: Check[] = [];
  const rows: DiffRow[] = [];
  const requested = new Map<number, Partial<Record<Field, number>>>();

  if (params.useSuggestion) {
    suggestion.greens.forEach((green, idx) => {
      requested.set(idx, { ...(requested.get(idx) ?? {}), green });
    });
  }
  for (const kind of ['thru', 'left'] as const) {
    const value = params[kind];
    if (value === undefined) continue;
    kinds.forEach((phaseKind, idx) => {
      if (phaseKind === kind) requested.set(idx, { ...(requested.get(idx) ?? {}), green: value });
    });
  }
  for (const entry of params.phases ?? []) {
    const raw = entry.phase ?? (entry.idx !== undefined ? entry.idx + 1 : undefined);
    if (raw === undefined) continue;
    const resolution = resolvePhase(raw, def);
    if (resolution === null) {
      const number = String(raw).trim().replace(/^p/i, '');
      checks.push(
        typeof raw === 'number' || /^\d+$/.test(number)
          ? {
              level: 'bad',
              text: text(KEYS.check.noPhase, `${junction.code} has no phase ${number}.`, {
                code: junction.code,
                phase: Number(number),
              }),
            }
          : {
              level: 'bad',
              text: text(
                KEYS.check.unknownPhase,
                `I could not tell which phase "${raw}" means. ${junction.code} has: ${phaseList(def)}.`,
                {
                  phase: String(raw),
                  code: junction.code,
                  phaseList: phaseListParts(def.phases, def.leg_names),
                }
              ),
            }
      );
      continue;
    }
    if ('matches' in resolution) {
      const names = resolution.matches.map(
        (idx) => `P${idx + 1} ${phaseLabel(def.phases[idx], def.leg_names)}`
      );
      checks.push({
        level: 'bad',
        text: text(
          KEYS.check.unknownPhase,
          `"${raw}" could be ${names.join(' or ')}. ${junction.code} has: ${phaseList(def)}.`,
          {
            phase: String(raw),
            code: junction.code,
            phaseList: phaseListParts(def.phases, def.leg_names),
          }
        ),
      });
      continue;
    }
    const values: Partial<Record<Field, number>> = { ...(requested.get(resolution.idx) ?? {}) };
    for (const field of FIELDS) {
      const value = entry[field];
      if (value !== undefined) values[field] = value;
    }
    requested.set(resolution.idx, values);
  }

  // The whole plan goes in the command, so a change already waiting for the
  // next cycle is never lost by a card that names other phases.
  const patch: TimingPatch = {
    phases: before.greens.map((green, idx) => ({
      idx,
      green,
      minGreen: before.minGreens[idx],
      maxGreen: before.maxGreens[idx],
    })),
  };
  for (const [idx, values] of requested) {
    for (const field of FIELDS) {
      const target = values[field];
      if (target === undefined) continue;
      const kind = kinds[idx];
      const from =
        field === 'green'
          ? before.greens[idx]
          : field === 'minGreen'
            ? before.minGreens[idx]
            : before.maxGreens[idx];
      const range = field === 'green' ? TIMING_LIMITS[kind] : TIMING_LIMITS.range;
      const name = `P${idx + 1} ${field === 'green' ? 'green' : field === 'minGreen' ? 'shortest green' : 'longest green'}`;
      const label = text(
        KEYS.row.timingPhase,
        `P${idx + 1} · ${phaseLabel(def.phases[idx], def.leg_names)} — ${name}`,
        {
          phase: `P${idx + 1}`,
          ...phaseParts(def.phases[idx], def.leg_names),
          field,
          limit: isAi && field !== 'green' ? 'yes' : 'no',
        }
      );

      if (!Number.isFinite(target) || target < range.min || target > range.max) {
        checks.push({
          level: 'bad',
          text: text(
            KEYS.check.outsideLimits,
            `${name} ${target} s is outside the safety limits (${range.min}–${range.max} s).`,
            { param: name, seconds: target, min: range.min, max: range.max }
          ),
        });
      }
      if (field === 'green') after.greens[idx] = target;
      else if (field === 'minGreen') after.minGreens[idx] = target;
      else after.maxGreens[idx] = target;
      if (target !== from) {
        rows.push({ label, before: secondsValue(from), after: secondsValue(target) });
      }
      const entry = patch.phases![idx];
      entry[field] = target;
    }

    const min = after.minGreens[idx];
    const max = after.maxGreens[idx];
    if (min >= max) {
      checks.push({
        level: 'bad',
        text: text(
          KEYS.check.shortestLonger,
          `P${idx + 1}: the shortest green cannot be longer than the longest.`,
          { phase: idx + 1 }
        ),
      });
    }
    if (
      isAi &&
      view.phases[idx].aiMinGreen !== null &&
      view.phases[idx].aiMaxGreen !== null &&
      (view.phases[idx].aiMinGreen! < min || view.phases[idx].aiMaxGreen! > max)
    ) {
      checks.push({
        level: 'warn',
        text: text(
          KEYS.check.aiRangePulled,
          `P${idx + 1} ${phaseLabel(def.phases[idx], def.leg_names)}: the AI now uses ${view.phases[idx].aiMinGreen}–${view.phases[idx].aiMaxGreen} s; this limit pulls its range inside from the next cycle.`,
          {
            phase: `P${idx + 1}`,
            ...phaseParts(def.phases[idx], def.leg_names),
            from: view.phases[idx].aiMinGreen!,
            to: view.phases[idx].aiMaxGreen!,
          }
        ),
      });
    }
    if (after.greens[idx] < 10 && kinds[idx] === 'thru') {
      checks.push({
        level: 'warn',
        text: text(
          KEYS.check.shortGreen,
          `P${idx + 1} ${phaseLabel(def.phases[idx], def.leg_names)}: under 10 s is short for pedestrians to cross.`,
          { phase: `P${idx + 1}`, ...phaseParts(def.phases[idx], def.leg_names) }
        ),
      });
    }
  }

  for (const field of ['yellow', 'allred'] as const) {
    const target = params[field];
    if (target === undefined) continue;
    const range = TIMING_LIMITS[field];
    const name = field === 'yellow' ? 'Yellow' : 'All-red';
    if (!Number.isFinite(target) || target < range.min || target > range.max) {
      checks.push({
        level: 'bad',
        text: text(
          KEYS.check.outsideLimits,
          `${name} ${target} s is outside the safety limits (${range.min}–${range.max} s).`,
          { param: name, seconds: target, min: range.min, max: range.max }
        ),
      });
    }
    after[field] = target;
    patch[field] = target;
    if (target !== before[field]) {
      rows.push({
        label: text(field === 'yellow' ? KEYS.row.yellow : KEYS.row.allred, name),
        before: secondsValue(before[field]),
        after: secondsValue(target),
      });
    }
  }

  const moves = suggestion.phases.map((phase) => phase.moves);
  const now: Estimate = estimate(before, moves);
  const next: Estimate = estimate(after, moves);
  const cycleLabel = text(KEYS.row.cycle, 'Fixed cycle');
  if (now.cycle !== next.cycle) {
    rows.push({
      label: cycleLabel,
      before: secondsValue(now.cycle),
      after: secondsValue(next.cycle),
    });
  }
  const waitLabel = text(KEYS.row.wait, 'Estimated wait, fixed mode');
  if (waitValue(now.wait) !== waitValue(next.wait)) {
    rows.push({ label: waitLabel, before: waitValue(now.wait), after: waitValue(next.wait) });
  }
  const loadLabel = text(KEYS.row.busiestLoad, 'Busiest phase load');
  if (Math.round(now.worst.load * 100) !== Math.round(next.worst.load * 100)) {
    rows.push({
      label: loadLabel,
      before: loadValue(now.worst.load),
      after: loadValue(next.worst.load),
    });
  }

  if (next.cycle > 120) {
    checks.push({
      level: 'warn',
      text: text(
        KEYS.check.longCycle,
        `A ${next.cycle} s cycle is long: a driver who just missed a green waits up to ${next.cycle - Math.min(...after.greens)} s.`,
        { seconds: next.cycle, wait: next.cycle - Math.min(...after.greens) }
      ),
    });
  }
  if (mode === 'ai') {
    checks.push({
      level: 'warn',
      text: text(
        KEYS.check.modeAi,
        `${junction.code} is in AI mode: the fixed greens only matter in fixed mode.`,
        { code: junction.code }
      ),
    });
  } else if (mode === 'actuated') {
    checks.push({
      level: 'warn',
      text: text(
        KEYS.check.modeAdaptive,
        `${junction.code} is in adaptive mode: the fixed greens only matter in fixed mode.`,
        { code: junction.code }
      ),
    });
  }
  if (
    params.alsoSetFixed &&
    ctx.actor.role !== 'ADMIN' &&
    !ctx.actor.permissions.includes('mode')
  ) {
    checks.push({
      level: 'bad',
      text: text(
        KEYS.check.needsMode,
        `Switching ${junction.code} to fixed mode needs the mode permission.`,
        {
          code: junction.code,
        }
      ),
    });
  }
  if (ctx.actor.role !== 'ADMIN') {
    checks.push({
      level: 'ok',
      text: text(KEYS.check.adminsNotified, 'The admins will be notified and can undo this.'),
    });
  }

  const empty = rows.length === 0;
  if (empty) {
    checks.push({ level: 'warn', text: text(KEYS.check.nothingChanges, 'Nothing would change.') });
  } else {
    checks.push({ level: 'ok', text: text(KEYS.check.insideLimits, 'Inside the safety limits.') });
    checks.push({
      level: 'ok',
      text: text(KEYS.check.nextCycle, 'Takes effect from the start of the next cycle.'),
    });
  }

  if (params.reason) patch.reason = params.reason;
  if (params.alsoSetFixed) patch.alsoSetFixed = true;

  return {
    ok: true,
    change: {
      junction,
      def,
      mode,
      before,
      after,
      patch,
      rows,
      checks,
      suggestion,
      ai: view.phases.map((phase) =>
        phase.aiMinGreen !== null && phase.aiMaxGreen !== null
          ? { min: phase.aiMinGreen, max: phase.aiMaxGreen }
          : null
      ),
      empty,
    },
  };
}

const setTimingAction: ActionDefinition<typeof setTimingSchema> = {
  kind: 'set_timing',
  level: 1,
  description:
    'Changes a junction’s timing plan, as the desk editor does: each phase’s fixed green and the shortest and longest green adaptive control may give it (the limits the AI tunes inside), plus yellow and all-red for the junction. Name a phase as "P2", 2, an approach such as "north", or part of its name. Read get_timing first, and use suggest_timing to see what the traffic would suggest.',
  schema: setTimingSchema,
  parameters: objectSchema(
    {
      code: { type: 'string', description: 'Junction code, for example T14.' },
      yellow: { type: 'number', description: 'Seconds of yellow after every green, 3–6.' },
      allred: { type: 'number', description: 'Seconds of all-red before the next phase, 1–4.' },
      phases: {
        type: 'array',
        description: 'The phases this change names, and what each one gets.',
        items: {
          type: 'object',
          properties: {
            phase: {
              type: 'string',
              description:
                'Which phase: "P2", "2", an approach such as "north", or part of its name.',
            },
            green: { type: 'number', description: 'Fixed-mode green in seconds.' },
            minGreen: { type: 'number', description: 'Shortest green adaptive control may give.' },
            maxGreen: { type: 'number', description: 'Longest green adaptive control may give.' },
          },
          required: ['phase'],
        },
      },
      useSuggestion: {
        type: 'boolean',
        description: 'Fill every green with the suggestion measured from traffic.',
      },
      reason: { type: 'string', description: 'Why the change is made; kept in the audit log.' },
      alsoSetFixed: {
        type: 'boolean',
        description: 'Also switch the junction to fixed mode, so the greens run as they are.',
      },
    },
    ['code']
  ),
  keywords: [
    'timing',
    'green',
    'phase',
    'cycle',
    'yellow',
    'all-red',
    'allred',
    'limit',
    'signal timing',
    'seconds',
    'タイミング',
    '青時間',
    '信号周期',
    '配时',
    '绿灯时间',
    '周期',
    '타이밍',
    '녹색 시간',
    '주기',
  ],
  allowed: mayEdit,

  async preview(ctx, params): Promise<ActionPreview> {
    const resolved = await resolveChange(ctx, params);
    if (!resolved.ok) return resolved.preview;
    const { change } = resolved;

    return {
      title: text(KEYS.title.setTiming, `Change ${change.junction.code}'s timing`, {
        code: change.junction.code,
      }),
      verb: text(KEYS.verb.approve, 'Approve'),
      junction: change.junction.code,
      rows: change.rows,
      checks: change.checks,
      undoable: !change.empty,
      doneNote: text(KEYS.done.recorded, 'Recorded in the audit log.'),
      // The plan the card was built on and the change it resolved to, so a
      // card built on stale data is never approved.
      fingerprint: fingerprint({
        junction: change.junction.id,
        before: change.before,
        patch: change.patch,
      }),
    };
  },

  async execute(ctx, params) {
    const resolved = await resolveChange(ctx, params);
    if (!resolved.ok) {
      const bad = resolved.preview.checks.find((check) => check.level === 'bad');
      throw new Error(typeof bad?.text === 'string' ? bad.text : 'That change cannot be made.');
    }
    const { change } = resolved;
    const bad = change.checks.find((check) => check.level === 'bad');
    if (bad) {
      throw new Error(
        typeof bad.text === 'string' ? bad.text : (bad.text.text ?? 'That change cannot be made.')
      );
    }

    const result = await applyTiming({
      actor: ctx.actor,
      junctionId: change.junction.id,
      patch: change.patch,
      via: 'assistant',
      ...(ctx.actionId ? { aiActionId: ctx.actionId } : {}),
      conversationId: ctx.conversationId,
    });
    if (!result.ok) throw new Error(result.reason);

    return {
      result: {
        junction: change.junction.code,
        phases: change.patch.phases?.filter((phase) => {
          const idx = phase.idx;
          return (
            phase.green !== change.before.greens[idx] ||
            phase.minGreen !== change.before.minGreens[idx] ||
            phase.maxGreen !== change.before.maxGreens[idx]
          );
        }),
        yellow: change.patch.yellow,
        allred: change.patch.allred,
        alsoSetFixed: change.patch.alsoSetFixed ?? false,
      },
      undo: {
        code: change.junction.code,
        before: {
          yellow: change.before.yellow,
          allred: change.before.allred,
          phases: change.before.greens.map((green, idx) => ({
            idx,
            green,
            minGreen: change.before.minGreens[idx],
            maxGreen: change.before.maxGreens[idx],
          })),
        },
      },
    };
  },

  async undo(ctx, undo) {
    if (typeof undo.code !== 'string') return;
    const junction = await junctionFor(ctx, undo.code);
    if (!junction) return;
    const before = undo.before as TimingPatch | undefined;
    if (!before) return;

    const result = await applyTiming({
      actor: ctx.actor,
      junctionId: junction.id,
      patch: {
        ...(before.yellow !== undefined ? { yellow: before.yellow } : {}),
        ...(before.allred !== undefined ? { allred: before.allred } : {}),
        ...(before.phases ? { phases: before.phases } : {}),
      },
      via: 'undo:assistant',
      ...(ctx.actionId ? { aiActionId: ctx.actionId } : {}),
      conversationId: ctx.conversationId,
    });
    if (!result.ok) throw new Error(result.reason);
  },
};

/* --------------------------------------------------- answer a limit request */

const respondSchema = z
  .object({
    id: z.string().regex(/^\d{1,18}$/),
    answer: z.enum(['widen', 'keep']),
    reason: z.string().trim().max(300).optional(),
  })
  .strict();

const respondAction: ActionDefinition<typeof respondSchema> = {
  kind: 'respond_to_limit_request',
  level: 1,
  description:
    'Answers the AI’s request to widen a limit, with the id from get_timing: "widen" applies the wider limit, "keep" leaves it where it is. Whoever answers first closes the request for everyone.',
  schema: respondSchema,
  parameters: objectSchema(
    {
      id: { type: 'string', description: 'The request id, from get_timing.' },
      answer: { type: 'string', enum: ['widen', 'keep'], description: 'What to do with it.' },
      reason: { type: 'string', description: 'Why, kept with the decision.' },
    },
    ['id', 'answer']
  ),
  keywords: ['widen', 'limit', 'request', 'keep', '上限', '한도', '扩大', '확대'],
  allowed: mayEdit,

  async preview(ctx, params): Promise<ActionPreview> {
    const verb = text(
      params.answer === 'widen' ? KEYS.verb.widen : KEYS.verb.keep,
      params.answer === 'widen' ? 'Widen' : 'Keep'
    );
    const checks: Check[] = [];
    const refusal = (): ActionPreview => ({
      title: text(KEYS.title.limitRequest, 'Answer the AI’s request to widen a limit'),
      verb,
      rows: [],
      checks,
      undoable: false,
      fingerprint: fingerprint(params),
    });

    const off = policyRefusal(ctx, 'respond_to_limit_request');
    if (off) {
      checks.push(off);
      return refusal();
    }

    const suggestion = await InboxModel.getSuggestion(params.id);
    const junctionId = suggestion?.junction_ids[0];
    const isRequest = suggestion?.key.startsWith('widen:') ?? false;
    if (!suggestion || !isRequest || !junctionId) {
      checks.push({
        level: 'bad',
        text: text(KEYS.check.noRequest, `There is no request ${params.id} to widen a limit.`),
      });
      return refusal();
    }
    if (suggestion.status !== 'pending' && suggestion.status !== 'snoozed') {
      checks.push({
        level: 'bad',
        text: text(
          KEYS.check.requestGone,
          `That request has already been decided: ${suggestion.status}.`
        ),
      });
      return refusal();
    }
    if (ctx.junctionIds !== null && !ctx.junctionIds.includes(junctionId)) {
      checks.push({
        level: 'bad',
        text: text(KEYS.check.noJunction, 'That junction is not available to you.'),
      });
      return refusal();
    }
    const outside = scopeRefusal(ctx, [junctionId]);
    if (outside) {
      checks.push(outside);
      return refusal();
    }

    const def = await JunctionModel.getById(junctionId);
    const phase = Array.isArray(suggestion.action.phases)
      ? (suggestion.action.phases as Array<{ idx?: unknown; maxGreen?: unknown }>)[0]
      : undefined;
    const idx = typeof phase?.idx === 'number' ? phase.idx : 0;
    const to = typeof phase?.maxGreen === 'number' ? phase.maxGreen : 0;
    const from = simServer.stagedPlan(junctionId)?.maxGreens[idx] ?? 0;
    const phaseDef = def?.phases[idx];
    const parts = phaseDef ? phaseParts(phaseDef, def!.leg_names) : {};

    const rows: DiffRow[] = [
      {
        label: text(
          KEYS.row.limitRequest,
          `Longest limit, P${idx + 1} ${phaseDef ? phaseLabel(phaseDef, def!.leg_names) : ''}`,
          { phase: `P${idx + 1}`, ...parts }
        ),
        before: secondsValue(from),
        after: params.answer === 'widen' ? secondsValue(to) : secondsValue(from),
      },
    ];
    if (ctx.actor.role !== 'ADMIN' && params.answer === 'widen') {
      checks.push({
        level: 'ok',
        text: text(KEYS.check.adminsNotified, 'The admins will be notified and can undo this.'),
      });
    }
    if (params.answer === 'widen') {
      checks.push({
        level: 'ok',
        text: text(KEYS.check.nextCycle, 'Takes effect from the start of the next cycle.'),
      });
    }
    if (checks.length === 0) {
      checks.push({
        level: 'ok',
        text: text(KEYS.check.insideLimits, 'Inside the safety limits.'),
      });
    }

    return {
      title: text(KEYS.title.limitRequest, 'Answer the AI’s request to widen a limit'),
      verb,
      junction: def?.code ?? null,
      rows,
      checks,
      undoable: false,
      doneNote: text(KEYS.done.recorded, 'Recorded in the audit log.'),
      fingerprint: fingerprint({ id: suggestion.id, status: suggestion.status, from, to }),
    };
  },

  async execute(ctx, params) {
    const result =
      params.answer === 'widen'
        ? await approveSuggestion({ actor: ctx.actor, id: params.id })
        : await rejectSuggestion({
            actor: ctx.actor,
            id: params.id,
            reason: params.reason ?? 'Kept the limit where it is',
          });
    if (!result.ok) throw new Error(result.error);
    return { result: { id: params.id, answer: params.answer, status: result.decided?.status } };
  },
};

/* ------------------------------------------------------ undo the last change */

const undoSchema = z.object({ code: z.string().min(1).max(16) }).strict();

const undoAction: ActionDefinition<typeof undoSchema> = {
  kind: 'undo_timing_change',
  level: 1,
  description:
    'Puts back the plan the last change at a junction replaced, as the desk’s Undo does. Use it when the person asks to undo a timing change.',
  schema: undoSchema,
  parameters: objectSchema(
    { code: { type: 'string', description: 'Junction code, for example T14.' } },
    ['code']
  ),
  keywords: ['undo', 'revert', 'put back', '取り消', '撤销', '되돌'],
  allowed: mayEdit,

  async preview(ctx, params): Promise<ActionPreview> {
    const verb = text(KEYS.verb.undo, 'Undo');
    const checks: Check[] = [];
    const refusal = (): ActionPreview => ({
      title: text(KEYS.title.timingUndo, `Undo the last timing change at ${params.code}`, {
        code: params.code,
      }),
      verb,
      rows: [],
      checks,
      undoable: false,
      fingerprint: fingerprint(params),
    });

    const off = policyRefusal(ctx, 'undo_timing_change');
    if (off) {
      checks.push(off);
      return refusal();
    }
    const junction = await junctionFor(ctx, params.code);
    if (!junction) {
      checks.push({
        level: 'bad',
        text: text(KEYS.check.noJunction, `No junction "${params.code}" is available to you.`, {
          code: params.code,
        }),
      });
      return refusal();
    }
    const outside = scopeRefusal(ctx, [junction.id]);
    if (outside) {
      checks.push(outside);
      return refusal();
    }

    const change = await lastChangeInForce(junction.id);
    if (!change) {
      checks.push({
        level: 'bad',
        text: text(
          KEYS.check.nothingToUndo,
          `There is no timing change to undo at ${junction.code}.`,
          { code: junction.code }
        ),
      });
      return refusal();
    }

    const def = await JunctionModel.getById(junction.id);
    const current = simServer.stagedPlan(junction.id);
    const rows: DiffRow[] = [];
    if (def && current) {
      const fields: Array<[Field, number[], number[]]> = [
        ['green', current.greens, change.before.phases.map((phase) => phase.green)],
        ['minGreen', current.minGreens, change.before.phases.map((phase) => phase.minGreen)],
        ['maxGreen', current.maxGreens, change.before.phases.map((phase) => phase.maxGreen)],
      ];
      const mode = simServer.snapshot(junction.id)?.mode ?? 'actuated';
      for (const [field, now, was] of fields) {
        now.forEach((value, idx) => {
          if (value === was[idx]) return;
          rows.push({
            label: text(
              KEYS.row.timingPhase,
              `P${idx + 1} · ${phaseLabel(def.phases[idx], def.leg_names)} — ${field}`,
              {
                phase: `P${idx + 1}`,
                ...phaseParts(def.phases[idx], def.leg_names),
                field,
                limit: mode === 'ai' && field !== 'green' ? 'yes' : 'no',
              }
            ),
            before: secondsValue(value),
            after: secondsValue(was[idx]),
          });
        });
      }
      if (current.yellow !== change.before.yellow) {
        rows.push({
          label: text(KEYS.row.yellow, 'Yellow'),
          before: secondsValue(current.yellow),
          after: secondsValue(change.before.yellow),
        });
      }
      if (current.allred !== change.before.allred) {
        rows.push({
          label: text(KEYS.row.allred, 'All-red'),
          before: secondsValue(current.allred),
          after: secondsValue(change.before.allred),
        });
      }
    }
    if (rows.length === 0) {
      checks.push({
        level: 'bad',
        text: text(
          KEYS.check.nothingToUndo,
          `There is no timing change to undo at ${junction.code}.`,
          { code: junction.code }
        ),
      });
      return refusal();
    }

    checks.push({
      level: 'ok',
      text: text(KEYS.check.nextCycle, 'Takes effect from the start of the next cycle.'),
    });
    if (ctx.actor.role !== 'ADMIN') {
      checks.push({
        level: 'ok',
        text: text(KEYS.check.adminsNotified, 'The admins will be notified and can undo this.'),
      });
    }

    return {
      title: text(KEYS.title.timingUndo, `Undo the last timing change at ${junction.code}`, {
        code: junction.code,
      }),
      verb,
      junction: junction.code,
      rows,
      checks,
      undoable: false,
      doneNote: text(KEYS.done.recorded, 'Recorded in the audit log.'),
      fingerprint: fingerprint({ junction: junction.id, change: change.id }),
    };
  },

  async execute(ctx, params) {
    const junction = await junctionFor(ctx, params.code);
    if (!junction) throw new Error(`No junction "${params.code}" is available to you.`);

    const result = await undoLastTimingChange({
      actor: ctx.actor,
      junctionId: junction.id,
      via: 'assistant',
      ...(ctx.actionId ? { aiActionId: ctx.actionId } : {}),
      conversationId: ctx.conversationId,
    });
    if (!result.ok) throw new Error(result.reason);
    return { result: { junction: junction.code, undone: result.undone?.by ?? null } };
  },
};

export const TIMING_ACTIONS: ActionDefinition[] = [setTimingAction, respondAction, undoAction];
