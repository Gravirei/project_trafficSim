import { Router, Request, Response } from 'express';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import pool from '../config/db';
import { env } from '../config/env';
import { MaintainerModel } from '../models/maintainer.model';
import { UserModel } from '../models/user.model';
import { SubsystemModel } from '../models/subsystem.model';
import { AuditModel } from '../models/audit.model';
import { listMaintainers, maintainerDetail, describeAction } from '../lib/maintainers/roster';
import { buildCoverage, onDutyCounts } from '../lib/maintainers/coverage';
import { validateShifts } from '../lib/maintainers/shiftRules';
import { TEMPLATES, PERMISSIONS } from '../lib/maintainers/permissions';
import {
  SHIFT_KINDS,
  addDays,
  dhakaParts,
  shiftCovering,
  weekDays,
  weekStart,
} from '../lib/maintainers/time';
import { derivedStatus } from '../lib/maintainers/status';
import { disconnectUser } from '../websocket/liveSocket';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';
import { logger } from '../config/logger';

/**
 * The maintainer API: the roster, the coverage model, the schedule, leave,
 * invites and the activity feed.
 *
 * Every action is one endpoint with its own validation and its own audit
 * entry, because the assistant's maintainer tools will call the same ones.
 */

const router = Router();

const idParam = z.object({ id: z.coerce.number().int().positive() });

const zoneAssignment = z.object({
  zoneId: z.number().int().positive(),
  role: z.enum(['primary', 'backup']),
});

const patchSchema = z
  .object({
    fullName: z.string().trim().max(120).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    title: z.string().trim().max(80).nullable().optional(),
    zones: z.array(zoneAssignment).max(16).optional(),
    permissions: z
      .array(z.enum(['control', 'mode', 'manual', 'preempt']))
      .max(4)
      .optional(),
  })
  .strict();

const inviteSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    username: z.string().trim().min(3).max(50),
    email: z.string().email(),
    phone: z.string().trim().max(40).nullable().default(null),
    template: z.enum(['trainee', 'technician', 'senior']).default('technician'),
    zones: z.array(zoneAssignment).max(16).default([]),
    method: z.enum(['link', 'temp']).default('link'),
  })
  .strict();

const confirmSchema = z.object({ confirm: z.string().min(1).max(50) }).strict();

const shiftChange = z.object({
  userId: z.number().int().positive(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  kind: z.enum(['M', 'E', 'N']).nullable(),
});

const shiftsSchema = z.object({ changes: z.array(shiftChange).max(400) }).strict();

const leaveSchema = z
  .object({
    userId: z.number().int().positive(),
    fromDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    toDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    note: z.string().trim().max(300).nullable().default(null),
  })
  .strict()
  .refine((leave) => leave.toDay >= leave.fromDay, {
    message: 'The last day cannot be before the first',
    path: ['toDay'],
  });

/** A token an operator can paste into a URL, and the hash that is stored. */
function newInviteToken(): { token: string; hash: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** A temporary password an operator can hand over once. */
function newTemporaryPassword(): string {
  return crypto.randomBytes(12).toString('base64url');
}

/** A password nobody can guess, for an account that has not accepted yet. */
async function unusablePassword(): Promise<string> {
  return bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
}

function inviteUrl(token: string): string {
  // The invite page belongs to the console, not to the API, so the link is
  // built from the console's origin rather than the request's host.
  return `${env.CORS_ORIGIN.replace(/\/+$/, '')}/invite/${token}`;
}

/* --------------------------------------------------------------- the roster */

router.get(
  '/maintainers',
  asyncHandler(async (_req: Request, res: Response) => {
    res.json({ data: await listMaintainers() });
  })
);

router.get(
  '/maintainers/activity',
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ data: await activityFeed(req.query as Record<string, string>) });
  })
);

router.get(
  '/maintainers/:id',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    const detail = await maintainerDetail(id);
    if (!detail) {
      res.status(404).json({ error: 'Maintainer not found' });
      return;
    }
    res.json({ data: detail });
  })
);

