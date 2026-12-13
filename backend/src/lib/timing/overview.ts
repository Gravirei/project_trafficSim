import pool from '../../config/db';
import type { PhaseKind } from '../../engine/sim/constants';
import { simServer } from '../../engine/simServer';
import { JunctionModel, type JunctionDef } from '../../models/junction.model';
import { InboxModel } from '../../models/inbox.model';
import { PhaseTimingModel, type PhaseTiming } from '../../models/phaseTiming.model';
import type { Role } from '../../models/user.model';
import { viewerFor } from '../inbox/viewer';
import { CAPACITY_WAIT, estimate, type PlanValues } from './estimate';
import { suggestFor, type Suggestion } from './suggest';

/**
 * Every junction a reader may see, with the load its plan carries.
 *
 * A list page wants one call rather than three per junction. The loads come
 * from the flows `/:id/timing/suggest` measures and the Webster estimate the
 * desk shows, so a card, the desk and a suggestion describe the same traffic.
 * Nothing here runs the simulator.
 */

export interface TimingOverviewLeg {
  name: string;
  /** Compass angle the leg leaves the junction at. */
  angle: number;
}

export interface TimingOverviewPhase {
  idx: number;
  name: string;
  kind: PhaseKind;
  /** The legs this phase serves. */
  legs: number[];
  /** Which approach each movement uses, so the console can name the phase. */
  moves: Array<[number, string]>;
  green: number;
  /** Vehicles arriving divided by what the green can serve, busiest movement. */
  load: number;
}

export interface TimingOverviewRow {
  id: string;
  code: string;
  name: string;
  zone: string;
  mode: string;
  /** Lanes a movement gets here: a two-lane junction draws a bigger centre. */
  lanes: number;
  legs: TimingOverviewLeg[];
  phases: TimingOverviewPhase[];
  yellow: number;
  allred: number;
  /** The fixed cycle these greens make, in seconds. */
  cycle: number;
  busiest: { idx: number; load: number };
  /** Seconds, or null past three minutes, where the estimate says nothing. */
  estWait: number | null;
  /** When the plan was last saved, as the desk shows it. */
  updatedAt: string | null;
  flags: {
    nearCapacity: boolean;
    /** The AI is waiting to widen a limit here. */
    aiRequest: boolean;
    /** The last timing change at this junction, from any source. */
    changedAt: string | null;
    /** An administrator has not yet read a maintainer's change here. */
    changedBy: { name: string } | null;
  };
  canEdit: boolean;
}

async function zoneOf(ids: string[]): Promise<Map<string, string>> {
  const rows = await pool.query<{ junction_id: string; zone: string }>(
    `SELECT js.junction_id, s.name AS zone
       FROM junction_subsystem js
       JOIN subsystems s ON s.id = js.subsystem_id
      WHERE js.junction_id = ANY($1::text[])`,
    [ids]
  );
  return new Map(rows.rows.map((row) => [row.junction_id, row.zone]));
}

/** Junctions with an open request to widen a limit, as the desk would show it. */
async function widenRequests(ids: string[]): Promise<Set<string>> {
  const rows = await pool.query<{ key: string; action: { phases?: unknown } }>(
    `SELECT key, action FROM suggestion
      WHERE status = 'pending' AND key LIKE 'widen:%' AND junction_ids && $1::text[]`,
    [ids]
  );
  const junctions = new Set<string>();
  for (const row of rows.rows) {
    const junctionId = row.key.split(':')[1];
    if (!junctionId || !row.key.startsWith(`widen:${junctionId}:`)) continue;
    const phases = Array.isArray(row.action?.phases) ? row.action.phases : [];
    const phase = phases[0] as { idx?: unknown; maxGreen?: unknown } | undefined;
    if (typeof phase?.idx !== 'number' || typeof phase.maxGreen !== 'number') continue;
    junctions.add(junctionId);
  }
  return junctions;
}

/** The newest timing change at each junction, whoever made it. */
async function lastChanges(ids: string[]): Promise<Map<string, string>> {
  const rows = await pool.query<{ junction_id: string; at: Date }>(
    `SELECT DISTINCT ON (junction_id) junction_id, created_at AS at
       FROM audit_log
      WHERE action = 'command.setTiming' AND junction_id = ANY($1::text[])
      ORDER BY junction_id, created_at DESC`,
    [ids]
  );
  return new Map(rows.rows.map((row) => [row.junction_id, row.at.toISOString()]));
}

/** The maintainer changes an administrator has not read yet, newest first. */
async function unseenChanges(
  ids: string[],
  userId: number
): Promise<Map<string, { name: string }>> {
  const [rows, read] = await Promise.all([
    pool.query<{
      id: string;
      junction_ids: string[];
      steps: { actor?: string; previous?: unknown } | null;
    }>(
      `SELECT id, junction_ids, steps FROM incident
        WHERE kind = 'timing_changed' AND status = 'open' AND junction_ids && $1::text[]
        ORDER BY opened_at DESC`,
      [ids]
    ),
    InboxModel.readSet(userId),
  ]);

  const changes = new Map<string, { name: string }>();
  for (const row of rows.rows) {
    if (!row.steps?.previous || !row.steps.actor || read.has(`incident:${row.id}`)) continue;
    for (const id of row.junction_ids) {
      if (!changes.has(id)) changes.set(id, { name: row.steps.actor });
    }
  }
  return changes;
}

