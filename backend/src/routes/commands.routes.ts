import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { auditRunner } from '../engine/auditRunner';
import { EventLogModel } from '../models/eventLog.model';
import { AuditModel } from '../models/audit.model';
import { requireJunctionControl } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';
import { logger } from '../config/logger';
import { MetricsModel } from '../models/metrics.model';
import type { Command } from '../engine/junctionEngine';

const router = Router();

const idParamSchema = z.object({ id: z.string().min(1).max(32) });

const setModeSchema = z.object({ mode: z.enum(['fixed', 'actuated', 'manual']) });
const preemptSchema = z.object({ leg: z.number().int().min(0).max(15) });
const pedCallSchema = z.object({ side: z.number().int().min(0).max(15) });
const forcePhaseSchema = z.object({ phase: z.number().int().min(0).max(15) });
// Tight allowlist: unknown keys are rejected (no smuggling of extra fields
// into the metrics table), every number is bounded, queue length is capped
// (junction_def allows at most 8 legs), and all numeric fields are checked
// before they reach the DB. `pushedAt` is accepted for compatibility but is
// never used as a database timestamp — the DB supplies recorded_at itself.
const clientSnapshotSchema = z
  .object({
    junctionId: z.string().regex(/^[a-z0-9_-]{1,32}$/),
    simT: z.number().min(0).max(1e9),
    phase: z.number().int().min(0).max(15),
    interval: z.enum(['G', 'Y', 'R', 'WALK']),
    resting: z.boolean().default(false),
    pedPending: z.boolean().default(false),
    pedActive: z.boolean().default(false),
    preempt: z
      .object({
        k: z.number().int().min(0).max(15),
        evId: z.string().max(64),
      })
      .nullable()
      .default(null),
    queues: z.array(z.number().int().min(0).max(2000)).max(16),
    served: z.number().int().min(0).max(1e9),
    waitAvg: z.number().min(0).max(1e6),
    waitMax: z.number().min(0).max(1e6),
    pushedAt: z.number().int().min(0).max(8640000000000000),
  })
  .strict();

// One metrics row per junction every METRICS_MIN_INTERVAL_MS. The desk
// pushes every 5s; this bounds how much a buggy or hostile authenticated
// client can write into the history table. The audit snapshot itself is
// still accepted on every request.
const METRICS_MIN_INTERVAL_MS = 2000;
const lastMetricAt = new Map<string, number>();

async function recordMetrics(id: string, snap: z.infer<typeof clientSnapshotSchema>) {
  const now = Date.now();
  if (now - (lastMetricAt.get(id) ?? 0) < METRICS_MIN_INTERVAL_MS) return;
  lastMetricAt.set(id, now);
  try {
    await MetricsModel.insertSnapshot(snap);
  } catch (err) {
    // Never return DB internals to the caller; log with request context only.
    logger.error({ err, junctionId: id }, '[metrics] failed to persist snapshot');
  }
}

export {
  idParamSchema,
  setModeSchema,
  preemptSchema,
  pedCallSchema,
  forcePhaseSchema,
  clientSnapshotSchema,
};

/** The controller state a command is about to change, for the audit trail. */
function stateOf(junctionId: string): unknown {
  const engine = auditRunner.getEngines().get(junctionId);
  if (!engine) return null;
  const snapshot = engine.snapshot();
  return { phase: snapshot.phase, interval: snapshot.interval, mode: engine.mode };
}

/** Log a command to event_log (tag='sys'), record it in the audit trail, and ack. */
async function logAndAck(
  req: Request,
  junctionId: string,
  action: string,
  body: unknown,
  res: Response,
  before: unknown,
  status: Record<string, unknown> = {}
): Promise<void> {
  await EventLogModel.append(
    junctionId,
    auditRunner.getEngines().get(junctionId)?.simT ?? 0,
    'sys',
    `${action}: ${JSON.stringify(body)}`
  );

  await AuditModel.append({
    actorId: req.user?.id ?? null,
    actorRole: req.user?.role ?? null,
    junctionId,
    action: `command.${action.toLowerCase()}`,
    before,
    after: status,
  });

  res.json({ ok: true, status });
}

function applyOrRespond(junctionId: string, cmd: Command, res: Response): boolean {
  const result = auditRunner.applyCommand(junctionId, cmd);
  if (!result.ok) {
    res.status(400).json({ ok: false, reason: result.reason });
    return false;
  }
  return true;
}

/** Rejects the request when the junction is unknown, before any state is touched. */
function junctionExists(junctionId: string, res: Response): boolean {
  if (!auditRunner.getEngines().has(junctionId)) {
    res.status(404).json({ ok: false, reason: 'junction not found' });
    return false;
  }
  return true;
}

router.post(
  '/:id/reset',
  requireJunctionControl,
  validate({ params: idParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    if (!junctionExists(id, res)) return;
    const before = stateOf(id);
    if (!applyOrRespond(id, { kind: 'reset' }, res)) return;
    await logAndAck(req, id, 'RESET', req.body ?? {}, res, before);
  })
);

router.post(
  '/:id/set-mode',
  requireJunctionControl,
  validate({ params: idParamSchema, body: setModeSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const body = req.body as z.infer<typeof setModeSchema>;
    if (!junctionExists(id, res)) return;
    const before = stateOf(id);
    if (!applyOrRespond(id, { kind: 'setMode', mode: body.mode }, res)) return;
    await logAndAck(req, id, 'SET_MODE', body, res, before, { mode: body.mode });
  })
);

router.post(
  '/:id/preempt',
  requireJunctionControl,
  validate({ params: idParamSchema, body: preemptSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const body = req.body as z.infer<typeof preemptSchema>;
    if (!junctionExists(id, res)) return;
    const before = stateOf(id);
    if (!applyOrRespond(id, { kind: 'preempt', leg: body.leg }, res)) return;
    await logAndAck(req, id, 'PREEMPT', body, res, before, { leg: body.leg });
  })
);

router.post(
  '/:id/ped-call',
  requireJunctionControl,
  validate({ params: idParamSchema, body: pedCallSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const body = req.body as z.infer<typeof pedCallSchema>;
    if (!junctionExists(id, res)) return;
    const before = stateOf(id);
    if (!applyOrRespond(id, { kind: 'pedCall', side: body.side }, res)) return;
    await logAndAck(req, id, 'PED_CALL', body, res, before, { side: body.side });
  })
);

router.post(
  '/:id/force-phase',
  requireJunctionControl,
  validate({ params: idParamSchema, body: forcePhaseSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const body = req.body as z.infer<typeof forcePhaseSchema>;
    if (!junctionExists(id, res)) return;
    const before = stateOf(id);
    if (!applyOrRespond(id, { kind: 'forcePhase', phase: body.phase }, res)) return;
    await logAndAck(req, id, 'FORCE_PHASE', body, res, before, { phase: body.phase });
  })
);

// The simulator pushes its own state. It is telemetry rather than an operator
// command, so it is not written to the audit trail — but it does persist
// metrics and can fabricate a junction's history, so it is gated on junction
// control exactly like a command.
router.post(
  '/:id/snapshot',
  requireJunctionControl,
  validate({ params: idParamSchema, body: clientSnapshotSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as z.infer<typeof idParamSchema>;
    const body = clientSnapshotSchema.parse(req.body);
    if (body.junctionId !== id) {
      res.status(400).json({ ok: false, reason: 'junctionId mismatch' });
      return;
    }
    if (!junctionExists(id, res)) return;
    auditRunner.pushClientSnapshot(body);
    await recordMetrics(id, body);
    res.json({ ok: true });
  })
);

export default router;
