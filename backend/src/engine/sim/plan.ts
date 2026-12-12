import { PhaseDurationModel } from '../../models/phaseDuration.model';
import { PhaseTimingModel, type PhaseTiming } from '../../models/phaseTiming.model';
import { JunctionModel } from '../../models/junction.model';
import { DEFAULT_DURATIONS, type PhaseKind } from './constants';
import { toSimDef } from './defs';
import type { JunctionDef } from './types';

/**
 * A junction's timing plan, read from the database.
 *
 * Every phase carries its own green and range in `phase_timing`; yellow,
 * all-red and the truck share stay per junction in `phase_durations`. The
 * engine still takes one through and one left green, so those two are taken
 * from the phases of that kind — which is exact while every phase of a kind
 * shares a green, and is what the per-phase controller replaces.
 */
export interface JunctionPlan {
  timings: PhaseTiming[];
  thru: number;
  left: number;
  yellow: number;
  allred: number;
  truck: number;
}

export async function readJunctionPlan(def: JunctionDef): Promise<JunctionPlan> {
  const [durations, timings] = await Promise.all([
    PhaseDurationModel.getByJunctionId(def.id),
    PhaseTimingModel.list(def.id),
  ]);

  const kindOf = (phaseIdx: number): PhaseKind | undefined =>
    def.phases[phaseIdx]?.dur as PhaseKind | undefined;
  const greenOf = (kind: PhaseKind): number | undefined =>
    timings.find((row) => kindOf(row.phase_idx) === kind)?.green;

  return {
    timings,
    thru: greenOf('thru') ?? DEFAULT_DURATIONS.thru,
    left: greenOf('left') ?? DEFAULT_DURATIONS.left,
    yellow: durations?.yellow ?? DEFAULT_DURATIONS.yellow,
    allred: durations?.allred ?? DEFAULT_DURATIONS.allred,
    // The column is a 0-1 fraction; the engine works in percent.
    truck: (durations?.truck_share ?? DEFAULT_DURATIONS.truck / 100) * 100,
  };
}

/** The same plan, for a caller that knows only the junction id. */
export async function readJunctionPlanById(junctionId: string): Promise<JunctionPlan> {
  const row = await JunctionModel.getById(junctionId);
  if (!row) throw new Error(`junction not found: ${junctionId}`);
  return readJunctionPlan(toSimDef(row));
}
