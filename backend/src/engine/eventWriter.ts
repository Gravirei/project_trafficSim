import type { LogTag } from './sim/types';

/**
 * Batches controller log entries into `event_log`.
 *
 * `phase` is deliberately excluded: every phase change is already in the
 * snapshots, and writing them would flood the table with rows nobody reads.
 * The rest — preemption, pedestrian calls, mode changes and controller
 * system messages — are what the History event stream and the chart
 * annotations are built from.
 */

export const PERSISTED_TAGS: readonly LogTag[] = ['ev', 'ped', 'mode', 'sys'];

export interface EventRow {
  junctionId: string;
  simT: number;
  tag: LogTag;
  msg: string;
}

export type EventSink = (rows: EventRow[]) => Promise<void>;

export class EventWriter {
  private buffer: EventRow[] = [];
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> | null = null;

  constructor(
    private readonly sink: EventSink,
    private readonly flushEveryMs = 3000,
    private readonly maxBatch = 500
  ) {}

  /** Drops anything not worth a row. Returns true when the entry was kept. */
  push(junctionId: string, entry: { simT: number; tag: LogTag; msg: string }): boolean {
    if (!PERSISTED_TAGS.includes(entry.tag)) return false;
    this.buffer.push({ junctionId, simT: entry.simT, tag: entry.tag, msg: entry.msg });
    if (this.buffer.length >= this.maxBatch) void this.flush();
    return true;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.flush(), this.flushEveryMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.flush();
  }

  /** Writes whatever is buffered. Never per tick: the caller decides when. */
  async flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    const rows = this.buffer;
    if (rows.length === 0) return;
    this.buffer = [];
    this.flushing = this.sink(rows)
      .catch(() => {
        // A dropped batch is better than a stalled simulation loop; the next
        // flush carries on as if nothing happened.
      })
      .finally(() => {
        this.flushing = null;
      });
    return this.flushing;
  }

  get pending(): number {
    return this.buffer.length;
  }
}
