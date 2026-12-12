import pool from '../../config/db';
import { buildJunctionGeometry } from '../../engine/sim/junctionGeometry';
import { simServer } from '../../engine/simServer';
import { TIMING_LIMITS, type PhaseKind } from '../../engine/sim/constants';
import type { JunctionDef } from '../../models/junction.model';

/**
 * Suggested greens from measured traffic, by Webster's method.
 *
 * The cycle is long enough for the busiest flows — C₀ = (1.5L + 5)/(1 − Y),
 * held between 40 and 120 s — and the green each phase gets is its share of
 * that cycle in proportion to its own critical flow ratio, clamped to the
 * limits for its kind. This is the demo's `suggestFromTraffic`, with the
 * junction's own numbers.
 */

/** Vehicles per second one lane discharges at saturation. */
const SAT = 0.8;
/** How much of a leg's traffic a through phase carries where right turns run separately. */
const TURN_SHARE = 0.2;
const THROUGH_SHARE = 0.8;
/** Days of history the fallback flow is measured over. */
export const FLOW_DAYS = 7;

export interface PhaseMove {
  /** The leg the traffic arrives on. */
  leg: number;
  /** Vehicles per hour this phase takes from that leg. */
  flow: number;
  /** Lanes the phase has for it; a right turn that runs on its own has one. */
  lanes: number;
}

export interface PhaseFlow {
  idx: number;
  name: string;
  kind: PhaseKind;
  /** Vehicles per hour on the busiest movement this phase serves. */
  flow: number;
  lanes: number;
  /** Every leg the phase serves, so the console estimates with the same numbers. */
  moves: PhaseMove[];
}

/** Where the flow came from, so the console can say what it is showing. */
export type FlowSource = 'controller' | 'history';

export interface Suggestion {
  greens: number[];
  cycle: number;
  source: FlowSource;
  days: number;
  phases: PhaseFlow[];
  /** Vehicles per hour arriving on each leg, before any phase takes its share. */
  legs: number[];
}

/** Vehicles per hour arriving on each leg. */
async function legFlows(junction: JunctionDef): Promise<{ flows: number[]; source: FlowSource }> {
  const live = simServer.arrivalRates(junction.id);
  if (live && live.some((rate) => rate > 0)) {
    return { flows: live.map((rate) => rate * 3600), source: 'controller' };
  }

  // Nothing measured live: the last week of served vehicles, split evenly.
  const rows = await pool.query<{ served: string }>(
    `SELECT COALESCE(SUM(served_delta), 0)::text AS served
       FROM metrics_snapshots
      WHERE junction_id = $1 AND recorded_at >= NOW() - ($2 || ' days')::interval`,
    [junction.id, String(FLOW_DAYS)]
  );
  const perHour = Number(rows.rows[0]?.served ?? 0) / (FLOW_DAYS * 24);
  return {
    flows: Array.from({ length: junction.legs }, () => perHour / Math.max(1, junction.legs)),
    source: 'history',
  };
}

/**
 * The movements each phase serves, with the traffic and lanes behind them.
 *
 * A leg's traffic is shared between the phases that serve it. Where the right
 * turns of a leg run in a phase of their own they take a fifth of the leg, and
 * the phase that does not serve them takes the rest. A phase that serves a
 * leg's right turns too carries all of it.
 */
export function phaseFlows(junction: JunctionDef, legFlow: number[]): PhaseFlow[] {
  const lanes = buildJunctionGeometry(
    junction.leg_angles,
    Number(junction.geometry.hw ?? 34)
  ).lanes;
  const rightTurnLegs = new Set<number>();
  for (const phase of junction.phases) {
    for (const [leg, move] of phase.moves) if (move === 'R') rightTurnLegs.add(leg);
  }

  return junction.phases.map((phase, idx) => {
    const served = new Map<number, { right: boolean; other: boolean }>();
    for (const [leg, move] of phase.moves) {
      const entry = served.get(leg) ?? { right: false, other: false };
      if (move === 'R') entry.right = true;
      else entry.other = true;
      served.set(leg, entry);
    }

    const moves: PhaseMove[] = [...served].map(([leg, { right, other }]) => {
      const alone = right && !other;
      const share = alone ? TURN_SHARE : right || !rightTurnLegs.has(leg) ? 1 : THROUGH_SHARE;
      return { leg, flow: Math.round((legFlow[leg] ?? 0) * share), lanes: alone ? 1 : lanes };
    });

    let worst: PhaseMove = { leg: 0, flow: 0, lanes };
    for (const move of moves) {
      if (move.flow / move.lanes > worst.flow / worst.lanes) worst = move;
    }
    return { idx, name: phase.name, kind: phase.dur, flow: worst.flow, lanes: worst.lanes, moves };
  });
}

/** Webster's cycle for these flows, and the green each phase gets in it. */
export function suggestGreens(
  phases: PhaseFlow[],
  clearance: { yellow: number; allred: number }
): { greens: number[]; cycle: number } {
  const y = phases.map((phase) => phase.flow / (phase.lanes * SAT * 3600));
  const Y = y.reduce((a, b) => a + b, 0);
  const n = phases.length;
  if (n === 0 || Y <= 0) return { greens: phases.map(() => 0), cycle: 0 };

  const lost = n * (clearance.allred + 2);
  const cycle = Y >= 0.9 ? 120 : Math.min(120, Math.max(40, (1.5 * lost + 5) / (1 - Y)));
  const greenTime = cycle - n * (clearance.yellow + clearance.allred);

  return {
    cycle: Math.round(cycle),
    greens: phases.map((phase, idx) => {
      const { min, max } = TIMING_LIMITS[phase.kind];
      return Math.min(max, Math.max(min, Math.round((greenTime * y[idx]) / Y)));
    }),
  };
}

/** The suggestion for one junction, from whichever flow is available. */
export async function suggestFor(junction: JunctionDef): Promise<Suggestion> {
  const { flows, source } = await legFlows(junction);
  const phases = phaseFlows(junction, flows);
  const plan = simServer.plan(junction.id);
  const clearance = { yellow: plan?.yellow ?? 3, allred: plan?.allred ?? 2 };
  const { greens, cycle } = suggestGreens(phases, clearance);
  return { greens, cycle, source, days: FLOW_DAYS, phases, legs: flows.map(Math.round) };
}
