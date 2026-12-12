import { PhaseDurationModel } from '../../models/phaseDuration.model';
import { PhaseTimingModel, type PhaseTiming } from '../../models/phaseTiming.model';
import { JunctionModel } from '../../models/junction.model';
import { DEFAULT_DURATIONS, type PhaseKind } from './constants';
import { toSimDef } from './defs';
import type { JunctionDef, TimingPlan } from './types';

/**
 * A junction's timing plan, read from the database.
 *
 * Every phase carries its own green and range in `phase_timing`; yellow,
 * all-red and the truck share stay per junction in `phase_durations`.
 */
export interface JunctionPlan extends TimingPlan {
  /** The rows the plan came from, in phase order. */
  timings: PhaseTiming[];
  truck: number;
}

/** The kinds of a junction's phases, in order. */
export async function junctionPhaseKinds(junctionId: string): Promise<PhaseKind[]> {
  const row = await JunctionModel.getById(junctionId);
  return (row?.phases ?? []).map((phase) => phase.dur as PhaseKind);
}

export async function readJunctionPlan(def: JunctionDef): Promise<JunctionPlan> {
  const [durations, timings] = await Promise.all([
    PhaseDurationModel.getByJunctionId(def.id),
    PhaseTimingModel.list(def.id),
  ]);

  const greenOf = (phaseIdx: number): number => {
    const kind = def.phases[phaseIdx]?.dur;
    const row = timings.find((entry) => entry.phase_idx === phaseIdx);
    if (row) return row.green;
    return kind === 'left' ? DEFAULT_DURATIONS.left : DEFAULT_DURATIONS.thru;
  };

  return {
    timings,
    greens: def.phases.map((_, idx) => greenOf(idx)),
    minGreens: def.phases.map(
      (_, idx) => timings.find((row) => row.phase_idx === idx)?.min_green ?? 5
    ),
    maxGreens: def.phases.map(
      (_, idx) => timings.find((row) => row.phase_idx === idx)?.max_green ?? 60
    ),
    aiMin: def.phases.map(
      (_, idx) => timings.find((row) => row.phase_idx === idx)?.ai_min_green ?? null
    ),
    aiMax: def.phases.map(
      (_, idx) => timings.find((row) => row.phase_idx === idx)?.ai_max_green ?? null
    ),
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
