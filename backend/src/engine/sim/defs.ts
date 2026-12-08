import type { JunctionDef as DbJunctionDef } from '../../models/junction.model';
import type { JunctionDef, JunctionType, Move, Phase } from './types';

const SHAPES: JunctionType[] = ['cross', 'round', 'y', 't', 'penta'];

function asType(shape: string): JunctionType {
  return SHAPES.includes(shape as JunctionType) ? (shape as JunctionType) : 'cross';
}

/**
 * Converts a stored `junction_def` row into the shape the simulation engine
 * expects. The database is the source of truth for geometry and phases, so a
 * junction is added or changed by editing data, never by editing code.
 */
export function toSimDef(row: DbJunctionDef): JunctionDef {
  const geometry = row.geometry as Record<string, number | boolean>;

  const phases: Phase[] = row.phases.map((phase) => ({
    name: phase.name,
    short: phase.short,
    dur: phase.dur,
    moves: phase.moves.map(([leg, move]) => [leg, move] as [number, Move]),
  }));

  return {
    id: row.id,
    code: row.code,
    name: row.name,
    shape: row.shape,
    type: asType(row.shape),
    legs: row.leg_angles,
    legNames: row.leg_names,
    legFull: row.leg_full,
    legLabel: row.leg_names,
    moveW: row.move_w as Record<Move, number>,
    phases,
    mapPos: row.map_pos,
    ...geometry,
  } as JunctionDef;
}
