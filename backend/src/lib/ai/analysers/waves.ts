/**
 * Green waves: corridors, offsets and the plan a suggestion carries.
 *
 * A corridor is a chain of three or more junctions joined by links that carry
 * the same road name. The offsets are the times at which each junction's
 * corridor phase should start so a vehicle leaving the first junction at the
 * progression speed reaches every following one as its green begins.
 *
 * Nothing here changes a signal. Applying offsets needs coordinated control in
 * the controller, which this build does not have; the analysis exists so the
 * plan can be read, drawn and challenged.
 */

import type { I18nText } from '../../i18n/text';
import { phaseText } from '../../i18n/phase';

export interface CorridorLink {
  aId: string;
  bId: string;
  aLeg: number;
  bLeg: number;
  road: string;
  lengthM: number;
}

export interface Corridor {
  road: string;
  /** Junctions in the direction of travel. */
  junctionIds: string[];
  /** The leg each junction is entered by, in the same order. */
  arrivalLegs: number[];
  /** Link lengths between consecutive junctions, in metres. */
  lengths: number[];
  totalLengthM: number;
}

export interface JunctionPhase {
  name: string;
  dur: 'thru' | 'left';
  moves: Array<[number, string]>;
}

export interface WaveJunction {
  junctionId: string;
  code: string;
  /** The phase that serves the corridor's through movement. */
  phaseIndex: number;
  /** The stored English name, for the model and the audit log. */
  phaseName: string;
  /** The phase as the console renders it, with the parts the label is built from. */
  phaseI18n: I18nText;
  /** Seconds after the first junction's green that this one should start. */
  offsetS: number;
  /** How long that phase's green runs. */
  greenS: number;
  /** Distance from the first junction, in metres. */
  distanceM: number;
}

export interface WavePlan {
  road: string;
  speedKmh: number;
  cycleS: number;
  junctions: WaveJunction[];
}

/** A corridor needs at least this many junctions for a wave to mean anything. */
const MIN_JUNCTIONS = 3;
/** The progression speed a corridor is planned for. */
export const DEFAULT_SPEED_KMH = 30;
/** The common cycle a corridor is planned around. */
export const DEFAULT_CYCLE_S = 90;

/**
 * The corridors in a link table: chains of adjacent junctions on one road.
 *
 * A link only counts when it joins two junctions and names its road; a stub
 * leaving a junction and reaching no other is not part of a chain.
 */
export function findCorridors(links: CorridorLink[]): Corridor[] {
  const usable = links.filter((link) => link.bId && link.road.trim() !== '' && link.lengthM > 0);
  const byRoad = new Map<string, CorridorLink[]>();
  for (const link of usable) {
    const list = byRoad.get(link.road) ?? [];
    list.push(link);
    byRoad.set(link.road, list);
  }

  const corridors: Corridor[] = [];
  for (const [road, roadLinks] of byRoad) {
    // Walk every link in both directions and keep the longest simple chain
    // that starts there; a road with a branch is rare, and a chain that
    // revisits a junction is not a corridor.
    const adjacency = new Map<
      string,
      Array<{ to: string; link: CorridorLink; forward: boolean }>
    >();
    for (const link of roadLinks) {
      const a = adjacency.get(link.aId) ?? [];
      a.push({ to: link.bId, link, forward: true });
      adjacency.set(link.aId, a);
      const b = adjacency.get(link.bId) ?? [];
      b.push({ to: link.aId, link, forward: false });
      adjacency.set(link.bId, b);
    }

    const seen = new Set<string>();
    const walk = (from: string, visited: string[], legs: number[], lengths: number[]): void => {
      if (visited.length >= MIN_JUNCTIONS) {
        const key = visited.join('>');
        if (!seen.has(key)) {
          seen.add(key);
          corridors.push({
            road,
            junctionIds: [...visited],
            arrivalLegs: [...legs],
            lengths: [...lengths],
            totalLengthM: lengths.reduce((sum, length) => sum + length, 0),
          });
        }
      }
      for (const edge of adjacency.get(from) ?? []) {
        if (visited.includes(edge.to)) continue;
        visited.push(edge.to);
        legs.push(edge.forward ? edge.link.bLeg : edge.link.aLeg);
        lengths.push(edge.link.lengthM);
        walk(edge.to, visited, legs, lengths);
        visited.pop();
        legs.pop();
        lengths.pop();
      }
    };

    for (const start of adjacency.keys()) walk(start, [start], [0], []);
  }

  // The same chain found from both ends is one corridor; keep the longer, and
  // order the result so the same network always produces the same list.
  const unique = new Map<string, Corridor>();
  for (const corridor of corridors) {
    const key = [...corridor.junctionIds].sort().join('|');
    const existing = unique.get(key);
    if (!existing || corridor.totalLengthM > existing.totalLengthM) unique.set(key, corridor);
  }
  return [...unique.values()].sort((a, b) => b.totalLengthM - a.totalLengthM);
}

