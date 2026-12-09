/**
 * A small junction model that follows the same rules as the real controller in
 * `backend/src/engine/sim/controller.ts` and the safety bounds in
 * `backend/src/lib/ai/safety.ts`. The marketing page makes claims about how
 * green time is shared, so the model that illustrates them has to be the same
 * one the product runs — not a decorative approximation.
 *
 * Nothing in here touches the DOM.
 */

export const APPROACHES = ['N', 'E', 'S', 'W'] as const;
export type Approach = (typeof APPROACHES)[number];

export type ControlMode = 'fixed' | 'adaptive';
export type Interval = 'G' | 'Y' | 'R';

export const TIMING = {
  plan: 20,
  minGreen: 5,
  maxGreen: 60,
  yellow: 3,
  allred: 2,
  headway: 2.0,
  speed: 22,
} as const;

/** English approach names, used only in the controller log lines. */
export const APPROACH_LOG_NAMES: Record<Approach, string> = {
  N: 'North',
  E: 'East',
  S: 'South',
  W: 'West',
};

export const CAR_COLORS = [
  '#a6f0e6',
  '#e88ac6',
  '#dcd9fa',
  '#ffffff',
  '#f2d06b',
  '#8fa2ff',
] as const;

/** Distance, in canvas pixels, a queued car sits from the stop bar when it arrives. */
export const SPAWN_DISTANCE = 86;

/** Simulation seconds per real second. */
export const SIM_SPEED = 3;

