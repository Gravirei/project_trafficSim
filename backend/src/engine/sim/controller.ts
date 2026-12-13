/** How long the max-out share is measured over, in simulated seconds. */
export const WINDOW_SECONDS = 1800;

/**
 * Signal controller.
 *
 * Adaptive cyclic control, following how deployed controllers work rather than
 * a textbook queue model:
 *
 * - Phases run in a FIXED RING ORDER (the order in the junction definition).
 *   A phase with no call is skipped; nothing is ever reordered. This is what
 *   makes starvation impossible: once a phase has a call, every other phase is
 *   served at most once before it (NEMA actuated practice).
 * - Each green is SIZED BY DENSITY: a Webster cycle from the measured flow
 *   ratios, split in proportion to each phase's flow ratio (SCATS equalises
 *   degree of saturation the same way; cyclic max-pressure keeps the cycle and
 *   uses pressure only for splits), and never less than the time needed to
 *   discharge the standing queue. Clamped to [minGreen, maxGreen].
 * - Within a green the controller is ACTUATED: after the minimum green it gaps
 *   out once no vehicle has been detected for the passage time, and maxes out
 *   at the planned green. Both only happen when another phase is waiting;
 *   with no conflicting call the phase rests in green.
 * - Yellow and all-red always separate two greens, including operator-forced
 *   changes, and all-red is extended while a vehicle is still in the box.
 * - A failed detector puts its phases on RECALL: they are served for their full
 *   planned green, because the controller cannot see their queue.
 * - A WATCHDOG enforces the bound the ring already guarantees; if a call ever
 *   waits longer than one full worst-case cycle it is served next and logged.
 *
 * References: FHWA Traffic Signal Timing Manual ch. 5 (actuated control);
 * NCHRP 03-79A (SCATS); Webster (1958) optimal cycle; max-pressure review,
 * arXiv 2611.04029 (cyclic MP).
 *
 * Pure functions over SimState. Log entries go to SimState.logs.
 */

import { clamp, fmtClock } from './helpers';
import { CONTROL } from './constants';
import { makeVeh } from './vehicles';
import type { LogEntry, LogTag, Mode, Move, Phase, SimState } from './types';
import { text } from '../../lib/i18n/text';
import { KEYS } from '../../lib/i18n/keys/phase';
import { phaseLabel, phaseParts } from '../../lib/i18n/phase';

/** The fixed plan for a phase: the "thru" or "left" timing from the database. */
export function planDur(S: SimState, pIdx: number = S.ctl.phase): number {
  return S.G.greens[pIdx];
}

/**
 * The green a phase may be given in the mode the junction is in.
 *
 * Adaptive control works inside the limits people set. In AI mode the AI's own
 * range narrows that further, and it can never reach past the limits: the
 * intersection is what the controller sizes a green in.
 */
export function greenBoundsFor(S: SimState, pi: number): [number, number] {
  const lo = S.G.minGreens[pi];
  const hi = S.G.maxGreens[pi];
  if (S.ctl.mode !== 'ai') return [lo, hi];
  const aiLo = Math.max(lo, S.G.aiMin[pi] ?? lo);
  const aiHi = Math.min(hi, S.G.aiMax[pi] ?? hi);
  return aiLo < aiHi ? [aiLo, aiHi] : [lo, hi];
}

/** Swaps in a plan saved since the last cycle, at the start of the next one. */
export function applyPendingPlan(S: SimState): boolean {
  const next = S.G.pending;
  if (!next) return false;
  S.G.yellow = next.yellow;
  S.G.allred = next.allred;
  S.G.greens = next.greens;
  S.G.minGreens = next.minGreens;
  S.G.maxGreens = next.maxGreens;
  S.G.aiMin = next.aiMin;
  S.G.aiMax = next.aiMax;
  S.G.pending = null;
  pushLog(S, 'sys', 'TIMING PLAN IN FORCE — NEW CYCLE');
  return true;
}

/** The controller adapts in both adaptive modes; `ai` only changes its inputs. */
/** Whether a mode plans its greens from the measured flow rather than a fixed time. */
export function modeIsAdaptive(mode: Mode): boolean {
  return mode === 'actuated' || mode === 'ai';
}

