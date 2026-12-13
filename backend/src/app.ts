import express, { Request } from 'express';
import helmet from 'helmet';
import compression from 'compression';
import pinoHttp from 'pino-http';
import { stdSerializers } from 'pino';

import { corsMiddleware } from './middleware/cors';
import { requestId } from './middleware/requestId';
import { generalRateLimiter } from './middleware/rateLimit';
import { authenticate, requireUsableAccount } from './middleware/auth';
import authRoutes from './routes/auth.routes';
import preferencesRoutes from './routes/preferences.routes';
import historyRoutes from './routes/history.routes';
import analyticsRoutes from './routes/analytics.routes';
import junctionsRoutes from './routes/junctions.routes';
import timingRoutes from './routes/timing.routes';
import commandsRoutes from './routes/commands.routes';
import telemetryRoutes from './routes/telemetry.routes';
import adminRoutes from './routes/admin.routes';
import auditRoutes from './routes/audit.routes';
import aiRoutes from './routes/ai.routes';
import devicesRoutes from './routes/devices.routes';
import alertsRoutes from './routes/alerts.routes';
import experimentsRoutes from './routes/experiments.routes';
import inboxRoutes from './routes/inbox.routes';
import aiActionsRoutes from './routes/aiActions.routes';
import inviteRoutes from './routes/invite.routes';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { logger } from './config/logger';
import { setupOpenApi } from './config/openapi';
import pool from './config/db';

const app = express();

/** An invite token travels in the URL, and it must never reach the log. */
function redactInviteToken(url: string): string {
  return url.replace(/(\/api\/invite\/)[^/?#]+/i, '$1[redacted]');
}

// Security & observability
app.use(helmet());
app.use(requestId);
app.use(compression());
app.use(
  pinoHttp({
    logger,
    customProps: (req) => ({ requestId: (req as Request).requestId }),
    autoLogging: true,
    serializers: {
      req: (req) => ({
        ...stdSerializers.req(req),
        url: redactInviteToken(String(req.url ?? '')),
      }),
    },
  })
);
app.use(corsMiddleware);
app.use(express.json({ limit: '100kb' }));

app.use(generalRateLimiter);

// Health checks (public, no auth)
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString(), uptime: process.uptime() });
});

app.get('/api/ready', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ready', timestamp: new Date().toISOString() });
  } catch {
    res.status(503).json({ status: 'not_ready', timestamp: new Date().toISOString() });
  }
});

// Auth Routes (Public)
app.use('/api/auth', authRoutes);

// A reader's own language and theme. Only `authenticate`: an account held on
// its forced password change still has to read the form it must fill in.
app.use('/api/me/preferences', authenticate, preferencesRoutes);

// Protected routes. `requireUsableAccount` holds an account that still owes a
// forced password change on every endpoint except the ones under /api/auth.
const protectedMiddleware = [authenticate, requireUsableAccount];

app.use('/api/history', ...protectedMiddleware, historyRoutes);
app.use('/api/analytics', ...protectedMiddleware, analyticsRoutes);
app.use('/api/junctions', ...protectedMiddleware, junctionsRoutes);
app.use('/api/timing', ...protectedMiddleware, timingRoutes);
app.use('/api/commands', ...protectedMiddleware, commandsRoutes);
app.use('/api/telemetry', ...protectedMiddleware, telemetryRoutes);
app.use('/api/audit', ...protectedMiddleware, auditRoutes);
app.use('/api/admin', ...protectedMiddleware, adminRoutes);
app.use('/api/ai', ...protectedMiddleware, aiRoutes);
app.use('/api/devices', ...protectedMiddleware, devicesRoutes);
app.use('/api/alerts', ...protectedMiddleware, alertsRoutes);
app.use('/api/experiments', ...protectedMiddleware, experimentsRoutes);
app.use('/api/inbox', ...protectedMiddleware, inboxRoutes);
app.use('/api/ai/actions', ...protectedMiddleware, aiActionsRoutes);
// Accepting an invite is the one endpoint that cannot require an account.
app.use('/api/invite', inviteRoutes);

// The API surface is not public: an unauthenticated visitor should not be able
// to enumerate every endpoint. Mounted after the rate limiter and behind auth.
setupOpenApi(app, [authenticate, requireUsableAccount]);

// 404 + Global error handler
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
