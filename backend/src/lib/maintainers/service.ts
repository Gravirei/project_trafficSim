import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import pool from '../../config/db';
import { UserModel } from '../../models/user.model';
import { SubsystemModel } from '../../models/subsystem.model';
import { MaintainerModel } from '../../models/maintainer.model';
import { AuditModel } from '../../models/audit.model';
import { disconnectUser } from '../../websocket/liveSocket';
import { env } from '../../config/env';
import { listMaintainers, maintainerDetail, type MaintainerDetail } from './roster';
import { buildCoverage, onDutyCounts, type ZoneCoverage } from './coverage';
import { validateShifts, type ShiftViolation } from './shiftRules';
import { TEMPLATES } from './permissions';
import { dhakaParts, weekDays, weekStart } from './time';
import type { ShiftKind } from './time';

/**
 * Everything the maintainer endpoints do, as functions.
 *
 * The HTTP routes and the assistant's actions both call these, so an approved
 * action and a request from the browser take exactly the same path: the same
 * checks, the same audit entries, the same side effects.
 */

export interface Actor {
  id: number;
  role: string;
}

/** How a change reached the service, so the audit entry says who or what asked. */
export interface AuditMeta {
  via?: string;
  aiActionId?: string;
}

export class MaintainerError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly violations?: ShiftViolation[]
  ) {
    super(message);
    this.name = 'MaintainerError';
  }
}

export type ZoneRole = 'primary' | 'backup';
export type Template = 'trainee' | 'technician' | 'senior';

const ZONE_ROLE: ZoneRole[] = ['primary', 'backup'];

/** How long an invite link works, as the approved design and the console say. */
export const INVITE_TTL_HOURS = 48;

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

/** The invite page belongs to the console, not to the API. */
function inviteUrl(token: string): string {
  return `${env.CORS_ORIGIN.replace(/\/+$/, '')}/invite/${token}`;
}

async function requireMaintainer(id: number) {
  const target = await MaintainerModel.findById(id);
  if (!target) throw new MaintainerError(404, 'Maintainer not found');
  return target;
}

async function unknownZones(zoneIds: number[]): Promise<number[]> {
  const unknown: number[] = [];
  for (const id of zoneIds) {
    if (!(await SubsystemModel.findById(id))) unknown.push(id);
  }
  return unknown;
}

export interface InviteInput {
  fullName: string;
  username: string;
  email: string;
  phone: string | null;
  template: Template;
  zones: Array<{ zoneId: number; role: ZoneRole }>;
  method: 'link' | 'temp';
}

export interface InviteResult {
  maintainer: MaintainerDetail;
  /** Shown once, to the person who approved. Never stored, never logged. */
  inviteUrl: string | null;
  temporaryPassword: string | null;
}

export async function inviteMaintainer(
  actor: Actor,
  input: InviteInput,
  meta: AuditMeta = {}
): Promise<InviteResult> {
  if (await UserModel.findByEmail(input.email)) {
    throw new MaintainerError(409, 'Email already registered');
  }
  if (await UserModel.findByUsername(input.username)) {
    throw new MaintainerError(409, 'Username already taken');
  }
  const unknown = await unknownZones(input.zones.map((zone) => zone.zoneId));
  if (unknown.length > 0) throw new MaintainerError(400, `Unknown zone: ${unknown.join(', ')}`);

  // An invited account has no usable password until the invite is accepted.
  const password = input.method === 'temp' ? newTemporaryPassword() : null;
  const created = await UserModel.create(
    input.username,
    input.email,
    password ? await bcrypt.hash(password, 10) : await unusablePassword(),
    'MAINTAINER',
    true
  );
  await MaintainerModel.setProfile(created.id, {
    fullName: input.fullName,
    phone: input.phone,
    title: null,
  });
  await MaintainerModel.setZones(created.id, input.zones);
  await UserModel.setPermissions(created.id, TEMPLATES[input.template]);

  let url: string | null = null;
  if (input.method === 'link') {
    const { token, hash } = newInviteToken();
    await pool.query(
      `INSERT INTO invite (user_id, token_hash, expires_at, created_by)
       VALUES ($1, $2, NOW() + make_interval(hours => $3), $4)`,
      [created.id, hash, INVITE_TTL_HOURS, actor.id]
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
      username: input.username,
      method: input.method,
      template: input.template,
      ...meta,
    },
  });

  const maintainer = await maintainerDetail(created.id);
  if (!maintainer) throw new MaintainerError(500, 'The maintainer could not be read back');
  return { maintainer, inviteUrl: url, temporaryPassword: password };
}