export function isAdaptive(S: SimState): boolean {
  return modeIsAdaptive(S.ctl.mode);
}

function serves(ph: Phase, leg: number, mv: Move): boolean {
  return ph.moves.some((m) => m[0] === leg && (m[1] === '*' || m[1] === mv));
}

/** Share of an approach's traffic making the movements a phase serves. */
function servedShare(S: SimState, pi: number, leg: number): number {
  const avail = Object.keys(S.mvMap[leg] ?? {}) as Move[];
  let total = 0;
  let served = 0;
  for (const m of avail) {
    const w = S.J.moveW[m] ?? 0.25;
    total += w;
    if (serves(S.J.phases[pi], leg, m)) served += w;
  }
  return total > 0 ? served / total : 0;
}

/** Approaches that have at least one movement in a phase. */
function phaseLegs(S: SimState, pi: number): number[] {
  return [...new Set(S.J.phases[pi].moves.map((m) => m[0]))];
}

/** Vehicles waiting for the movements this phase serves, including any held upstream. */
export function queueForPhase(S: SimState, pi: number): number {
  const ph = S.J.phases[pi];
  let count = 0;
  for (const v of S.vehs) {
    if (v.s >= v.path.stopS) continue;
    if (serves(ph, v.path.legA, v.path.mv)) count++;
  }
  for (const leg of phaseLegs(S, pi)) count += (S.pending[leg] ?? 0) * servedShare(S, pi, leg);
  return count;
}

/**
 * Flow ratio of a phase: the critical (busiest) approach's measured arrival
 * rate for the movements this phase serves, over the saturation flow of the
 * lanes they use. 1.0 means the phase would need the whole cycle.
 */
function flowRatio(S: SimState, pi: number): number {
  const sat = 1 / CONTROL.satHeadway;
  let y = 0;
  for (const leg of phaseLegs(S, pi)) {
    const lanes = new Set(
      Object.values(S.mvMap[leg] ?? {})
        .filter((p) => serves(S.J.phases[pi], leg, p.mv))
        .map((p) => p.laneId)
    ).size;
    const rate = (S.arrRate[leg] ?? 0) * servedShare(S, pi, leg);
    y = Math.max(y, rate / (sat * Math.max(1, lanes)));
  }
  return y;
}

/** Webster cycle length for the current measured flows, within the configured bounds. */
export function cycleLength(S: SimState): number {
  const n = S.J.phases.length;
  const lost = n * (S.G.yellow + S.G.allred + CONTROL.startLoss);
  let Y = 0;
  for (let i = 0; i < n; i++) Y += flowRatio(S, i);
  Y = Math.min(Y, CONTROL.maxFlowRatio);
  // Never shorter than every phase's lost time plus its minimum green.
  const floor = Math.max(CONTROL.cycleMin, lost + S.G.minGreens.reduce((a, b) => a + b, 0));
  return clamp((1.5 * lost + 5) / (1 - Y), floor, Math.max(floor, CONTROL.cycleMax));
}

/**
 * The green a phase would be planned for if it started now.
 *
 * Split of the Webster cycle in proportion to flow ratio, but never less than
 * the time to discharge the standing queue (with arrivals continuing during
 * the green), and always within [minGreen, maxGreen]. With no flow measured
 * yet it falls back to the database plan.
 */
function computePlan(S: SimState, pi: number): number {
  const n = S.J.phases.length;
  const lostPerPhase = S.G.yellow + S.G.allred + CONTROL.startLoss;
  const ys = S.J.phases.map((_, i) => flowRatio(S, i));
  const Y = ys.reduce((a, b) => a + b, 0);
  const C = cycleLength(S);
  const split = Y > 0 ? ((C - n * lostPerPhase) * ys[pi]) / Y : planDur(S, pi);

  const yi = Math.min(ys[pi], 0.8);
  const queueNeed = (queueForPhase(S, pi) * CONTROL.satHeadway + CONTROL.startLoss) / (1 - yi);

  let green = Math.max(split, queueNeed);
  if (S.ctl.mode === 'ai' && S.G.preferredPhase === pi) green *= CONTROL.preferWeight;
  const [lo, hi] = greenBoundsFor(S, pi);
  return clamp(green, lo, hi);
}