router.patch(
  '/maintainers/:id',
  validate({ params: idParam, body: patchSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    const patch = req.body as z.infer<typeof patchSchema>;
    const actor = req.user!;

    const target = await MaintainerModel.findById(id);
    if (!target) {
      res.status(404).json({ error: 'Maintainer not found' });
      return;
    }

    const before = {
      profile: { fullName: target.full_name, phone: target.phone, title: target.title },
      zones: await MaintainerModel.zones(id),
      permissions: await UserModel.permissions(id),
    };

    if (patch.fullName !== undefined || patch.phone !== undefined || patch.title !== undefined) {
      await MaintainerModel.setProfile(id, {
        fullName: patch.fullName ?? target.full_name,
        phone: patch.phone ?? target.phone,
        title: patch.title ?? target.title,
      });
    }
    if (patch.zones) {
      const unknown = await unknownZones(patch.zones.map((zone) => zone.zoneId));
      if (unknown.length > 0) {
        res.status(400).json({ error: `Unknown zone: ${unknown.join(', ')}` });
        return;
      }
      await MaintainerModel.setZones(id, patch.zones);
    }
    if (patch.permissions) await UserModel.setPermissions(id, patch.permissions);

    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.maintainer_updated',
      before: { userId: id, ...before },
      after: { userId: id, ...patch },
    });

    res.json({ data: await maintainerDetail(id) });
  })
);

/* ------------------------------------------------------------- the lifecycle */

router.post(
  '/maintainers/invite',
  validate({ body: inviteSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof inviteSchema>;
    const actor = req.user!;

    if (await UserModel.findByEmail(body.email)) {
      res.status(409).json({ error: 'Email already registered' });
      return;
    }
    if (await UserModel.findByUsername(body.username)) {
      res.status(409).json({ error: 'Username already taken' });
      return;
    }
    const unknown = await unknownZones(body.zones.map((zone) => zone.zoneId));
    if (unknown.length > 0) {
      res.status(400).json({ error: `Unknown zone: ${unknown.join(', ')}` });
      return;
    }

    // An invited account has no usable password until the invite is accepted.
    const password = body.method === 'temp' ? newTemporaryPassword() : null;
    const created = await UserModel.create(
      body.username,
      body.email,
      password ? await bcrypt.hash(password, 10) : await unusablePassword(),
      'MAINTAINER',
      true
    );
    await MaintainerModel.setProfile(created.id, {
      fullName: body.fullName,
      phone: body.phone,
      title: null,
    });
    await MaintainerModel.setZones(created.id, body.zones);
    await UserModel.setPermissions(created.id, TEMPLATES[body.template]);

    let url: string | null = null;
    if (body.method === 'link') {
      const { token, hash } = newInviteToken();
      await pool.query(
        `INSERT INTO invite (user_id, token_hash, expires_at, created_by)
         VALUES ($1, $2, NOW() + INTERVAL '7 days', $3)`,
        [created.id, hash, actor.id]
      );
      url = inviteUrl(token);
    }

    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.maintainer_invited',
      // The method, never the token or the password.
      after: {
        userId: created.id,
        username: body.username,
        method: body.method,
        template: body.template,
      },
    });

    res.status(201).json({
      data: {
        maintainer: await maintainerDetail(created.id),
        // Shown once and never again.
        inviteUrl: url,
        temporaryPassword: password,
      },
    });
  })
);

router.post(
  '/maintainers/:id/invite/resend',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    const actor = req.user!;
    const target = await MaintainerModel.findById(id);
    if (!target) {
      res.status(404).json({ error: 'Maintainer not found' });
      return;
    }

    // The old invite stops working the moment a new one is issued.
    await pool.query(
      'UPDATE invite SET expires_at = NOW() WHERE user_id = $1 AND used_at IS NULL',
      [id]
    );
    const { token, hash } = newInviteToken();
    await pool.query(
      `INSERT INTO invite (user_id, token_hash, expires_at, created_by)
       VALUES ($1, $2, NOW() + INTERVAL '7 days', $3)`,
      [id, hash, actor.id]
    );

    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.maintainer_invite_resent',
      after: { userId: id, username: target.username },
    });

    res.json({ data: { inviteUrl: inviteUrl(token) } });
  })
);