/** Deterministic mulberry32. Same seed, same traffic. */
export function rng(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Arrival {
  a: Approach;
  c: string;
}

/** Arrival rates per approach. The heavy approach rotates every 90 sim-seconds. */
const DEMAND_PATTERN: readonly Record<Approach, number>[] = [
  { N: 0.2, E: 0.05, S: 0.07, W: 0.02 },
  { N: 0.06, E: 0.18, S: 0.03, W: 0.05 },
  { N: 0.05, E: 0.04, S: 0.17, W: 0.07 },
];

export class Demand {
  private readonly random: () => number;
  private t = 0;

  constructor(seed: number) {
    this.random = rng(seed);
  }

  /** Advances the clock by `dt` sim-seconds and returns the vehicles that arrived. */
  tick(dt: number): Arrival[] {
    this.t += dt;
    const rates = DEMAND_PATTERN[Math.floor(this.t / 90) % DEMAND_PATTERN.length];
    const out: Arrival[] = [];
    for (const a of APPROACHES) {
      if (this.random() < rates[a] * dt) {
        out.push({ a, c: CAR_COLORS[Math.floor(this.random() * CAR_COLORS.length)] });
      }
    }
    return out;
  }
}

export interface QueuedCar {
  d: number;
  c: string;
  born: number;
}

export interface CrossingCar {
  a: Approach;
  d: number;
  c: string;
}

export class Junction {
  readonly mode: ControlMode;
  t = 0;
  readonly q: Record<Approach, QueuedCar[]>;
  crossing: CrossingCar[] = [];
  phase = 0;
  interval: Interval = 'G';
  /** Seconds spent in the current interval. */
  it = 0;
  lastDep = -99;
  resting = false;
  served = 0;
  waitSum = 0;
  readonly logs: string[] = [];

  constructor(mode: ControlMode) {
    this.mode = mode;
    this.q = { N: [], E: [], S: [], W: [] };
    this.log('PHASE 1 — NORTH · GREEN');
  }

  /** Appends a controller log line. Public so a control can explain itself. */
  log(message: string): void {
    const s = 7 * 3600 + Math.floor(this.t);
    const hh = String(Math.floor(s / 3600)).padStart(2, '0');
    const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    this.logs.push(`${hh}:${mm}:${ss}  ${message}`);
    if (this.logs.length > 4) this.logs.shift();
  }

  queue(i: number): number {
    return this.q[APPROACHES[i]].length;
  }

  total(): number {
    let n = 0;
    for (const a of APPROACHES) n += this.q[a].length;
    return n;
  }

  /**
   * How long phase `i` may hold green. Adaptive shares the plan by lane
   * density and clamps the result; fixed always returns the plan.
   */
  greenFor(i: number): number {
    if (this.mode === 'fixed') return TIMING.plan;
    const total = this.total();
    if (total === 0) return Math.min(Math.max(TIMING.plan, TIMING.minGreen), TIMING.maxGreen);
    const share = this.queue(i) / (total / APPROACHES.length);
    return Math.min(Math.max(TIMING.plan * share, TIMING.minGreen), TIMING.maxGreen);
  }

  /** The longest queue other than the current phase; sequence order if nothing waits. */
  longest(): number {
    let best = -1;
    let bestQueue = 0;
    for (let i = 0; i < APPROACHES.length; i++) {
      if (i === this.phase) continue;
      if (this.queue(i) > bestQueue) {
        bestQueue = this.queue(i);
        best = i;
      }
    }
    return best >= 0 ? best : (this.phase + 1) % APPROACHES.length;
  }

  add(a: Approach, c: string): void {
    this.q[a].push({ d: SPAWN_DISTANCE, c, born: this.t });
  }

  surge(a: Approach, n: number): void {
    for (let k = 0; k < n; k++) this.add(a, CAR_COLORS[k % CAR_COLORS.length]);
  }

  private termGreen(reason?: string): void {
    if (reason) this.log(reason);
    this.interval = 'Y';
    this.it = 0;
  }

  private nextPhase(): void {
    const p = this.mode === 'fixed' ? (this.phase + 1) % APPROACHES.length : this.longest();
    this.phase = p;
    this.interval = 'G';
    this.it = 0;
    this.resting = this.mode !== 'fixed' && this.queue(p) === 0;
    this.log(`PHASE ${p + 1} — ${APPROACH_LOG_NAMES[APPROACHES[p]].toUpperCase()} · GREEN`);
  }

  step(dt: number, arrivals: readonly Arrival[]): void {
    this.t += dt;
    this.it += dt;
    for (const v of arrivals) this.add(v.a, v.c);

    for (const a of APPROACHES) {
      this.q[a].forEach((car, i) => {
        car.d = Math.max(i * 8, car.d - TIMING.speed * dt);
      });
    }
    for (const car of this.crossing) car.d -= TIMING.speed * 1.3 * dt;
    this.crossing = this.crossing.filter((c) => c.d > -SPAWN_DISTANCE);

    const a = APPROACHES[this.phase];
    const plan = this.greenFor(this.phase);
    if (this.interval === 'G') {
      const front = this.q[a][0];
      if (front && front.d <= 0.5 && this.t - this.lastDep >= TIMING.headway) {
        this.q[a].shift();
        this.crossing.push({ a, d: 0, c: front.c });
        this.lastDep = this.t;
        this.served++;
        this.waitSum += Math.max(0, this.t - front.born - SPAWN_DISTANCE / TIMING.speed);
      }
      if (this.mode === 'fixed') {
        if (this.it >= plan) this.termGreen();
      } else if (this.it >= Math.min(TIMING.minGreen, plan)) {
        const others = this.total() - this.q[a].length;
        if (this.q[a].length === 0) {
          if (others > 0) {
            this.termGreen(
              this.resting ? 'REST ENDED — NEW DEMAND' : 'GAP-OUT — NO FURTHER DEMAND'
            );
          } else if (!this.resting) {
            this.resting = true;
            this.log('REST IN GREEN — NO DEMAND');
          }
        } else {
          this.resting = false;
          if (this.it >= plan) this.termGreen('MAX-OUT — GREEN LIMIT REACHED');
        }
      }
    } else if (this.interval === 'Y') {
      if (this.it >= TIMING.yellow) {
        this.interval = 'R';
        this.it = 0;
      }
    } else if (this.it >= TIMING.allred) {
      this.nextPhase();
    }
  }

  /**
   * Average wait over cars already served *and* cars still queued. Counting
   * only the served would flatter a controller that leaves everyone waiting.
   */
  avgWait(): number {
    let sum = this.waitSum;
    let n = this.served;
    for (const a of APPROACHES) {
      for (const c of this.q[a]) {
        sum += Math.max(0, this.t - c.born - SPAWN_DISTANCE / TIMING.speed);
        n++;
      }
    }
    return n ? sum / n : 0;
  }
}
