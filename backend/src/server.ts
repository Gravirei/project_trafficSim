import http from 'http';
import app from './app';
import { initializeWebSocket } from './websocket/liveSocket';
import pool from './config/db';
import { ensureDatabaseReady } from './config/initDb';
import { MetricsModel } from './models/metrics.model';
import { alertEngine } from './engine/alertEngine';
import { env } from './config/env';
import { logger } from './config/logger';
import { simServer } from './engine/simServer';
import { manualIdleWatch } from './engine/manualIdleWatch';
import { deviceSimulator } from './engine/deviceSimulator';
import { AiModel } from './models/ai.model';
import { startSummaryJob } from './lib/ai/summaryJob';
import { startActionSweep } from './lib/ai/actionSweep';

const PORT = env.PORT;

const server = http.createServer(app);

initializeWebSocket(server, env.CORS_ORIGIN);

async function start(): Promise<void> {
  try {
    const result = await pool.query('SELECT NOW()');
    logger.info({ time: result.rows[0].now }, 'Database connected');
    await ensureDatabaseReady();

    // One authoritative simulation per junction, ticking on the server. Every
    // viewer of a junction sees the same state.
    await simServer.initialize();
    simServer.start();
    simServer.startReviews();
    simServer.startAnalysers();

    await deviceSimulator.initialize();
    deviceSimulator.start();
    simServer.startAlerts();

    // A junction left in manual mode holds its phase for as long as nobody is
    // at it: warn, then hand it back to adaptive control.
    manualIdleWatch.start();

    // Yesterday's per-junction totals, at ten past midnight in Rajshahi.
    startSummaryJob();

    // The cards nobody came back to, so their rows stop reading as pending.
    startActionSweep();

    // The AI key is supplied by the environment so deployment does not need a
    // manual step through the admin screen. An existing key is never
    // overwritten, so rotating it stays a deliberate act.
    // A pre-V019 plaintext key is encrypted on the first start after the
    // migration, and never read again.
    if (await AiModel.migrateLegacyKey()) {
      logger.info('AI key migrated to encrypted storage');
    }

    // The key is supplied by the environment so deployment does not need a
    // manual step through the admin screen. An existing key is never
    // overwritten, so rotating it stays a deliberate act.
    const envKey = process.env.AI_API_KEY?.trim();
    if (envKey) {
      const existing = await AiModel.getConfig();
      if (existing && !existing.apiKey) {
        await AiModel.updateConfig({ apiKey: envKey });
        logger.info('AI key seeded from the environment');
      }
    }

    server.listen(PORT, () => {
      logger.info(`Traffic Signal Simulation Server listening on port ${PORT}`);
      logger.info(`REST API:   http://localhost:${PORT}/api`);
      logger.info(`WebSocket:  ws://localhost:${PORT}`);
      logger.info(`Health:     http://localhost:${PORT}/api/health`);
    });

    // Operator metrics are kept for seven days, matching the widest window
    // /api/history accepts. Runs hourly.
    const METRICS_RETENTION_HOURS = 24 * 7;
    const ALERT_RETENTION_DAYS = 7;
    const retentionInterval = setInterval(
      async () => {
        try {
          const m = await MetricsModel.purgeOlderThan(METRICS_RETENTION_HOURS);
          // Resolved alerts are kept for a week so an operator can review what
          // happened, then dropped so the table does not grow without bound.
          const a = await alertEngine.purgeResolvedOlderThan(ALERT_RETENTION_DAYS);
          logger.info({ m, a }, 'Retention cleanup completed');
        } catch (err: unknown) {
          logger.error({ err }, 'Retention cleanup error');
        }
      },
      60 * 60 * 1000
    );

    const shutdown = async (signal: string): Promise<void> => {
      logger.info({ signal }, 'Shutting down gracefully');
      clearInterval(retentionInterval);
      manualIdleWatch.stop();
      simServer.stop();
      deviceSimulator.stop();
      server.close(async () => {
        try {
          await pool.end();
          logger.info('Database pool closed');
        } catch (e) {
          logger.error({ e }, 'Error closing pool');
        }
        process.exit(0);
      });
      setTimeout(() => {
        logger.warn('Forced shutdown after timeout');
        process.exit(1);
      }, 10_000).unref();
    };

    process.on('SIGTERM', () => void shutdown('SIGTERM'));
    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('unhandledRejection', (reason) => {
      logger.error({ reason }, 'Unhandled Rejection');
    });
    process.on('uncaughtException', (err) => {
      logger.fatal({ err }, 'Uncaught Exception');
      process.exit(1);
    });
  } catch (err: unknown) {
    logger.fatal({ err }, 'Failed to start server');
    process.exit(1);
  }
}

void start();