router.post(
  '/maintainers/:id/suspend',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    const actor = req.user!;
    const target = await MaintainerModel.findById(id);
    if (!target) {
      res.status(404).json({ error: 'Maintainer not found' });
      return;
    }

    await UserModel.setStatus(id, 'suspended', actor.id);
    await UserModel.bumpTokenVersion(id);
    const dropped = await disconnectUser(id, 'account suspended');

    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.maintainer_suspended',
      after: { userId: id, username: target.username, socketsDropped: dropped },
    });

    res.json({ data: await maintainerDetail(id) });
  })
);

router.post(
  '/maintainers/:id/reactivate',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    const actor = req.user!;
    const target = await MaintainerModel.findById(id);
    if (!target) {
      res.status(404).json({ error: 'Maintainer not found' });
      return;
    }

    await UserModel.setStatus(id, 'active', null);

    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.maintainer_reactivated',
      after: { userId: id, username: target.username },
    });

    res.json({ data: await maintainerDetail(id) });
  })
);

router.post(
  '/maintainers/:id/sign-out-everywhere',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    const actor = req.user!;
    const target = await MaintainerModel.findById(id);
    if (!target) {
      res.status(404).json({ error: 'Maintainer not found' });
      return;
    }

    await UserModel.bumpTokenVersion(id);
    const dropped = await disconnectUser(id, 'signed out everywhere');

    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.maintainer_signed_out',
      after: { userId: id, username: target.username, socketsDropped: dropped },
    });

    res.json({ data: { socketsDropped: dropped } });
  })
);

router.post(
  '/maintainers/:id/reset-password',
  validate({ params: idParam }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    const actor = req.user!;
    const target = await MaintainerModel.findById(id);
    if (!target) {
      res.status(404).json({ error: 'Maintainer not found' });
      return;
    }

    const password = newTemporaryPassword();
    await UserModel.resetPassword(id, await bcrypt.hash(password, 10));
    await UserModel.bumpTokenVersion(id);
    await disconnectUser(id, 'password reset');

    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.maintainer_password_reset',
      // Never the password itself.
      after: { userId: id, username: target.username, mustChangePassword: true },
    });

    res.json({ data: { temporaryPassword: password } });
  })
);

router.delete(
  '/maintainers/:id',
  validate({ params: idParam, body: confirmSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParam>;
    const { confirm } = req.body as z.infer<typeof confirmSchema>;
    const actor = req.user!;

    const target = await MaintainerModel.findById(id);
    if (!target) {
      res.status(404).json({ error: 'Maintainer not found' });
      return;
    }
    if (confirm !== target.username) {
      res.status(400).json({ error: 'Type the username to confirm' });
      return;
    }

    await disconnectUser(id, 'account deleted');
    await UserModel.remove(id);

    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.maintainer_deleted',
      before: { userId: id, username: target.username, email: target.email },
    });

    res.json({ ok: true });
  })
);

/* ----------------------------------------------------------------- coverage */

router.get(
  '/coverage',
  asyncHandler(async (_req: Request, res: Response) => {
    const [zones, roster] = await Promise.all([SubsystemModel.list(), listMaintainers()]);
    const assignments = await pool.query<{
      zone_id: number;
      user_id: number;
      role: 'primary' | 'backup';
    }>('SELECT subsystem_id AS zone_id, user_id, role FROM maintainer_subsystem');
    const people = roster.map((person) => ({
      id: person.id,
      name: person.fullName,
      username: person.username,
      status: person.status,
    }));
    const coverage = buildCoverage(
      zones.map((zone) => ({
        id: zone.id,
        slug: zone.slug,
        name: zone.name,
        description: zone.description,
        color: (zone as { color?: string | null }).color ?? null,
        junctions: zone.junction_ids
          .map((id) => junctionCodeOf(id))
          .filter((code): code is string => code !== null),
      })),
      assignments.rows.map((row) => ({
        zoneId: row.zone_id,
        userId: row.user_id,
        role: row.role,
      })),
      people
    );
    res.json({ data: coverage });
  })
);

