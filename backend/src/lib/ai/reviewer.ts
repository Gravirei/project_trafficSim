import { AiModel } from '../../models/ai.model';
import { chat, estimateCostUsd, ProviderError } from './provider';
import { validateProposal, type AiProposal } from './safety';
import { logger } from '../../config/logger';
import type { ControllerAdapter } from '../../engine/controllerAdapter';
import type { SimState } from '../../engine/sim/types';

export interface ReviewOutcome {
  junctionId: string;
  accepted: boolean;
  reason?: string;
  proposal?: AiProposal;
  costUsd: number;
}

const SYSTEM_PROMPT = `You tune the parameters of a traffic signal controller.
You do NOT choose individual phases and you cannot add movements.

Reply with a JSON object and nothing else. Every field is optional:
  thru           seconds of green for a through phase
  left           seconds of green for a left-turn phase
  minGreen       shortest green the controller may give
  maxGreen       longest green the controller may give
  preferredPhase index of the phase to favour next
  reasoning      one or two sentences an operator can read and challenge

Only suggest a change the data justifies. If nothing needs changing, reply
with an empty object.`;

/** The state the model is shown. Also stored, so a decision can be replayed. */
export function buildInputState(S: SimState): Record<string, unknown> {
  const queues = S.J.legs.map(
    (_, leg) => S.vehs.filter((v) => v.path.legA === leg && v.s < v.path.stopS).length
  );
  return {
    junction: { id: S.J.id, code: S.J.code, name: S.J.name, legs: S.J.legs.length },
    mode: S.ctl.mode,
    phase: S.ctl.phase,
    interval: S.ctl.interval,
    queuesByApproach: queues,
    totalQueue: queues.reduce((a, b) => a + b, 0),
    served: S.stats.served,
    avgWait: S.stats.served > 0 ? Math.round((S.stats.waitSum / S.stats.served) * 10) / 10 : 0,
    maxWait: Math.round(S.stats.waitMax * 10) / 10,
    timing: { thru: S.G.thru, left: S.G.left, yellow: S.G.yellow, allred: S.G.allred },
    phases: S.J.phases.map((p, i) => ({ index: i, name: p.name, kind: p.dur })),
  };
}

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    // Some providers wrap JSON in a fenced block despite the response format.
    const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fenced) {
      try {
        return JSON.parse(fenced[1]);
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * One review of one junction.
 *
 * Every path either applies a validated proposal or leaves the controller
 * exactly as it was. Nothing the model says reaches the simulation without
 * passing `validateProposal`.
 */
export async function reviewJunction(
  S: SimState,
  adapter: ControllerAdapter
): Promise<ReviewOutcome> {
  const junctionId = S.J.id;
  const inputState = buildInputState(S);

  const config = await AiModel.getConfig();
  if (!config?.enabled || !config.api_key) {
    return { junctionId, accepted: false, reason: 'AI layer disabled', costUsd: 0 };
  }

  const spend = await AiModel.spendToday();
  if (Number(spend.spent_usd) >= Number(config.daily_cap_usd)) {
    await AiModel.recordDecision({
      junctionId,
      inputState,
      proposed: null,
      applied: null,
      accepted: false,
      rejectReason: 'daily spend cap reached',
      costUsd: 0,
    });
    return { junctionId, accepted: false, reason: 'daily spend cap reached', costUsd: 0 };
  }

  let content: string;
  let promptTokens = 0;
  let outputTokens = 0;
  let latencyMs = 0;

  try {
    const response = await chat({
      baseUrl: config.base_url,
      apiKey: config.api_key,
      model: config.model,
      system: SYSTEM_PROMPT,
      user: JSON.stringify(inputState),
    });
    content = response.content;
    promptTokens = response.promptTokens;
    outputTokens = response.outputTokens;
    latencyMs = response.latencyMs;
  } catch (err) {
    const reason = err instanceof ProviderError ? `${err.kind}: ${err.message}` : 'provider error';
    await AiModel.recordDecision({
      junctionId,
      inputState,
      proposed: null,
      applied: null,
      accepted: false,
      rejectReason: reason,
      costUsd: 0,
    });
    logger.warn({ junctionId, reason }, 'AI review failed; controller keeps its parameters');
    return { junctionId, accepted: false, reason, costUsd: 0 };
  }

  const costUsd = estimateCostUsd(config.model, promptTokens, outputTokens);
  const parsed = parseJson(content);

  if (parsed === null) {
    await AiModel.recordDecision({
      junctionId,
      inputState,
      proposed: content.slice(0, 2000),
      applied: null,
      accepted: false,
      rejectReason: 'malformed: response was not JSON',
      reasoning: null,
      promptTokens,
      outputTokens,
      costUsd,
      latencyMs,
    });
    return { junctionId, accepted: false, reason: 'malformed response', costUsd };
  }

  const validation = validateProposal(parsed, S.J);
  if (!validation.ok) {
    await AiModel.recordDecision({
      junctionId,
      inputState,
      proposed: parsed,
      applied: null,
      accepted: false,
      rejectReason: `rejected: ${validation.reason}`,
      reasoning:
        typeof (parsed as { reasoning?: unknown }).reasoning === 'string'
          ? String((parsed as { reasoning: string }).reasoning).slice(0, 2000)
          : null,
      promptTokens,
      outputTokens,
      costUsd,
      latencyMs,
    });
    return { junctionId, accepted: false, reason: validation.reason, costUsd };
  }

  const proposal = validation.value;
  const applied: AiProposal = {};

  // Timing changes go through the controller contract like every other caller,
  // so a real controller would receive them as protocol messages.
  const timing: Record<string, number> = {};
  if (proposal.thru !== undefined) timing.thru = proposal.thru;
  if (proposal.left !== undefined) timing.left = proposal.left;
  if (Object.keys(timing).length > 0) {
    const result = adapter.setTimings(timing);
    if (!result.ok) {
      return { junctionId, accepted: false, reason: result.reason, costUsd };
    }
    applied.thru = proposal.thru;
    applied.left = proposal.left;
  }

  // The green bounds are a controller-wide safety property, not a protocol
  // message, so they are applied to the controller itself.
  if (proposal.minGreen !== undefined) {
    S.G.minGreen = proposal.minGreen;
    applied.minGreen = proposal.minGreen;
  }
  if (proposal.maxGreen !== undefined) {
    S.G.maxGreen = proposal.maxGreen;
    applied.maxGreen = proposal.maxGreen;
  }
  if (proposal.preferredPhase !== undefined) {
    // A bounded weight on that phase's green (see CONTROL.preferWeight). The
    // ring order is untouched, so a preference can never starve another phase.
    S.G.preferredPhase = proposal.preferredPhase;
    applied.preferredPhase = proposal.preferredPhase;
  }

  await AiModel.recordDecision({
    junctionId,
    inputState,
    proposed: proposal,
    applied,
    accepted: true,
    reasoning: proposal.reasoning ?? null,
    promptTokens,
    outputTokens,
    costUsd,
    latencyMs,
  });

  return { junctionId, accepted: true, proposal, costUsd };
}