export async function resendInvite(
  actor: Actor,
  id: number,
  meta: AuditMeta = {}
): Promise<{ inviteUrl: string }> {
  const target = await requireMaintainer(id);

  // The old invite stops working the moment a new one is issued.
  await pool.query('UPDATE invite SET expires_at = NOW() WHERE user_id = $1 AND used_at IS NULL', [
    id,
  ]);
  const { token, hash } = newInviteToken();
  await pool.query(
    `INSERT INTO invite (user_id, token_hash, expires_at, created_by)
     VALUES ($1, $2, NOW() + make_interval(hours => $3), $4)`,
    [id, hash, INVITE_TTL_HOURS, actor.id]
  );

  await AuditModel.append({
    actorId: actor.id,
    actorRole: actor.role,
    junctionId: null,
    action: 'admin.maintainer_invite_resent',
    after: { userId: id, username: target.username, ...meta },
  });

  return { inviteUrl: inviteUrl(token) };
}

export interface MaintainerPatch {
  fullName?: string | null;
  phone?: string | null;
  title?: string | null;
  zones?: Array<{ zoneId: number; role: ZoneRole }>;
  permissions?: string[];
}

export async function updateMaintainer(
  actor: Actor,
  id: number,
  patch: MaintainerPatch,
  meta: AuditMeta = {}
): Promise<MaintainerDetail> {
  const target = await requireMaintainer(id);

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
    if (unknown.length > 0) throw new MaintainerError(400, `Unknown zone: ${unknown.join(', ')}`);
    await MaintainerModel.setZones(id, patch.zones);
  }
  if (patch.permissions) await UserModel.setPermissions(id, patch.permissions);

  await AuditModel.append({
    actorId: actor.id,
    actorRole: actor.role,
    junctionId: null,
    action: 'admin.maintainer_updated',
    before: { userId: id, ...before },
    after: { userId: id, ...patch, ...meta },
  });

  const detail = await maintainerDetail(id);
  if (!detail) throw new MaintainerError(500, 'The maintainer could not be read back');
  return detail;
}

export async function suspendMaintainer(
  actor: Actor,
  id: number,
  meta: AuditMeta = {}
): Promise<{ maintainer: MaintainerDetail; socketsDropped: number }> {
  const target = await requireMaintainer(id);

  await UserModel.setStatus(id, 'suspended', actor.id);
  await UserModel.bumpTokenVersion(id);
  const socketsDropped = await disconnectUser(id, 'account suspended');

  await AuditModel.append({
    actorId: actor.id,
    actorRole: actor.role,
    junctionId: null,
    action: 'admin.maintainer_suspended',
    after: { userId: id, username: target.username, socketsDropped, ...meta },
  });

  const maintainer = await maintainerDetail(id);
  if (!maintainer) throw new MaintainerError(500, 'The maintainer could not be read back');
  return { maintainer, socketsDropped };
}

export async function reactivateMaintainer(
  actor: Actor,
  id: number,
  meta: AuditMeta = {}
): Promise<MaintainerDetail> {
  const target = await requireMaintainer(id);

  await UserModel.setStatus(id, 'active', null);

  await AuditModel.append({
    actorId: actor.id,
    actorRole: actor.role,
    junctionId: null,
    action: 'admin.maintainer_reactivated',
    after: { userId: id, username: target.username, ...meta },
  });

  const maintainer = await maintainerDetail(id);
  if (!maintainer) throw new MaintainerError(500, 'The maintainer could not be read back');
  return maintainer;
}

export async function signOutEverywhere(
  actor: Actor,
  id: number,
  meta: AuditMeta = {}
): Promise<{ socketsDropped: number }> {
  const target = await requireMaintainer(id);

  await UserModel.bumpTokenVersion(id);
  const socketsDropped = await disconnectUser(id, 'signed out everywhere');

  await AuditModel.append({
    actorId: actor.id,
    actorRole: actor.role,
    junctionId: null,
    action: 'admin.maintainer_signed_out',
    after: { userId: id, username: target.username, socketsDropped, ...meta },
  });

  return { socketsDropped };
}

export async function resetPassword(
  actor: Actor,
  id: number,
  meta: AuditMeta = {}
): Promise<{ temporaryPassword: string }> {
  const target = await requireMaintainer(id);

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
    after: { userId: id, username: target.username, mustChangePassword: true, ...meta },
  });

  return { temporaryPassword: password };
}

export async function deleteMaintainer(
  actor: Actor,
  id: number,
  confirm: string,
  meta: AuditMeta = {}
): Promise<void> {
  const target = await requireMaintainer(id);
  if (confirm !== target.username) {
    throw new MaintainerError(400, 'Type the username to confirm');
  }

  await disconnectUser(id, 'account deleted');
  await UserModel.remove(id);

  await AuditModel.append({
    actorId: actor.id,
    actorRole: actor.role,
    junctionId: null,
    action: 'admin.maintainer_deleted',
    before: { userId: id, username: target.username, email: target.email },
    after: { ...meta },
  });
}

export interface ShiftChange {
  userId: number;
  day: string;
  kind: ShiftKind | null;
}