/**
 * Green for a phase: the plan fixed when the active phase started, or the
 * plan any other phase would get if it started now. Fixed mode uses the
 * database plan.
 */
export function adaptiveGreen(S: SimState, pi: number): number {
  if (!isAdaptive(S)) return planDur(S, pi);
  if (pi === S.ctl.phase && S.ctl.interval === 'G') return S.ctl.plan;
  return computePlan(S, pi);
}

/** A phase whose approach detector has failed cannot be seen, so it is assumed to have demand. */
function onRecall(S: SimState, pi: number): boolean {
  return phaseLegs(S, pi).some((leg) => S.blindLegs.has(leg));
}

/**
 * Whether a phase has a vehicle call: a vehicle wanting one of its movements in
 * the detection zone, or a failed detector (recall). Vehicles held upstream do
 * not call (their movement is not known yet, and a backed-up approach already
 * has vehicles in its zone); they count towards green size instead.
 * Pedestrian calls are handled separately.
 */
export function demandForPhase(S: SimState, pi: number): boolean {
  if (onRecall(S, pi)) return true;
  const ph = S.J.phases[pi];
  return S.vehs.some(
    (v) =>
      serves(ph, v.path.legA, v.path.mv) &&
      v.s < v.path.stopS &&
      v.s > v.path.stopS - CONTROL.detectZone
  );
}

export function anyDemand(S: SimState): boolean {
  if (S.ctl.pedPending) return true;
  return S.J.phases.some((_, i) => demandForPhase(S, i));
}

/** A call from any phase other than the active one, or a pedestrian call. */
function conflictingCall(S: SimState): boolean {
  if (S.ctl.pedPending) return true;
  return S.J.phases.some((_, i) => i !== S.ctl.phase && demandForPhase(S, i));
}

/**
 * The longest any call may wait in a correct ring: every phase timing its
 * maximum green and clearance once, plus a walk interval. The watchdog only
 * acts beyond this, so in normal operation it never does.
 */
export function maxWait(S: SimState): number {
  const perPhase = Math.max(...S.G.maxGreens) + S.G.yellow + S.G.allred + 3;
  return S.J.phases.length * perPhase + S.ctl.pedDur + 5;
}

function pushLog(
  S: SimState,
  tag: 'phase' | 'ev' | 'ped' | 'mode' | 'sys',
  msg: string,
  i18n?: LogEntry['i18n']
): void {
  const entry: LogEntry = { t: fmtClock(7 * 3600 + S.simT), tag, msg, ...(i18n ? { i18n } : {}) };
  S.logs.push(entry);
  if (S.logs.length > 70) S.logs.shift();
  S.onLog?.({ simT: S.simT, tag, msg });
}

/** Adds an entry to the controller log from outside the step loop. */
export function logEvent(S: SimState, tag: LogTag, msg: string): void {
  pushLog(S, tag, msg);
}

export function termGreen(S: SimState): void {
  S.ctl.interval = 'Y';
  S.ctl.t = 0;
}

/**
 * An operator asks for a phase. It is served after the normal yellow and
 * all-red, never by switching greens directly.
 */
export function requestPhase(S: SimState, phase: number): void {
  const ctl = S.ctl;
  if (ctl.interval === 'G' && ctl.phase === phase) return;
  ctl.request = phase;
  if (ctl.interval === 'G') termGreen(S);
}

/** The next phase in ring order: the first after the active one with a call. */
function nextInRing(S: SimState): number {
  const n = S.J.phases.length;
  for (let i = 1; i <= n; i++) {
    const c = (S.ctl.phase + i) % n;
    if (demandForPhase(S, c)) return c;
  }
  return (S.ctl.phase + 1) % n;
}

