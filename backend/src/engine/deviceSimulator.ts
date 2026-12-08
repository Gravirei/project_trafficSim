import pool from '../config/db';
import { JunctionModel } from '../models/junction.model';
import { logger } from '../config/logger';

/**
 * Models the field cabinet each junction depends on.
 *
 * There is no hardware, so this is a model: it emits heartbeats, tracks mains
 * or battery power, and fails detector loops at a plausible rate. The point is
 * that fleet health and the alert engine read a real stream with real state
 * transitions, rather than a literal in the frontend.
 *
 * `ControllerAdapter` is where a real controller would connect; this is the
 * device beside it.
 */

const TICK_MS = 5_000;

/** Firmware builds in circulation. A cabinet sits on one until it is patched. */
const FIRMWARE = ['v4.2.1', 'v4.2.0', 'v4.1.8', 'v4.2.2'];
/** Chance per tick that a healthy device develops a fault. */
const FAULT_RATE = 0.012;
/** Chance per tick that a faulted device recovers. */
const RECOVERY_RATE = 0.08;

export interface DeviceRow {
  junction_id: string;
  cabinet_id: string;
  firmware: string;
  comms_state: 'online' | 'degraded' | 'offline';
  power_state: 'mains' | 'battery';
  last_heartbeat: string;
  detector_faults: number;
  detector_total: number;
}

export class DeviceSimulator {
  private timer: NodeJS.Timeout | null = null;

  /** Creates a cabinet and one detector per approach for every junction. */
  async initialize(): Promise<void> {
    const junctions = await JunctionModel.getAll();
    for (const junction of junctions) {
      // Deterministic per junction so a re-seed does not reshuffle versions.
      const firmware = FIRMWARE[hashCode(junction.id) % FIRMWARE.length];
      await pool.query(
        `INSERT INTO devices (junction_id, cabinet_id, firmware)
         VALUES ($1, $2, $3) ON CONFLICT (junction_id) DO NOTHING`,
        [junction.id, `CAB-${junction.code}`, firmware]
      );
      for (let leg = 0; leg < junction.legs; leg++) {
        await pool.query(
          `INSERT INTO detectors (junction_id, leg) VALUES ($1, $2)
           ON CONFLICT (junction_id, leg) DO NOTHING`,
          [junction.id, leg]
        );
      }
    }
    logger.info({ junctions: junctions.length }, 'device simulator initialised');
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(
      () => void this.tick().catch((err) => logger.error({ err }, 'device simulator tick failed')),
      TICK_MS
    );
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One round of heartbeats, faults and recoveries. */
  async tick(): Promise<void> {
    const devices = await pool.query<{
      junction_id: string;
      comms_state: string;
      power_state: string;
    }>('SELECT junction_id, comms_state, power_state FROM devices');

    for (const device of devices.rows) {
      const healthy = device.comms_state === 'online' && device.power_state === 'mains';

      if (healthy && Math.random() < FAULT_RATE) {
        // Mains loss is rarer than a comms problem, and offline is rarer still.
        const roll = Math.random();
        if (roll < 0.5) {
          await pool.query(
            `UPDATE devices SET comms_state = 'degraded', updated_at = NOW() WHERE junction_id = $1`,
            [device.junction_id]
          );
        } else if (roll < 0.75) {
          await pool.query(
            `UPDATE devices SET comms_state = 'offline', updated_at = NOW() WHERE junction_id = $1`,
            [device.junction_id]
          );
        } else {
          await pool.query(
            `UPDATE devices SET power_state = 'battery', updated_at = NOW() WHERE junction_id = $1`,
            [device.junction_id]
          );
        }
      } else if (!healthy && Math.random() < RECOVERY_RATE) {
        await pool.query(
          `UPDATE devices
              SET comms_state = 'online', power_state = 'mains', last_heartbeat = NOW(), updated_at = NOW()
            WHERE junction_id = $1`,
          [device.junction_id]
        );
      } else if (device.comms_state !== 'offline') {
        // A reachable cabinet heartbeats; an offline one does not, which is what
        // makes a comms-loss alert meaningful.
        await pool.query('UPDATE devices SET last_heartbeat = NOW() WHERE junction_id = $1', [
          device.junction_id,
        ]);
      }

      await this.tickDetectors(device.junction_id);
    }
  }

  private async tickDetectors(junctionId: string): Promise<void> {
    const detectors = await pool.query<{ leg: number; state: string }>(
      'SELECT leg, state FROM detectors WHERE junction_id = $1',
      [junctionId]
    );

    for (const detector of detectors.rows) {
      if (detector.state === 'ok' && Math.random() < FAULT_RATE) {
        await pool.query(
          `UPDATE detectors SET state = 'fault', changed_at = NOW()
            WHERE junction_id = $1 AND leg = $2`,
          [junctionId, detector.leg]
        );
      } else if (detector.state === 'fault' && Math.random() < RECOVERY_RATE) {
        await pool.query(
          `UPDATE detectors SET state = 'ok', changed_at = NOW()
            WHERE junction_id = $1 AND leg = $2`,
          [junctionId, detector.leg]
        );
      }
    }
  }

  async fleet(): Promise<DeviceRow[]> {
    const result = await pool.query<DeviceRow>(
      `SELECT d.junction_id, d.cabinet_id, d.firmware, d.comms_state, d.power_state,
              d.last_heartbeat,
              (SELECT count(*) FROM detectors t
                WHERE t.junction_id = d.junction_id AND t.state = 'fault')::int AS detector_faults,
              (SELECT count(*) FROM detectors t
                WHERE t.junction_id = d.junction_id)::int AS detector_total
         FROM devices d
        ORDER BY d.junction_id`
    );
    return result.rows;
  }

  async forJunction(junctionId: string): Promise<DeviceRow | null> {
    const result = await pool.query<DeviceRow>(
      `SELECT d.junction_id, d.cabinet_id, d.firmware, d.comms_state, d.power_state,
              d.last_heartbeat,
              (SELECT count(*) FROM detectors t
                WHERE t.junction_id = d.junction_id AND t.state = 'fault')::int AS detector_faults,
              (SELECT count(*) FROM detectors t
                WHERE t.junction_id = d.junction_id)::int AS detector_total
         FROM devices d WHERE d.junction_id = $1`,
      [junctionId]
    );
    return result.rows[0] ?? null;
  }
}

function hashCode(value: string): number {
  let h = 0;
  for (let i = 0; i < value.length; i++) h = (h * 31 + value.charCodeAt(i)) >>> 0;
  return h;
}

export const deviceSimulator = new DeviceSimulator();