/* ----------------------------------------------------------------- schedule */

router.get(
  '/shifts',
  asyncHandler(async (req: Request, res: Response) => {
    const week = typeof req.query.week === 'string' ? req.query.week : null;
    const monday = week ? mondayOf(week) : weekStart(dhakaParts(new Date()).day);
    const days = weekDays(monday);

    const [shifts, roster, leave] = await Promise.all([
      MaintainerModel.shiftsBetween(days[0], days[6]),
      listMaintainers(),
      MaintainerModel.allLeave(),
    ]);

    const working = roster.filter(
      (person) => person.status !== 'suspended' && person.status !== 'invited'
    );
    res.json({
      data: {
        week: monday,
        days,
        shifts,
        leave: leave.map((entry) => ({
          id: entry.id,
          userId: entry.user_id,
          fromDay: entry.from_day,
          toDay: entry.to_day,
          note: entry.note,
        })),
        onDuty: onDutyCounts({ days, shifts, userIds: working.map((person) => person.id) }),
        people: roster.map((person) => ({
          id: person.id,
          fullName: person.fullName,
          username: person.username,
          status: person.status,
        })),
      },
    });
  })
);

router.put(
  '/shifts',
  validate({ body: shiftsSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { changes } = req.body as z.infer<typeof shiftsSchema>;
    const actor = req.user!;
    if (changes.length === 0) {
      res.json({ data: { saved: 0, violations: [] } });
      return;
    }

    const days = [...new Set(changes.map((change) => change.day))].sort();
    const userIds = [...new Set(changes.map((change) => change.userId))];
    // The rest rule compares a shift with the one before and the one after it,
    // so the week is read a day wider than the batch.
    const [existing, leave, roster] = await Promise.all([
      MaintainerModel.shiftsBetween(addDays(days[0], -1), addDays(days[days.length - 1], 1)),
      MaintainerModel.allLeave(),
      listMaintainers(),
    ]);

    const violations = validateShifts({
      proposed: changes.map((change) => ({
        userId: change.userId,
        day: change.day,
        kind: change.kind,
      })),
      existing: existing.filter((shift) => userIds.includes(shift.userId)),
      leaves: leave.map((entry) => ({
        userId: entry.user_id,
        fromDay: entry.from_day,
        toDay: entry.to_day,
      })),
      users: roster.map((person) => ({
        id: person.id,
        name: person.fullName,
        status: (person.status === 'suspended' ? 'suspended' : 'active') as 'active' | 'suspended',
        invited: person.status === 'invited',
      })),
    });

    if (violations.length > 0) {
      res.status(400).json({ error: 'The week breaks the shift rules', violations });
      return;
    }

    await MaintainerModel.applyShifts(changes);
    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.shifts_saved',
      after: { changes: changes.length, users: userIds.length },
    });

    res.json({ data: { saved: changes.length, violations: [] } });
  })
);

/* -------------------------------------------------------------------- leave */

router.get(
  '/leave',
  asyncHandler(async (_req: Request, res: Response) => {
    const leave = await MaintainerModel.allLeave();
    res.json({
      data: leave.map((entry) => ({
        id: entry.id,
        userId: entry.user_id,
        fromDay: entry.from_day,
        toDay: entry.to_day,
        note: entry.note,
      })),
    });
  })
);

router.post(
  '/leave',
  validate({ body: leaveSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof leaveSchema>;
    const actor = req.user!;
    const target = await MaintainerModel.findById(body.userId);
    if (!target) {
      res.status(404).json({ error: 'Maintainer not found' });
      return;
    }

    const entry = await MaintainerModel.addLeave({ ...body, createdBy: actor.id });
    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.leave_added',
      after: { userId: body.userId, fromDay: body.fromDay, toDay: body.toDay },
    });

    res.status(201).json({
      data: {
        id: entry.id,
        userId: entry.user_id,
        fromDay: entry.from_day,
        toDay: entry.to_day,
        note: entry.note,
      },
    });
  })
);