export function nextPhase(S: SimState): void {
  S.ctl.cycles++;
  // The window the "widen a limit" request is judged over rolls every half hour.
  if (S.simT - S.ctl.windowStart >= WINDOW_SECONDS) {
    S.ctl.windowStart = S.simT;
    S.ctl.maxOutsByPhase = S.ctl.maxOutsByPhase.map(() => 0);
    S.ctl.greensByPhase = S.ctl.greensByPhase.map(() => 0);
  }
  S.ctl.greensByPhase[S.ctl.phase]++;
  const ctl = S.ctl;
  const n = S.J.phases.length;
  ctl.pedActive = false;
  let p: number;
  if (ctl.preempt) {
    p = S.J.phases.findIndex((ph) =>
      ph.moves.some(
        (m) => m[0] === ctl.preempt!.k && (m[1] === 'L' || m[1] === 'T' || m[1] === '*')
      )
    );
    if (p < 0) p = S.J.phases.findIndex((ph) => ph.moves.some((m) => m[0] === ctl.preempt!.k));
    if (p < 0) p = 0;
  } else if (ctl.request !== null && ctl.request >= 0 && ctl.request < n) {
    p = ctl.request;
  } else if (isAdaptive(S)) {
    p = nextInRing(S);
    for (let i = (ctl.phase + 1) % n; i !== p; i = (i + 1) % n) {
      pushLog(S, 'phase', 'PHASE ' + (i + 1) + ' SKIPPED — NO DEMAND');
    }
  } else {
    // Fixed and manual: strict ring order, nothing skipped.
    p = (ctl.phase + 1) % n;
  }
  ctl.request = null;
  // The ring has wrapped, so a new cycle starts here: a plan saved since the
  // last one takes effect now, after the phase that was running cleared.
  if (p <= ctl.phase) applyPendingPlan(S);
  ctl.phase = p;
  ctl.interval = 'G';
  ctl.t = 0;
  ctl.gap = 0;
  ctl.callSince[p] = null;
  if (isAdaptive(S)) {
    ctl.cycleLength = cycleLength(S);
    ctl.plan = computePlan(S, p);
  } else {
    ctl.plan = planDur(S, p);
  }
  ctl.resting = isAdaptive(S) && !ctl.preempt && !demandForPhase(S, p);
  if (ctl.resting) pushLog(S, 'phase', 'REST IN GREEN — NO DEMAND');
  // The line names the phase by what it serves, never by the stored English
  // name: the console builds the same label in the reader's language.
  const phase = S.J.phases[p];
  const green = Math.round(ctl.plan);
  const english =
    'PHASE ' + (p + 1) + ' — ' + phaseLabel(phase, S.J.legNames) + ' · GREEN ' + green + 'S';
  pushLog(
    S,
    'phase',
    english,
    text(KEYS.controller.phaseLine, english, {
      phase: p + 1,
      green,
      ...phaseParts(phase, S.J.legNames),
    })
  );
}

export function startWalk(S: SimState): void {
  const ctl = S.ctl;
  ctl.interval = 'WALK';
  ctl.t = 0;
  ctl.pedActive = true;
  ctl.pedPending = false;
  S.peds = [];
  const m = 2 + ((S.rng() * 3) | 0);
  for (let i = 0; i < m; i++) {
    S.peds.push({
      leg: ctl.pedSide,
      dir: S.rng() < 0.5 ? 1 : -1,
      t: 0,
      off: [-6, -2, 2, 6][i % 4],
      sp: 0.9 + S.rng() * 0.25,
    });
  }
  pushLog(S, 'ped', 'WALK INTERVAL — CROSSING ' + S.J.legNames[ctl.pedSide] + ' LEG');
}

export function preemptFor(S: SimState, k: number): void {
  if (S.ctl.preempt) {
    S.onToast?.('PREEMPTION ALREADY ACTIVE');
    return;
  }
  const p = S.mvMap[k]['T'] ?? S.mvMap[k]['L'] ?? Object.values(S.mvMap[k])[0];
  if (!p) return;
  for (const u of S.vehs) {
    if (u.laneId === p.laneId && u.s < 95) {
      S.onToast?.('APPROACH OCCUPIED — TRY AGAIN');
      return;
    }
  }
  const v = makeVeh(S, k, p.legB, p.mv, 'EV');
  S.vehs.push(v);
  S.ctl.preempt = { k, evId: v.id };
  pushLog(S, 'ev', 'PREEMPTION — EMERGENCY VEHICLE ON ' + S.J.legFull[k]);
  S.onToast?.('PREEMPT · ' + S.J.legNames[k] + ' APPROACH');
  const servesEv = S.J.phases[S.ctl.phase].moves.some(
    (m) => m[0] === k && (m[1] === p.mv || m[1] === '*')
  );
  if (S.ctl.interval === 'G' && !servesEv) termGreen(S);
  else if (S.ctl.interval === 'WALK') nextPhase(S);
}

