import { JunctionModel } from '../models/junction.model';
import { readJunctionPlan } from './sim/plan';
import { MetricsModel } from '../models/metrics.model';
import { PhaseTimingModel } from '../models/phaseTiming.model';
import { AiModel } from '../models/ai.model';
import { alertEngine } from './alertEngine';
import { deviceSimulator } from './deviceSimulator';
import pool from '../config/db';
import { reviewJunction } from '../lib/ai/reviewer';
import { toSimDef } from './sim/defs';
import { createSimState } from './sim/state';
import { step } from './sim/step';
import { encodeSnapshot, type WireSnapshot } from './sim/serialize';
import { adaptiveGreen, isAdaptive, planDur } from './sim/controller';
import { modelUsable } from '../lib/ai/agentConfig';
import { runAnalysers } from '../lib/ai/analysers/runner';
import { SimulatedController } from './simulatedController';
import { EventWriter } from './eventWriter';
import { EventLogModel } from '../models/eventLog.model';
import { windowedDelta, type CounterSample } from './sim/windowed';
import type { ControllerAdapter, PhasePatch } from './controllerAdapter';
import type { JunctionDef, Mode, SimState, TimingPlan } from './sim/types';
import { logger } from '../config/logger';

/** Simulation step. 30 Hz is fast enough for car-following to stay stable. */
const TICK_HZ = 30;
const DT = 1 / TICK_HZ;
/** Broadcast every third tick. Clients extrapolate between snapshots. */
const BROADCAST_EVERY = 3;
/** Record a metrics row every five seconds of wall clock, per junction. */
const METRICS_EVERY_MS = 5000;

export type SimCommand =
  | { kind: 'setMode'; mode: Mode }
  | { kind: 'forcePhase'; phase: number }
  | { kind: 'advancePhase' }
  | { kind: 'pedCall'; side: number }
  | { kind: 'preempt'; leg: number }
  | { kind: 'reset' }
  | {
      kind: 'setTiming';
      yellow?: number;
      allred?: number;
      phases?: PhasePatch[];
      /** Deprecated: expanded to every phase of that kind. */
      thru?: number;
      left?: number;
    }
  | { kind: 'setDemand'; demand: number[] };

export class SimServer {
  private readonly defs = new Map<string, JunctionDef>();
  private readonly states = new Map<string, SimState>();
  private readonly adapters = new Map<string, ControllerAdapter>();
  private readonly demand = new Map<string, number[]>();
  private timer: NodeJS.Timeout | null = null;
  private tickCount = 0;
  private lastTickAt = 0;
  private accumulator = 0;
  /** Simulation seconds per wall second. 1 is real time. */
  private speed = 1;
  private reviewTimer: NodeJS.Timeout | null = null;
  private alertTimer: NodeJS.Timeout | null = null;
  private analyserTimer: NodeJS.Timeout | null = null;
  private readonly phaseChangedAt = new Map<string, number>();
  /** When a junction entered manual mode, and when it last had a command. */
  private readonly manualIdle = new Map<string, { since: number; lastCommandAt: number }>();
  private readonly lastAiFallbackAt = new Map<string, number>();
  private readonly lastReviewAt = new Map<string, number>();
  /** Guards against a slow provider call overlapping the next sweep. */
  private reviewing = false;
  private readonly lastMetricsAt = new Map<string, number>();
  /** Cumulative counters as of the last written snapshot, per junction. */
  private readonly lastCounters = new Map<string, CounterSample>();
  private readonly events = new EventWriter((rows) =>
    EventLogModel.insertMany(rows).then(() => undefined)
  );
  private onBroadcast: ((snapshot: WireSnapshot) => void) | null = null;
  private onLog: ((id: string, entries: SimState['logs']) => void) | null = null;
  private readonly lastLogFingerprint = new Map<string, string>();
  private readonly lastPhaseKey = new Map<string, string>();