router.delete(
  '/leave/:id',
  validate({ params: z.object({ id: z.coerce.number().int().positive() }) }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: number };
    const removed = await MaintainerModel.removeLeave(String(id));
    if (!removed) {
      res.status(404).json({ error: 'Leave not found' });
      return;
    }
    await AuditModel.append({
      actorId: req.user!.id,
      actorRole: req.user!.role,
      junctionId: null,
      action: 'admin.leave_removed',
      after: { leaveId: id },
    });
    res.json({ ok: true });
  })
);

/* ------------------------------------------------------------------ helpers */

async function unknownZones(zoneIds: number[]): Promise<number[]> {
  const unknown: number[] = [];
  for (const id of zoneIds) {
    if (!(await SubsystemModel.findById(id))) unknown.push(id);
  }
  return unknown;
}

function junctionCodeOf(id: string): string | null {
  // The coverage map needs codes; the id is an OSM id, so it is resolved by the
  // caller that already has the junction list.
  return codeCache.get(id) ?? null;
}

const codeCache = new Map<string, string>();

/** Fills the junction code cache once per process. */
export async function loadJunctionCodes(): Promise<void> {
  const result = await pool.query<{ id: string; code: string }>(
    'SELECT id, code FROM junction_def'
  );
  for (const row of result.rows) codeCache.set(row.id, row.code);
}

void loadJunctionCodes().catch((err) => logger.warn({ err }, 'junction codes not loaded'));

/** YYYY-Www, the ISO week, to the Monday it starts on. */
function mondayOf(week: string): string {
  const match = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!match) return weekStart(dhakaParts(new Date()).day);
  const year = Number(match[1]);
  const number = Number(match[2]);
  // ISO week 1 contains 4 January.
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 86_400_000);
  return new Date(monday.getTime() + (number - 1) * 7 * 86_400_000).toISOString().slice(0, 10);
}

/* ------------------------------------------------------------ activity feed */

const ACTIVITY_KINDS = ['control', 'mode', 'preempt', 'ack', 'login', 'admin'] as const;
type ActivityKind = (typeof ACTIVITY_KINDS)[number];

function kindOf(action: string): ActivityKind | null {
  if (action === 'auth.login') return 'login';
  if (action === 'control.taken' || action === 'control.released') return 'control';
  if (action === 'command.setMode') return 'mode';
  if (action === 'command.preempt') return 'preempt';
  if (action.startsWith('command.')) return 'control';
  if (action.startsWith('admin.')) return 'admin';
  return null;
}

/**
 * The feed: what maintainers did, and what administrators did to them.
 *
 * Acknowledgements are not in the audit log, so they are read from the alerts
 * they acknowledged. A mode change is flagged when the junction is still in
 * that non-adaptive mode, with the inbox suggestion that would undo it.
 */
async function activityFeed(query: Record<string, string>): Promise<
  Array<{
    id: string;
    kind: ActivityKind;
    at: string;
    userId: number | null;
    username: string | null;
    text: string;
    junction: string | null;
    flagged: boolean;
    suggestionId: string | null;
  }>