export function evCleared(S: SimState): boolean {
  if (!S.ctl.preempt) return false;
  const ev = S.vehs.find((v) => v.id === S.ctl.preempt!.evId);
  return !ev || ev.s > ev.path.clearS + 20;
}

/** Track how long each non-active phase has had a call. */
function updateCalls(S: SimState): void {
  const ctl = S.ctl;
  for (let i = 0; i < S.J.phases.length; i++) {
    const servedNow = i === ctl.phase && ctl.interval === 'G';
    if (servedNow || !demandForPhase(S, i)) ctl.callSince[i] = null;
    else if (ctl.callSince[i] === null) ctl.callSince[i] = S.simT;
  }
}

/** The phase whose call has waited longest beyond the ring's bound, if any. */
function starvedPhase(S: SimState): number | null {
  const limit = maxWait(S);
  let worst: number | null = null;
  let worstWait = limit;
  S.ctl.callSince.forEach((since, i) => {
    if (since === null) return;
    const waited = S.simT - since;
    if (waited > worstWait) {
      worstWait = waited;
      worst = i;
    }
  });
  return worst;
}

export function stepController(S: SimState, dt: number): void {
  const ctl = S.ctl;
  ctl.t += dt;
  updateCalls(S);

  if (ctl.interval === 'G') {
    if (ctl.preempt) {
      if (evCleared(S)) {
        pushLog(S, 'ev', 'EV CLEARED THE BOX — RELEASING PREEMPT');
        ctl.preempt = null;
        termGreen(S);
      }
    } else if (ctl.mode === 'manual') {
      // The operator holds the phase; an explicit request still changes it safely.
      if (ctl.request !== null && ctl.request !== ctl.phase) termGreen(S);
    } else if (ctl.mode === 'fixed') {
      if (ctl.t >= planDur(S)) termGreen(S);
    } else {
      const plan = ctl.plan;
      const minG = Math.min(S.G.minGreens[ctl.phase], plan);
      const call = demandForPhase(S, ctl.phase);
      ctl.gap = call ? 0 : ctl.gap + dt;
      const conflicting = conflictingCall(S);
      ctl.resting = !call && !conflicting;

      const starved = starvedPhase(S);
      if (starved !== null && ctl.t >= minG) {
        ctl.watchdogTrips++;
        pushLog(
          S,
          'sys',
          'WATCHDOG — PHASE ' +
            (starved + 1) +
            ' WAITED ' +
            Math.round(S.simT - ctl.callSince[starved]!) +
            'S'
        );
        ctl.request = starved;
        termGreen(S);
      } else if (ctl.request !== null && ctl.t >= minG) {
        termGreen(S);
      } else if (ctl.t >= minG && conflicting) {
        if (ctl.gap >= CONTROL.passage && !onRecall(S, ctl.phase)) {
          pushLog(S, 'phase', 'GAP-OUT — NO FURTHER DEMAND');
          termGreen(S);
        } else if (ctl.t >= plan) {
          ctl.maxOuts++;
          // A green that reached its limit while the phase still had a queue
          // is the evidence behind "this limit is too tight for the traffic".
          if (demandForPhase(S, ctl.phase)) ctl.maxOutsByPhase[ctl.phase]++;
          pushLog(S, 'phase', 'MAX-OUT — GREEN LIMIT REACHED');
          termGreen(S);
        }
      }
    }
  } else if (ctl.interval === 'Y') {
    if (ctl.t >= S.G.yellow) {
      ctl.interval = 'R';
      ctl.t = 0;
    }
  } else if (ctl.interval === 'R') {
    // All-red is extended (up to 3 s) while a vehicle is still in the box.
    const busy = S.vehs.some((v) => v.s > v.path.stopS + 4 && v.s < v.path.clearS);
    if (ctl.t >= S.G.allred && (!busy || ctl.t >= S.G.allred + 3)) {
      if (ctl.pedPending && !ctl.preempt) startWalk(S);
      else nextPhase(S);
    }
  } else if (ctl.interval === 'WALK') {
    if (ctl.t >= ctl.pedDur) nextPhase(S);
  }
}
