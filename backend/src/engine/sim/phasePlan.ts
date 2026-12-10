/**
 * Phase plans for a junction, from its leg bearings and road width.
 *
 * Shared by the junction seed and by `rebuildPhases`, which re-plans the
 * existing junctions without re-reading OpenStreetMap.
 */

import { angularGap } from '../../lib/osm/links';
import { buildJunctionGeometry } from './junctionGeometry';

export type PlannedPhase = {
  name: string;
  short: string;
  dur: 'thru' | 'left';
  moves: [number, string][];
};

export /**
 * Builds a conflict-free phase plan: legs roughly opposite each other are
 * served together, through and right in one phase and left in another. Only
 * one approach group ever moves at a time, so no two movements can conflict.
 */
function buildPhases(legs: number[], names: string[], hw: number): PlannedPhase[] {
  const geometry = buildJunctionGeometry(legs, hw);

  // Single-lane approaches: split phasing. Through, left and right traffic share
  // the one lane, so serving them in different phases lets a turning vehicle at
  // the head block everything behind it for the whole green. One phase per
  // approach serving all its movements empties the lane, and because only one
  // approach moves at a time it is conflict-free by construction (FHWA Signal
  // Timing Manual: split phasing for shared lanes without turn bays). Measured
  // on all 28 Rajshahi junctions at half the default demand: 97-100% of
  // arrivals admitted, versus 23-100% (median 64%) with paired phases.
  if (geometry.lanes === 1) {
    return legs.map((_, i) => {
      const moves: [number, string][] = (['T', 'L', 'R'] as const)
        .filter((kind) => geometry.moves.some((m) => m.a === i && m.mv === kind))
        .map((kind) => [i, kind]);
      return { name: `${names[i]} ALL MOVEMENTS`, short: `${names[i]}·ALL`, dur: 'thru', moves };
    });
  }

  const remaining = legs.map((_, i) => i);
  const groups: number[][] = [];

  while (remaining.length > 0) {
    const first = remaining.shift()!;
    const group = [first];

    // Pair with the most nearly opposite leg rather than requiring a fixed
    // window. A five-way junction rarely has an exact opposite, and refusing to
    // pair leaves single-leg phases that starve their approach.
    let best = -1;
    let bestGap = 0;
    for (const candidate of remaining) {
      const gap = angularGap(legs[candidate], legs[first]);
      if (gap > bestGap && gap >= 120) {
        bestGap = gap;
        best = candidate;
      }
    }
    if (best >= 0) group.push(remaining.splice(remaining.indexOf(best), 1)[0]);
    groups.push(group);
  }

  const phases: PlannedPhase[] = [];
  for (const group of groups) {
    const label = group.map((i) => names[i]).join(' · ');
    const movesOf = (kind: 'T' | 'L' | 'R'): [number, string][] =>
      group.flatMap((i) =>
        geometry.moves.some((m) => m.a === i && m.mv === kind)
          ? [[i, kind] as [number, string]]
          : []
      );
    // Left-hand traffic: the kerb-side turn runs with the through movement, and
    // the right turn — which crosses oncoming traffic — is protected.
    phases.push({
      name: `${label} THROUGH + LEFT`,
      short: `${label}·T+L`,
      dur: 'thru',
      moves: [...movesOf('T'), ...movesOf('L')],
    });
    const right = movesOf('R');
    if (right.length > 0) {
      phases.push({ name: `${label} RIGHT`, short: `${label}·R`, dur: 'left', moves: right });
    }
  }
  return phases;
}