/**
 * Validates a batch against the week it lands in, a day wider on each side so
 * the rest rule can see the shifts before and after it.
 */
export async function checkShifts(
  changes: ShiftChange[]
): Promise<{ violations: ShiftViolation[]; days: string[]; userIds: number[] }> {
  const days = [...new Set(changes.map((change) => change.day))].sort();
  const userIds = [...new Set(changes.map((change) => change.userId))];
  if (days.length === 0) return { violations: [], days, userIds };

  const [existing, leave, roster] = await Promise.all([
    MaintainerModel.shiftsBetween(addDay(days[0], -1), addDay(days[days.length - 1], 1)),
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

  return { violations, days, userIds };
}

export async function setShifts(
  actor: Actor,
  changes: ShiftChange[],
  meta: AuditMeta = {}
): Promise<{ saved: number }> {
  if (changes.length === 0) return { saved: 0 };

  const { violations, userIds } = await checkShifts(changes);
  if (violations.length > 0) {
    throw new MaintainerError(400, 'The week breaks the shift rules', violations);
  }

  await MaintainerModel.applyShifts(changes);
  await AuditModel.append({
    actorId: actor.id,
    actorRole: actor.role,
    junctionId: null,
    action: 'admin.shifts_saved',
    after: { changes: changes.length, users: userIds.length, ...meta },
  });

  return { saved: changes.length };
}

export interface LeaveInput {
  userId: number;
  fromDay: string;
  toDay: string;
  note: string | null;
}

export async function addLeave(actor: Actor, input: LeaveInput, meta: AuditMeta = {}) {
  if (input.toDay < input.fromDay) {
    throw new MaintainerError(400, 'The last day cannot be before the first');
  }
  const target = await MaintainerModel.findById(input.userId);
  if (!target) throw new MaintainerError(404, 'Maintainer not found');

  const entry = await MaintainerModel.addLeave({ ...input, createdBy: actor.id });
  await AuditModel.append({
    actorId: actor.id,
    actorRole: actor.role,
    junctionId: null,
    action: 'admin.leave_added',
    after: { userId: input.userId, fromDay: input.fromDay, toDay: input.toDay, ...meta },
  });

  return {
    id: entry.id,
    userId: entry.user_id,
    fromDay: entry.from_day,
    toDay: entry.to_day,
    note: entry.note,
  };
}

export async function removeLeave(actor: Actor, id: string, meta: AuditMeta = {}): Promise<void> {
  const removed = await MaintainerModel.removeLeave(id);
  if (!removed) throw new MaintainerError(404, 'Leave not found');

  await AuditModel.append({
    actorId: actor.id,
    actorRole: actor.role,
    junctionId: null,
    action: 'admin.leave_removed',
    after: { leaveId: id, ...meta },
  });
}

/** Every zone with what is wrong with its cover right now. */
export async function coverage(): Promise<ZoneCoverage[]> {
  const [zones, roster] = await Promise.all([SubsystemModel.list(), listMaintainers()]);
  const assignments = await pool.query<{
    zone_id: number;
    user_id: number;
    role: ZoneRole;
  }>('SELECT subsystem_id AS zone_id, user_id, role FROM maintainer_subsystem');

  const people = roster.map((person) => ({
    id: person.id,
    name: person.fullName,
    username: person.username,
    status: person.status,
  }));
  const codes = await pool.query<{ id: string; code: string }>('SELECT id, code FROM junction_def');
  const codeOf = new Map(codes.rows.map((row) => [row.id, row.code]));

  return buildCoverage(
    zones.map((zone) => ({
      id: zone.id,
      slug: zone.slug,
      name: zone.name,
      description: zone.description,
      color: (zone as { color?: string | null }).color ?? null,
      junctions: zone.junction_ids
        .map((id) => codeOf.get(id))
        .filter((code): code is string => code !== undefined),
    })),
    assignments.rows.map((row) => ({
      zoneId: row.zone_id,
      userId: row.user_id,
      role: ZONE_ROLE.includes(row.role) ? row.role : 'primary',
    })),
    people
  );
}

/** The week a day falls in, with every shift, every leave and who is on duty. */
export async function schedule(week?: string | null) {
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
  return {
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
  };
}

function addDay(day: string, delta: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  return new Date(at.getTime() + delta * 86_400_000).toISOString().slice(0, 10);
}

/** YYYY-Www, the ISO week, to the Monday it starts on. A plain day gives its week. */
function mondayOf(week: string): string {
  const match = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!match) {
    return /^\d{4}-\d{2}-\d{2}$/.test(week)
      ? weekStart(week)
      : weekStart(dhakaParts(new Date()).day);
  }
  const year = Number(match[1]);
  const number = Number(match[2]);
  // ISO week 1 contains 4 January.
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 86_400_000);
  return new Date(monday.getTime() + (number - 1) * 7 * 86_400_000).toISOString().slice(0, 10);
}