  async initialize(): Promise<void> {
    const rows = await JunctionModel.getAll();
    for (const row of rows) {
      const def = toSimDef(row);
      const plan = await readJunctionPlan(def);
      this.defs.set(row.id, def);
      const state = createSimState(def, {
        greens: plan.timings.map((row) => row.green),
        minGreens: plan.timings.map((row) => row.min_green),
        maxGreens: plan.timings.map((row) => row.max_green),
        aiMin: plan.timings.map((row) => row.ai_min_green),
        aiMax: plan.timings.map((row) => row.ai_max_green),
        yellow: plan.yellow,
        allred: plan.allred,
        truck: plan.truck,
        demand: [],
        // Seeded from the junction id so a restart replays the same traffic.
        seed: hashSeed(row.id),
      });
      this.attachLogSink(row.id, state);
      this.states.set(row.id, state);
      this.adapters.set(row.id, new SimulatedController(row.id, state));
    }

    // The restart marker every chart annotation and History event stream is
    // built from. One row per junction, so a junction-scoped view still sees
    // its own restart.
    try {
      await EventLogModel.insertMany(
        rows.map((row) => ({
          junctionId: row.id,
          simT: 0,
          tag: 'sys' as const,
          msg: 'Simulator started (counters reset)',
        }))
      );
    } catch (err) {
      logger.error({ err }, 'failed to record simulator start');
    }

    this.events.start();
    logger.info({ junctions: this.defs.size }, 'simulation server initialised');
  }

  /** Routes the controller's log entries into the batched `event_log` writer. */
  private attachLogSink(id: string, state: SimState): void {
    state.onLog = (entry) => this.events.push(id, entry);
  }

  setBroadcaster(fn: (snapshot: WireSnapshot) => void): void {
    this.onBroadcast = fn;
  }

  setLogBroadcaster(fn: (id: string, entries: SimState['logs']) => void): void {
    this.onLog = fn;
  }