/**
 * The plan the desk shows: the one about to run, or the one in force, with the
 * saved rows behind it for a junction the simulator has not loaded.
 */
function planValues(def: JunctionDef, saved: PhaseTiming[]): PlanValues {
  const current = simServer.stagedPlan(def.id) ?? simServer.plan(def.id);
  return {
    yellow: current?.yellow ?? 3,
    allred: current?.allred ?? 2,
    greens: def.phases.map((_, idx) => current?.greens[idx] ?? saved[idx]?.green ?? 0),
    minGreens: def.phases.map((_, idx) => current?.minGreens[idx] ?? saved[idx]?.min_green ?? 5),
    maxGreens: def.phases.map((_, idx) => current?.maxGreens[idx] ?? saved[idx]?.max_green ?? 60),
  };
}

/**
 * Flows move slowly, and a junction with no live arrivals reads a week of
 * history to find them — about a third of a second each on a full database. A
 * page that comes back to the list within a few seconds is served from here.
 */
const FLOW_TTL_MS = 5_000;
const flows = new Map<string, { at: number; measured: Suggestion }>();

/** Forget the measured flows, so the next list reads them again. */
export function clearOverviewFlows(): void {
  flows.clear();
}

async function flowsFor(def: JunctionDef): Promise<Suggestion> {
  const held = flows.get(def.id);
  if (held && Date.now() - held.at < FLOW_TTL_MS) return held.measured;
  const measured = await suggestFor(def);
  flows.set(def.id, { at: Date.now(), measured });
  return measured;
}

export async function timingOverview(user: {
  id: number;
  role: Role;
}): Promise<TimingOverviewRow[]> {
  const viewer = await viewerFor(user);
  const scope = viewer.junctionIds;
  const admin = viewer.role === 'ADMIN';
  const defs = (await JunctionModel.getAll()).sort((a, b) => a.code.localeCompare(b.code));
  const visible = scope === null ? defs : defs.filter((def) => scope.includes(def.id));
  if (visible.length === 0) return [];

  const ids = visible.map((def) => def.id);
  const [zones, timings, widen, changes, unseen] = await Promise.all([
    zoneOf(ids),
    PhaseTimingModel.listAll(),
    widenRequests(ids),
    lastChanges(ids),
    admin ? unseenChanges(ids, viewer.id) : Promise.resolve(new Map<string, { name: string }>()),
  ]);

  const savedByJunction = new Map<string, PhaseTiming[]>();
  for (const row of timings) {
    const rows = savedByJunction.get(row.junction_id) ?? [];
    rows.push(row);
    savedByJunction.set(row.junction_id, rows);
  }

  return Promise.all(
    visible.map(async (def) => {
      const measured = await flowsFor(def);
      const saved = savedByJunction.get(def.id) ?? [];
      const plan = planValues(def, saved);
      const figures = estimate(
        plan,
        measured.phases.map((phase) => phase.moves)
      );
      // Every movement that is not a lone right turn gets the junction's lanes.
      const lanes = Math.max(
        1,
        ...measured.phases.flatMap((phase) => phase.moves.map((move) => move.lanes))
      );
      const updatedAt = saved.reduce<Date | null>(
        (newest, row) => (!newest || row.updated_at > newest ? row.updated_at : newest),
        null
      );

      return {
        id: def.id,
        code: def.code,
        name: def.name,
        zone: zones.get(def.id) ?? '',
        mode: simServer.mode(def.id) ?? 'actuated',
        lanes,
        legs: def.leg_names.map((name, idx) => ({ name, angle: def.leg_angles[idx] ?? 0 })),
        phases: def.phases.map((phase, idx) => ({
          idx,
          name: phase.name,
          kind: phase.dur,
          legs: [...new Set(phase.moves.map(([leg]) => leg))],
          moves: phase.moves,
          green: plan.greens[idx],
          load: figures.phases[idx]?.load ?? 0,
        })),
        yellow: plan.yellow,
        allred: plan.allred,
        cycle: figures.cycle,
        busiest: { idx: figures.worst.idx, load: figures.worst.load },
        estWait:
          figures.wait === Infinity || figures.wait > CAPACITY_WAIT
            ? null
            : Math.round(figures.wait),
        updatedAt: updatedAt?.toISOString() ?? null,
        flags: {
          nearCapacity: figures.worst.load >= 0.9,
          aiRequest: widen.has(def.id),
          changedAt: changes.get(def.id) ?? null,
          changedBy: unseen.get(def.id) ?? null,
        },
        // Every row is already inside the reader's zones, so the permission is the rest of it.
        canEdit: admin || viewer.permissions.includes('timing'),
      };
    })
  );
}
