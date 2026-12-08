import { JunctionModel } from '../models/junction.model';
import { PhaseDurationModel } from '../models/phaseDuration.model';
import { MetricsModel } from '../models/metrics.model';
import { AiModel } from '../models/ai.model';
import { reviewJunction } from '../lib/ai/reviewer';
import { toSimDef } from './sim/defs';
import { createSimState } from './sim/state';
import { step } from './sim/step';
import { nextPhase, preemptFor, termGreen } from './sim/controller';
import { encodeSnapshot, type WireSnapshot } from './sim/serialize';
import { DEFAULT_DURATIONS } from './sim/constants';
import type { JunctionDef, Mode, SimState } from './sim/types';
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
  | { kind: 'setTiming'; thru?: number; left?: number; yellow?: number; allred?: number }
  | { kind: 'setDemand'; demand: number[] };

export class SimServer {
  private readonly defs = new Map<string, JunctionDef>();
  private readonly states = new Map<string, SimState>();
  private readonly demand = new Map<string, number[]>();
  private timer: NodeJS.Timeout | null = null;
  private tickCount = 0;
  private lastTickAt = 0;
  private accumulator = 0;
  private reviewTimer: NodeJS.Timeout | null = null;
  private readonly lastReviewAt = new Map<string, number>();
  /** Guards against a slow provider call overlapping the next sweep. */
  private reviewing = false;
  private readonly lastMetricsAt = new Map<string, number>();
  private onBroadcast: ((snapshot: WireSnapshot) => void) | null = null;
  private onLog: ((id: string, entries: SimState['logs']) => void) | null = null;
  private readonly lastLogFingerprint = new Map<string, string>();

  async initialize(): Promise<void> {
    const rows = await JunctionModel.getAll();
    for (const row of rows) {
      const def = toSimDef(row);
      const durations = await PhaseDurationModel.getByJunctionId(row.id);
      this.defs.set(row.id, def);
      this.states.set(
        row.id,
        createSimState(def, {
          thru: durations?.thru ?? DEFAULT_DURATIONS.thru,
          left: durations?.left ?? DEFAULT_DURATIONS.left,
          yellow: durations?.yellow ?? DEFAULT_DURATIONS.yellow,
          allred: durations?.allred ?? DEFAULT_DURATIONS.allred,
          // The column is a 0-1 fraction; the engine works in percent.
          truck: (durations?.truck_share ?? DEFAULT_DURATIONS.truck / 100) * 100,
          demand: [],
          // Seeded from the junction id so a restart replays the same traffic.
          seed: hashSeed(row.id),
        })
      );
    }
    logger.info({ junctions: this.defs.size }, 'simulation server initialised');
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
    if (!config?.enabled || !config.api_key) return;

    this.reviewing = true;
    try {
      const now = Date.now();
      for (const [id, S] of this.states) {
        if (S.ctl.mode !== 'ai') continue;
        if (now - (this.lastReviewAt.get(id) ?? 0) < config.review_interval_s * 1000) continue;
        this.lastReviewAt.set(id, now);
        await reviewJunction(S);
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
    if (!S) return null;
    const outcome = await reviewJunction(S);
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
    this.accumulator += Math.min((now - this.lastTickAt) / 1000, 0.5);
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

    void MetricsModel.insertSnapshot({
      junctionId: id,
      simT: S.simT,
      phase: S.ctl.phase,
      interval: S.ctl.interval,
      queues,
      waitAvg: S.stats.served > 0 ? S.stats.waitSum / S.stats.served : 0,
      waitMax: S.stats.waitMax,
      served: S.stats.served,
      pedActive: S.ctl.pedActive || S.ctl.pedPending,
      preemptActive: S.ctl.preempt !== null,
    }).catch((err) => {
      logger.error({ err, junctionId: id }, 'failed to record metrics');
    });
  }

  has(id: string): boolean {
    return this.states.has(id);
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
    phase: number;
    interval: string;
    queues: number[];
    served: number;
    waitAvg: number;
  }[] {
    return [...this.states.entries()].map(([id, S]) => ({
      id,
      phase: S.ctl.phase,
      interval: S.ctl.interval,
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
  apply(
    id: string,
    command: SimCommand
  ): { ok: true; status: unknown } | { ok: false; reason: string } {
    const S = this.states.get(id);
    if (!S) return { ok: false, reason: `unknown junction: ${id}` };

    switch (command.kind) {
      case 'setMode':
        S.ctl.mode = command.mode;
        return { ok: true, status: { mode: command.mode } };

      case 'forcePhase': {
        const phase = command.phase;
        if (!Number.isInteger(phase) || phase < 0 || phase >= S.J.phases.length) {
          return { ok: false, reason: 'phase out of range' };
        }
        S.ctl.phase = phase;
        S.ctl.interval = 'G';
        S.ctl.t = 0;
        S.ctl.resting = false;
        return { ok: true, status: { phase } };
      }

      case 'advancePhase':
        if (S.ctl.interval === 'G') termGreen(S);
        else nextPhase(S);
        return { ok: true, status: { phase: S.ctl.phase } };

      case 'pedCall': {
        const side = command.side;
        if (!Number.isInteger(side) || side < 0 || side >= S.J.legs.length) {
          return { ok: false, reason: 'side out of range' };
        }
        S.ctl.pedPending = true;
        S.ctl.pedSide = side;
        return { ok: true, status: { side } };
      }

      case 'preempt': {
        const leg = command.leg;
        if (!Number.isInteger(leg) || leg < 0 || leg >= S.J.legs.length) {
          return { ok: false, reason: 'leg out of range' };
        }
        if (S.ctl.preempt) {
          return { ok: false, reason: 'preemption already active' };
        }
        preemptFor(S, leg);
        return { ok: true, status: { leg } };
      }

      case 'reset': {
        const fresh = createSimState(S.J, {
          thru: S.G.thru,
          left: S.G.left,
          yellow: S.G.yellow,
          allred: S.G.allred,
          truck: S.G.truck,
          demand: [],
          seed: hashSeed(id),
        });
        this.states.set(id, fresh);
        return { ok: true, status: {} };
      }

      case 'setTiming': {
        if (command.thru !== undefined) S.G.thru = command.thru;
        if (command.left !== undefined) S.G.left = command.left;
        if (command.yellow !== undefined) S.G.yellow = command.yellow;
        if (command.allred !== undefined) S.G.allred = command.allred;
        return {
          ok: true,
          status: { thru: S.G.thru, left: S.G.left, yellow: S.G.yellow, allred: S.G.allred },
        };
      }

      case 'setDemand': {
        const demand = command.demand.map((d) => Math.max(0, Math.min(120, d)));
        this.demand.set(id, demand);
        S.G.demand = demand;
        return { ok: true, status: { demand } };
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