  start(): void {
    if (this.timer) return;
    this.lastTickAt = Date.now();
    this.timer = setInterval(() => this.tick(), 1000 / TICK_HZ);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.reviewTimer) clearInterval(this.reviewTimer);
    this.reviewTimer = null;
    if (this.alertTimer) clearInterval(this.alertTimer);
    this.alertTimer = null;
    if (this.analyserTimer) clearInterval(this.analyserTimer);
    this.analyserTimer = null;
    void this.events.stop();
  }

  /** Evaluates the alert rules. Far below the tick rate; alerts are not urgent. */
  startAlerts(): void {
    if (this.alertTimer) return;
    this.alertTimer = setInterval(() => void this.evaluateAlerts(), 10_000);
    this.alertTimer.unref();
  }

  /** Detector loops currently reporting a fault, per junction. */
  private readonly detectorFaults = new Map<string, Set<number>>();

  private async refreshDetectorFaults(): Promise<void> {
    const rows = await pool.query<{ junction_id: string; leg: number }>(
      "SELECT junction_id, leg FROM detectors WHERE state = 'fault'"
    );
    const next = new Map<string, Set<number>>();
    for (const row of rows.rows) {
      if (!next.has(row.junction_id)) next.set(row.junction_id, new Set());
      next.get(row.junction_id)!.add(row.leg);
    }
    this.detectorFaults.clear();
    for (const [id, legs] of next) {
      this.detectorFaults.set(id, legs);
      this.states.get(id)?.blindLegs.clear();
      for (const leg of legs) this.states.get(id)?.blindLegs.add(leg);
    }
    // A junction whose detectors have all recovered must not stay blind.
    for (const [id, S] of this.states) {
      if (!this.detectorFaults.has(id)) S.blindLegs.clear();
    }
  }

  /**
   * Whether the controller can see demand on an approach. A faulted loop
   * cannot report, so the controller must assume demand is present rather than
   * gap out and strand a queue it cannot see.
   */
  detectorBlind(junctionId: string, leg: number): boolean {
    return this.detectorFaults.get(junctionId)?.has(leg) ?? false;
  }

  private async evaluateAlerts(): Promise<void> {
    await this.refreshDetectorFaults();
    const fleet = await deviceSimulator.fleet();
    const byJunction = new Map(fleet.map((d) => [d.junction_id, d]));
    const now = Date.now();

    for (const [id, S] of this.states) {
      if (!this.phaseChangedAt.has(id)) this.phaseChangedAt.set(id, now);
      const phaseKey = `${S.ctl.phase}:${S.ctl.interval}`;
      if (this.lastPhaseKey.get(id) !== phaseKey) {
        this.lastPhaseKey.set(id, phaseKey);
        this.phaseChangedAt.set(id, now);
      }

      try {
        await alertEngine.evaluate({
          junctionId: id,
          code: S.J.code,
          device: byJunction.get(id) ?? null,
          queues: S.J.legs.map(
            (_, leg) => S.vehs.filter((v) => v.path.legA === leg && v.s < v.path.stopS).length
          ),
          currentMaxWait: S.vehs.reduce((max, v) => Math.max(max, v.wait), 0),
          waitMax: S.stats.waitMax,
          heartbeatAge: byJunction.has(id)
            ? (now - new Date(byJunction.get(id)!.last_heartbeat).getTime()) / 1000
            : 0,
          served: S.stats.served,
          phase: S.ctl.phase,
          interval: S.ctl.interval,
          mode: S.ctl.mode,
          phaseAge: (now - (this.phaseChangedAt.get(id) ?? now)) / 1000,
          aiFallbackAge: this.lastAiFallbackAt.has(id)
            ? (now - this.lastAiFallbackAt.get(id)!) / 1000
            : null,
          manualIdleMinutes: this.manualIdleMinutes(id, now),
        });
      } catch (err) {
        logger.error({ err, junctionId: id }, 'alert evaluation failed');
      }
    }
  }

  /** Records an AI fallback so the alert rule can surface it. */
  noteAiFallback(junctionId: string): void {
    this.lastAiFallbackAt.set(junctionId, Date.now());
  }

  /**
   * Runs the analysers that fill the Agent inbox. They read only; nothing they
   * find reaches a junction without a person, or without the autonomy policy.
   */
  startAnalysers(): void {
    if (this.analyserTimer) return;
    this.analyserTimer = setInterval(() => void this.runAnalysersOnce(), 120_000);
    this.analyserTimer.unref();
  }

  private async runAnalysersOnce(): Promise<void> {
    try {
      await runAnalysers();
    } catch (err) {
      logger.error({ err }, 'analyser sweep failed');
    }
  }

  /** Sweeps for junctions due an AI review. Runs far below the tick rate. */
  startReviews(): void {
    if (this.reviewTimer) return;
    this.reviewTimer = setInterval(() => void this.runReviews(), 10_000);
    this.reviewTimer.unref();
  }

  private async runReviews(): Promise<void> {
    if (this.reviewing) return;
    const config = await AiModel.getConfig();
    if (
      !config ||
      config.autonomy === 'off' ||
      !config.capabilities.review ||
      !modelUsable(config)
    ) {
      return;
    }

    this.reviewing = true;
    try {
      const now = Date.now();
      for (const [id, S] of this.states) {
        if (S.ctl.mode !== 'ai') continue;
        if (now - (this.lastReviewAt.get(id) ?? 0) < config.reviewIntervalS * 1000) continue;
        this.lastReviewAt.set(id, now);
        const adapter = this.adapters.get(id);
        if (!adapter) continue;
        const outcome = await reviewJunction(S, adapter);
        if (!outcome.accepted) this.noteAiFallback(id);
      }
    } catch (err) {
      logger.error({ err }, 'AI review sweep failed');
    } finally {
      this.reviewing = false;
    }
  }

  /** On-demand review, for the operator's "Explain" action. */
  async explain(id: string): Promise<{ accepted: boolean; reason?: string } | null> {
    const S = this.states.get(id);
    const adapter = this.adapters.get(id);
    if (!S || !adapter) return null;
    const outcome = await reviewJunction(S, adapter);
    if (!outcome.accepted) this.noteAiFallback(id);
    return { accepted: outcome.accepted, reason: outcome.reason };
  }

  /**
   * Steps by elapsed wall-clock time rather than once per interval. With
   * twenty-odd junctions a 33 ms interval cannot always be met, and counting
   * callbacks made the simulation run at a fraction of real time.
   */
  private tick(): void {
    const now = Date.now();
    // Capped so a long stall cannot make the simulation lurch forward.
    // Capped so a long stall cannot make the simulation lurch forward, and
    // scaled so an administrator can accelerate a demonstration.
    this.accumulator += Math.min((now - this.lastTickAt) / 1000, 0.5) * this.speed;
    this.lastTickAt = now;

    while (this.accumulator >= DT) {
      this.accumulator -= DT;
      this.tickCount++;

      for (const [id, S] of this.states) {
        if (S.paused) continue;
        const demand = this.demand.get(id);
        if (demand) S.G.demand = demand;
        step(S, DT);

        if (this.tickCount % BROADCAST_EVERY === 0) {
          this.onBroadcast?.(encodeSnapshot(id, S));
          this.broadcastLog(id, S);
        }
        this.recordMetrics(id, S);
      }
    }
  }

  /**
   * The server owns the metrics now that it owns the simulation. Written on a
   * wall-clock cadence rather than per tick so the history table stays a
   * sampling, not a transcript.
   */
  /** Emits the controller log only when its newest entry has changed. */
  private broadcastLog(id: string, S: SimState): void {
    const newest = S.logs[S.logs.length - 1];
    const fingerprint = newest ? `${S.logs.length}:${newest.t}:${newest.msg}` : '';
    if (fingerprint === (this.lastLogFingerprint.get(id) ?? '')) return;
    this.lastLogFingerprint.set(id, fingerprint);
    this.onLog?.(id, S.logs);
  }

  private recordMetrics(id: string, S: SimState): void {
    const now = Date.now();
    if (now - (this.lastMetricsAt.get(id) ?? 0) < METRICS_EVERY_MS) return;
    this.lastMetricsAt.set(id, now);

    const queues = S.J.legs.map(
      (_, leg) => S.vehs.filter((v) => v.path.legA === leg && v.s < v.path.stopS).length
    );

    // The stored `served` and `wait_avg` are cumulative since start, so the
    // interval that actually happened is the difference from the last snapshot.
    const counters: CounterSample = { served: S.stats.served, waitSum: S.stats.waitSum };
    const { servedDelta, waitInterval } = windowedDelta(
      this.lastCounters.get(id) ?? null,
      counters
    );
    this.lastCounters.set(id, counters);

    void MetricsModel.insertSnapshot({
      junctionId: id,
      mode: S.ctl.mode,
      simT: S.simT,
      phase: S.ctl.phase,
      interval: S.ctl.interval,
      queues,
      waitAvg: S.stats.served > 0 ? S.stats.waitSum / S.stats.served : 0,
      waitMax: S.stats.waitMax,
      served: S.stats.served,
      servedDelta,
      waitInterval,
      pedActive: S.ctl.pedActive || S.ctl.pedPending,
      preemptActive: S.ctl.preempt !== null,
    }).catch((err) => {
      logger.error({ err, junctionId: id }, 'failed to record metrics');
    });
  }

  /**
   * Sets one parameter the AI layer may change: a phase's AI range, which is
   * always inside the limits people set, or the phase it favours.
   *
   * An AI range takes effect from the next cycle like any other plan change,
   * and is persisted so a restart does not lose it.
   */
  async setControllerParam(
    id: string,
    param: 'aiMin' | 'aiMax' | 'preferredPhase',
    value: number | null,
    phaseIdx = 0
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const S = this.states.get(id);
    if (!S) return { ok: false, reason: 'junction not found' };

    if (param === 'preferredPhase') {
      S.G.preferredPhase = value;
      return { ok: true };
    }

    if (typeof value !== 'number') return { ok: false, reason: 'an AI range needs a number' };
    if (phaseIdx < 0 || phaseIdx >= S.J.phases.length) {
      return { ok: false, reason: 'that phase does not exist' };
    }
    const lo = param === 'aiMin' ? value : (S.G.aiMin[phaseIdx] ?? S.G.minGreens[phaseIdx]);
    const hi = param === 'aiMax' ? value : (S.G.aiMax[phaseIdx] ?? S.G.maxGreens[phaseIdx]);
    if (lo < S.G.minGreens[phaseIdx] || hi > S.G.maxGreens[phaseIdx] || lo >= hi) {
      return {
        ok: false,
        reason: `an AI range must sit inside this phase's limits ${S.G.minGreens[phaseIdx]}–${S.G.maxGreens[phaseIdx]} s`,
      };
    }

    // The AI's own range takes effect at once: it only bounds the greens still
    // to be planned, and the green already running was sized when it started.
    S.G.aiMin[phaseIdx] = lo;
    S.G.aiMax[phaseIdx] = hi;
    await this.persistPlan(id, this.plan(id)!);
    return { ok: true };
  }

  /** How the controller has been behaving, for the analysers. */
  controllerStats(id: string): {
    cycles: number;
    maxOuts: number;
    watchdogTrips: number;
    greensByPhase: number[];
    maxOutsByPhase: number[];
  } | null {
    const S = this.states.get(id);
    if (!S) return null;
    return {
      cycles: S.ctl.cycles,
      maxOuts: S.ctl.maxOuts,
      watchdogTrips: S.ctl.watchdogTrips,
      greensByPhase: [...S.ctl.greensByPhase],
      maxOutsByPhase: [...S.ctl.maxOutsByPhase],
    };
  }

  /** The plan a saved change will put in force, or the one running now. */
  stagedPlan(id: string): TimingPlan | null {
    const S = this.states.get(id);
    if (!S) return null;
    const plan = S.G.pending ?? S.G;
    return {
      yellow: plan.yellow,
      allred: plan.allred,
      greens: [...plan.greens],
      minGreens: [...plan.minGreens],
      maxGreens: [...plan.maxGreens],
      aiMin: [...plan.aiMin],
      aiMax: [...plan.aiMax],
    };
  }

  /** The plan in force, for display and for the AI layer's checks. */
  plan(id: string): TimingPlan | null {
    const S = this.states.get(id);
    if (!S) return null;
    return {
      yellow: S.G.yellow,
      allred: S.G.allred,
      greens: [...S.G.greens],
      minGreens: [...S.G.minGreens],
      maxGreens: [...S.G.maxGreens],
      aiMin: [...S.G.aiMin],
      aiMax: [...S.G.aiMax],
    };
  }

  /** The per-approach demand the junction is running with. */
  approachDemand(id: string): number[] | null {
    const S = this.states.get(id);
    return S ? [...S.G.demand] : null;
  }

  /** The controller's own estimate of vehicles per second arriving on each leg. */
  arrivalRates(id: string): number[] | null {
    const S = this.states.get(id);
    return S ? [...S.arrRate] : null;
  }

  /** A phase's name, for a message about it. */
  phaseName(id: string, phaseIdx: number): string | null {
    return this.defs.get(id)?.phases[phaseIdx]?.name ?? null;
  }

  /** The phase the AI layer asked to favour, or null. */
  preferredPhase(id: string): number | null {
    return this.states.get(id)?.G.preferredPhase ?? null;
  }

  /** The mode the junction is running in, for a reader that is off the feed. */
  mode(id: string): Mode | null {
    return this.states.get(id)?.ctl.mode ?? null;
  }

  /**
   * Clears what the AI layer set — every phase's AI range and the phase it
   * favours — and leaves the limits people set alone. The emergency stop is
   * the one caller.
   */
  async resetGreenBounds(id: string): Promise<boolean> {
    const S = this.states.get(id);
    if (!S) return false;
    S.G.preferredPhase = null;
    S.G.aiMin = S.G.aiMin.map(() => null);
    S.G.aiMax = S.G.aiMax.map(() => null);
    await this.persistPlan(id, this.plan(id)!);
    return true;
  }

  /**
   * Writes a plan to the database, so a restart finds the junction running
   * what the last operator or the last AI decision left.
   *
   * The AI's range is stamped only when it actually changed, so a person
   * editing the limits does not make the AI look like it just acted.
   */
  private async persistPlan(id: string, plan: TimingPlan): Promise<void> {
    const stored = await PhaseTimingModel.list(id);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const [idx, green] of plan.greens.entries()) {
        const before = stored.find((row) => row.phase_idx === idx);
        const aiChanged =
          !before ||
          before.ai_min_green !== plan.aiMin[idx] ||
          before.ai_max_green !== plan.aiMax[idx];
        await client.query(
          `UPDATE phase_timing
              SET green = $3, min_green = $4, max_green = $5,
                  ai_min_green = $6, ai_max_green = $7,
                  ai_set_at = CASE WHEN $8 THEN NOW() ELSE ai_set_at END,
                  updated_at = NOW()
            WHERE junction_id = $1 AND phase_idx = $2`,
          [
            id,
            idx,
            green,
            plan.minGreens[idx],
            plan.maxGreens[idx],
            plan.aiMin[idx],
            plan.aiMax[idx],
            aiChanged,
          ]
        );
      }
      await client.query(
        'UPDATE phase_durations SET yellow = $2, allred = $3, updated_at = NOW() WHERE junction_id = $1',
        [id, plan.yellow, plan.allred]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /** Sets the simulation clock rate. 1 is real time; 300 is five minutes a second. */
  setSpeed(speed: number): void {
    this.speed = Math.max(1, Math.min(300, speed));
  }

  getSpeed(): number {
    return this.speed;
  }

  has(id: string): boolean {
    return this.states.has(id);
  }

  /** The controller contract for one junction. Callers must not touch state. */
  adapter(id: string): ControllerAdapter | undefined {
    return this.adapters.get(id);
  }

  ids(): string[] {
    return [...this.defs.keys()];
  }

  def(id: string): JunctionDef | undefined {
    return this.defs.get(id);
  }

  logs(id: string): SimState['logs'] {
    return this.states.get(id)?.logs ?? [];
  }

  /**
   * Compact status for every junction, for the network map. The map joins one
   * room rather than one room per junction, so this is a single broadcast.
   */
  networkStatus(): {
    id: string;
    mode: string;
    phase: number;
    interval: string;
    t: number;
    plan: number;
    resting: boolean;
    queues: number[];
    served: number;
    waitAvg: number;
  }[] {
    return [...this.states.entries()].map(([id, S]) => ({
      id,
      mode: S.ctl.mode,
      phase: S.ctl.phase,
      interval: S.ctl.interval,
      // Seconds into the current interval, and the limit it is running to, so
      // the map can show a countdown without inventing either number.
      t: Math.round(S.ctl.t * 10) / 10,
      plan: Math.round((isAdaptive(S) ? adaptiveGreen(S, S.ctl.phase) : planDur(S)) * 10) / 10,
      resting: S.ctl.resting,
      queues: S.J.legs.map(
        (_, leg) => S.vehs.filter((v) => v.path.legA === leg && v.s < v.path.stopS).length
      ),
      served: S.stats.served,
      waitAvg: S.stats.served > 0 ? Math.round((S.stats.waitSum / S.stats.served) * 10) / 10 : 0,
    }));
  }

  snapshot(id: string): WireSnapshot | null {
    const S = this.states.get(id);
    return S ? encodeSnapshot(id, S) : null;
  }

  /**
   * Applies an operator command. Returns null when the junction is unknown or
   * the command does not apply; the caller decides the HTTP or socket status.
   */
  async apply(
    id: string,
    command: SimCommand
  ): Promise<{ ok: true; status: unknown } | { ok: false; reason: string }> {
    const result = await this.applyCommand(id, command);
    // Whoever sent it was at the junction: that is what restarts the clock on
    // a junction left in manual mode.
    if (result.ok) this.noteCommand(id);
    return result;
  }

  /** Minutes a junction has sat in manual mode with no operator command, or null. */
  manualIdleMinutes(id: string, now: number = Date.now()): number | null {
    const entry = this.manualIdle.get(id);
    if (!entry) return null;
    return (now - Math.max(entry.since, entry.lastCommandAt)) / 60_000;
  }

  /** The junctions currently held in manual mode. */
  manualIdleJunctions(): string[] {
    return [...this.manualIdle.keys()];
  }

  /** The junction's code, for a message about it. */
  junctionCode(id: string): string | null {
    return this.defs.get(id)?.code ?? null;
  }

  private noteCommand(id: string): void {
    const S = this.states.get(id);
    if (!S) return;
    const now = Date.now();
    if (S.ctl.mode !== 'manual') {
      this.manualIdle.delete(id);
      return;
    }
    const entry = this.manualIdle.get(id);
    if (entry) entry.lastCommandAt = now;
    else this.manualIdle.set(id, { since: now, lastCommandAt: now });
  }

  private async applyCommand(
    id: string,
    command: SimCommand
  ): Promise<{ ok: true; status: unknown } | { ok: false; reason: string }> {
    const S = this.states.get(id);
    if (!S) return { ok: false, reason: `unknown junction: ${id}` };

    const adapter = this.adapters.get(id);
    if (!adapter) return { ok: false, reason: `unknown junction: ${id}` };

    switch (command.kind) {
      case 'setMode': {
        const result = adapter.setMode(command.mode);
        return result.ok ? { ok: true, status: { mode: command.mode } } : result;
      }

      case 'forcePhase': {
        const result = adapter.forcePhase(command.phase);
        return result.ok ? { ok: true, status: { phase: command.phase } } : result;
      }

      case 'advancePhase': {
        const result = adapter.advancePhase();
        return result.ok ? { ok: true, status: { phase: S.ctl.phase } } : result;
      }

      case 'pedCall': {
        const result = adapter.pedCall(command.side);
        return result.ok ? { ok: true, status: { side: command.side } } : result;
      }

      case 'preempt': {
        const result = adapter.preempt(command.leg);
        return result.ok ? { ok: true, status: { leg: command.leg } } : result;
      }

      case 'reset': {
        const fresh = createSimState(S.J, {
          greens: S.G.greens,
          minGreens: S.G.minGreens,
          maxGreens: S.G.maxGreens,
          aiMin: S.G.aiMin,
          aiMax: S.G.aiMax,
          yellow: S.G.yellow,
          allred: S.G.allred,
          truck: S.G.truck,
          demand: [],
          seed: hashSeed(id),
        });
        this.attachLogSink(id, fresh);
        this.states.set(id, fresh);
        this.adapters.set(id, new SimulatedController(id, fresh));
        // The fresh state starts its counters again, so the next snapshot has
        // no interval to report.
        this.lastCounters.delete(id);
        return { ok: true, status: {} };
      }

      case 'setTiming': {
        // Through the adapter, so the controller's own bounds decide — a
        // command that reached here is not exempt from them.
        const result = adapter.setTimings(command);
        if (!result.ok) return result;
        await this.persistPlan(id, result.plan);
        return {
          ok: true,
          status: {
            yellow: result.plan.yellow,
            allred: result.plan.allred,
            phases: result.plan.greens.map((green, idx) => ({
              phaseIdx: idx,
              green,
              minGreen: result.plan.minGreens[idx],
              maxGreen: result.plan.maxGreens[idx],
            })),
          },
        };
      }

      case 'setDemand': {
        const result = adapter.setDemand(command.demand);
        if (!result.ok) return result;
        this.demand.set(id, S.G.demand);
        return { ok: true, status: { demand: S.G.demand } };
      }

      default:
        return { ok: false, reason: 'unknown command' };
    }
  }
}

/** Stable per-junction seed so a restart replays the same arrival pattern. */
function hashSeed(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export const simServer = new SimServer();