/** The phase that serves the through movement on a leg, if the junction has one. */
export function corridorPhase(
  phases: JunctionPhase[],
  leg: number
): { index: number; phase: JunctionPhase } | null {
  const index = phases.findIndex(
    (phase) =>
      phase.moves.some(([moveLeg, move]) => moveLeg === leg && move === 'T') ||
      phase.moves.some(([moveLeg, move]) => moveLeg === leg && move === '*')
  );
  return index === -1 ? null : { index, phase: phases[index] };
}

/**
 * Offsets for a progression speed and a common cycle.
 *
 * The first junction starts at zero; each following one starts as long after
 * it as the vehicle needs to cover the link between them.
 */
export function planWave(
  corridor: Corridor,
  junctions: Array<{
    junctionId: string;
    code: string;
    phases: JunctionPhase[];
    /** The leg codes, so a phase can be named by the approaches it serves. */
    legNames: string[];
    /** Fixed-mode green per phase, in phase order. */
    greens: number[];
  }>,
  opts: { speedKmh?: number; cycleS?: number } = {}
): WavePlan | null {
  const speedKmh = opts.speedKmh ?? DEFAULT_SPEED_KMH;
  const cycleS = opts.cycleS ?? DEFAULT_CYCLE_S;
  const speedMs = speedKmh / 3.6;

  const planned: WaveJunction[] = [];
  let distance = 0;

  for (let i = 0; i < corridor.junctionIds.length; i++) {
    const junctionId = corridor.junctionIds[i];
    const junction = junctions.find((entry) => entry.junctionId === junctionId);
    if (!junction) return null;

    if (i > 0) distance += corridor.lengths[i - 1];

    // The first junction has no arrival leg: the wave starts on its first phase
    // that serves a through movement.
    const leg = i === 0 ? firstThroughLeg(junction.phases) : corridor.arrivalLegs[i];
    const found = leg === null ? null : corridorPhase(junction.phases, leg);
    if (!found) return null;

    planned.push({
      junctionId,
      code: junction.code,
      phaseIndex: found.index,
      phaseName: found.phase.name,
      phaseI18n: phaseText(found.phase, junction.legNames),
      offsetS: round(distance / speedMs, 1),
      greenS: junction.greens[found.index],
      distanceM: distance,
    });
  }

  return { road: corridor.road, speedKmh, cycleS, junctions: planned };
}

function firstThroughLeg(phases: JunctionPhase[]): number | null {
  for (const phase of phases) {
    const through = phase.moves.find(([, move]) => move === 'T' || move === '*');
    if (through) return through[0];
  }
  return null;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** What the suggestion's action carries, and what the diagram is drawn from. */
export function waveAction(plan: WavePlan, corridor: Corridor): Record<string, unknown> {
  return {
    wave: {
      road: plan.road,
      speedKmh: plan.speedKmh,
      cycleS: plan.cycleS,
      lengths: corridor.lengths,
      junctions: plan.junctions.map((junction) => ({
        junctionId: junction.junctionId,
        code: junction.code,
        phaseIndex: junction.phaseIndex,
        phaseName: junction.phaseName,
        phaseI18n: junction.phaseI18n,
        offsetS: junction.offsetS,
        greenS: junction.greenS,
        distanceM: junction.distanceM,
      })),
    },
  };
}
