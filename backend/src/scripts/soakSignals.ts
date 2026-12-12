/**
 * Soak test of the signal controller on the real junctions in the database.
 *
 * Runs the simulator (arrivals, vehicles and controller together) for every
 * junction and checks the properties the controller must never break:
 * yellow and all-red between greens, no call waiting beyond the ring's bound,
 * the starvation watchdog never needed, no vehicle stranded in the box. It
 * also reports how much of the arriving traffic each junction admits.
 *
 *   npm run sim:soak --workspace=backend
 *   SECS=3600 SCALES=1,1.5,2 MODE=actuated npm run sim:soak --workspace=backend
 *
 * Exit code 1 if any safety property fails.
 */
import pool from '../config/db';
import { maxWait } from '../engine/sim/controller';
import { DEFAULT_DURATIONS } from '../engine/sim/constants';
import { toSimDef } from '../engine/sim/defs';
import { createSimState } from '../engine/sim/state';
import { step } from '../engine/sim/step';
import type { JunctionDef as DbJunctionDef } from '../models/junction.model';
import type { Mode, SimState } from '../engine/sim/types';

const SECS = Number(process.env.SECS ?? 1800);
const SCALES = (process.env.SCALES ?? '1,1.5').split(',').map(Number);
const MODE = (process.env.MODE ?? 'actuated') as Mode;
const DT = 1 / 30;

/** A report on stdout; this is a command-line tool, not server logging. */
const print = (line: string): void => {
  process.stdout.write(line + '\n');
};

interface Result {
  code: string;
  admitted: number;
  maxCallWait: number;
  bound: number;
  peakQueue: number;
  clearanceViolations: number;
  stuckInBox: number;
  watchdogTrips: number;
}

function soak(code: string, S: SimState): Result {
  let lastGreen = S.ctl.interval === 'G' ? S.ctl.phase : -1;
  let sawY = false;
  let sawR = false;
  let clearanceViolations = 0;
  let maxCallWait = 0;
  let peakQueue = 0;
  const firstId = S.vid;
  for (let t = 0; t < SECS; t += DT) {
    step(S, DT);
    const ctl = S.ctl;
    if (ctl.interval === 'Y') sawY = true;
    if (ctl.interval === 'R') sawR = true;
    if (ctl.interval === 'G') {
      if (ctl.phase !== lastGreen && lastGreen !== -1 && !(sawY && sawR)) clearanceViolations++;
      lastGreen = ctl.phase;
      sawY = false;
      sawR = false;
    }
    for (const since of ctl.callSince) {
      if (since !== null) maxCallWait = Math.max(maxCallWait, S.simT - since);
    }
    const queued =
      S.vehs.filter((v) => v.s < v.path.stopS).length + S.pending.reduce((a, b) => a + b, 0);
    peakQueue = Math.max(peakQueue, queued);
  }
  const entered = S.vid - firstId;
  const waiting = S.pending.reduce((a, b) => a + b, 0);
  return {
    code,
    admitted: entered / Math.max(1, entered + waiting),
    maxCallWait,
    bound: maxWait(S),
    peakQueue,
    clearanceViolations,
    stuckInBox: S.vehs.filter((v) => v.s > v.path.stopS && v.s < v.path.clearS && v.stall > 20)
      .length,
    watchdogTrips: S.ctl.watchdogTrips,
  };
}

async function main(): Promise<void> {
  const { rows } = await pool.query<DbJunctionDef>('SELECT * FROM junction_def ORDER BY code');
  let failed = false;
  for (const scale of SCALES) {
    const results = rows.map((row) => {
      const S = createSimState(toSimDef(row), {
        yellow: DEFAULT_DURATIONS.yellow,
        allred: DEFAULT_DURATIONS.allred,
        truck: DEFAULT_DURATIONS.truck,
        demand: [],
        seed: 11,
      });
      S.ctl.mode = MODE;
      S.G.demand = S.G.demand.map((d) => d * scale);
      return soak(row.code, S);
    });
    const unsafe = results.filter(
      (r) =>
        r.clearanceViolations > 0 ||
        r.watchdogTrips > 0 ||
        r.stuckInBox > 0 ||
        r.maxCallWait > r.bound
    );
    const worstWait = Math.max(...results.map((r) => r.maxCallWait / r.bound));
    print(`\n${MODE} · demand ×${scale} · ${rows.length} junctions × ${SECS} s`);
    print(
      `  safety: ${unsafe.length === 0 ? 'OK' : 'FAILED ' + unsafe.map((r) => r.code).join(', ')}` +
        ` · worst call wait ${(worstWait * 100).toFixed(0)}% of the ring bound`
    );
    const admitted = results.map((r) => r.admitted).sort((a, b) => a - b);
    print(
      `  admitted: median ${(admitted[admitted.length >> 1] * 100).toFixed(0)}%` +
        ` · worst ${(admitted[0] * 100).toFixed(0)}%` +
        ` · ≥95% at ${admitted.filter((a) => a >= 0.95).length}/${rows.length} junctions`
    );
    print(
      '  ' +
        results
          .map(
            (r) =>
              `${r.code} ${(r.admitted * 100).toFixed(0)}% q${r.peakQueue} w${Math.round(r.maxCallWait)}s`
          )
          .join(' · ')
    );
    if (unsafe.length > 0) failed = true;
  }
  await pool.end();
  process.exitCode = failed ? 1 : 0;
}

void main().catch(async (err) => {
  console.error(err);
  await pool.end();
  process.exitCode = 1;
});