> {
  const to = query.to ? new Date(query.to) : new Date();
  const from = query.from ? new Date(query.from) : new Date(to.getTime() - 7 * 86_400_000);
  const kind = query.kind as ActivityKind | undefined;
  const userId = query.userId ? Number(query.userId) : null;

  const entries: Array<{
    id: string;
    kind: ActivityKind;
    at: Date;
    userId: number | null;
    username: string | null;
    text: string;
    junction: string | null;
    flagged: boolean;
    suggestionId: string | null;
  }> = [];

  const audit = await pool.query<{
    id: string;
    actor_id: number | null;
    username: string | null;
    action: string;
    created_at: Date;
    junction_id: string | null;
    code: string | null;
  }>(
    `SELECT a.id, a.actor_id, u.username, a.action, a.created_at, a.junction_id, j.code
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.actor_id
       LEFT JOIN junction_def j ON j.id = a.junction_id
      WHERE a.created_at >= $1 AND a.created_at <= $2
        AND ($3::int IS NULL OR a.actor_id = $3)
      ORDER BY a.created_at DESC
      LIMIT 400`,
    [from, to, userId]
  );

  for (const row of audit.rows) {
    const entryKind = kindOf(row.action);
    if (!entryKind) continue;
    if (kind && entryKind !== kind) continue;
    entries.push({
      id: `a${row.id}`,
      kind: entryKind,
      at: row.created_at,
      userId: row.actor_id,
      username: row.username,
      text: describeAction(row.action, row.code),
      junction: row.code,
      flagged: false,
      suggestionId: null,
    });
  }

  // Acknowledgements, which the audit log does not carry.
  if (!kind || kind === 'ack') {
    const acks = await pool.query<{
      id: string;
      acknowledged_by: number;
      username: string | null;
      acknowledged_at: Date;
      code: string | null;
      title: string;
    }>(
      `SELECT a.id, a.acknowledged_by, u.username, a.acknowledged_at, j.code, a.title
         FROM alerts a
         LEFT JOIN users u ON u.id = a.acknowledged_by
         LEFT JOIN junction_def j ON j.id = a.junction_id
        WHERE a.acknowledged_at IS NOT NULL
          AND a.acknowledged_at >= $1 AND a.acknowledged_at <= $2
          AND ($3::int IS NULL OR a.acknowledged_by = $3)
        ORDER BY a.acknowledged_at DESC
        LIMIT 200`,
      [from, to, userId]
    );
    for (const row of acks.rows) {
      entries.push({
        id: `k${row.id}`,
        kind: 'ack',
        at: row.acknowledged_at,
        userId: row.acknowledged_by,
        username: row.username,
        text: `acknowledged an alert${row.code ? ` at ${row.code}` : ''}`,
        junction: row.code,
        flagged: false,
        suggestionId: null,
      });
    }
  }

  // A mode change is still in force when the junction is not adaptive now.
  const modeEntries = entries.filter((entry) => entry.kind === 'mode' && entry.junction);
  if (modeEntries.length > 0) {
    const codes = [...new Set(modeEntries.map((entry) => entry.junction as string))];
    const junctions = await pool.query<{ code: string; id: string }>(
      'SELECT id, code FROM junction_def WHERE code = ANY($1::text[])',
      [codes]
    );
    const live = await pool.query<{ junction_id: string; mode: string }>(
      `SELECT DISTINCT ON (junction_id) junction_id, mode
         FROM metrics_snapshots
        WHERE junction_id = ANY($1::text[])
        ORDER BY junction_id, recorded_at DESC`,
      [junctions.rows.map((row) => row.id)]
    );
    const modeById = new Map(live.rows.map((row) => [row.junction_id, row.mode]));
    const idByCode = new Map(junctions.rows.map((row) => [row.code, row.id]));

    const suggestions = await pool.query<{ id: string; junction_id: string; kind: string }>(
      `SELECT id, jid AS junction_id, kind
         FROM suggestion, unnest(junction_ids) AS jid
        WHERE status = 'pending' AND kind IN ('mode', 'timing')`
    );

    for (const entry of modeEntries) {
      const junctionId = idByCode.get(entry.junction as string);
      const mode = junctionId ? modeById.get(junctionId) : undefined;
      if (mode && mode !== 'actuated') {
        entry.flagged = true;
        const suggestion = suggestions.rows.find((row) => row.junction_id === junctionId);
        entry.suggestionId = suggestion ? String(suggestion.id) : null;
      }
    }
  }

  return entries
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, 300)
    .map((entry) => ({ ...entry, at: entry.at.toISOString() }));
}

export { ACTIVITY_KINDS, SHIFT_KINDS, PERMISSIONS, derivedStatus, shiftCovering };
export default router;
