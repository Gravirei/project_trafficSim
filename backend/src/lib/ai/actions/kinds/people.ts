import { z } from 'zod';
import pool from '../../../../config/db';
import { UserModel } from '../../../../models/user.model';
import { listMaintainers } from '../../../maintainers/roster';
import {
  INVITE_TTL_HOURS,
  MaintainerError,
  coverage,
  deleteMaintainer,
  inviteMaintainer,
  reactivateMaintainer,
  resendInvite,
  signOutEverywhere,
  suspendMaintainer,
  updateMaintainer,
} from '../../../maintainers/service';
import { PERMISSIONS, TEMPLATES } from '../../../maintainers/permissions';
import { text } from '../../../i18n/text';
import { KEYS, slotParams } from '../../../i18n/keys/cards';
import { objectSchema } from '../../tools/types';
import {
  auditMeta,
  fingerprint,
  type ActionDefinition,
  type ActionPreview,
  type Check,
  type DiffRow,
  type Field,
  type PreviewText,
} from '../types';

/**
 * The actions that change who maintains the network.
 *
 * Every one of them is administrator work: a maintainer never receives these
 * tools, so the model cannot offer to suspend a colleague.
 */

const adminOnly = (actor: { role: string }): boolean => actor.role === 'ADMIN';

const TEMPLATE_NAME: Record<string, string> = {
  trainee: 'Trainee',
  technician: 'Signal technician',
  senior: 'Senior technician',
};

const PERMISSION_TEXT: Record<string, string> = {
  control: 'take control',
  mode: 'switch mode',
  manual: 'manual control',
  preempt: 'pre-empt',
};

/** The four permissions the message files know by name. */
const KNOWN_PERMISSIONS = new Set<string>(PERMISSIONS);

/** The role template as a card shows it: the name, or the id if we do not know it. */
function templateValue(template: string): PreviewText {
  const english = TEMPLATE_NAME[template] ?? template;
  return text(KEYS.value.template, english, { template });
}

/** A list of permissions as a card shows it, or the ids if one is unknown. */
function permissionValue(ids: string[]): PreviewText {
  if (ids.length === 0) return text(KEYS.value.none, 'none');
  const english = ids.join(', ');
  if (!ids.every((id) => KNOWN_PERMISSIONS.has(id))) return english;
  return text(
    KEYS.value.permissions,
    english,
    slotParams({ names: ['p'], items: ids.map((id) => ({ p: id })), max: 4, sep: 'ps' })
  );
}

/** A zone with the role held in it, or just the zone. */
function zoneValue(name: string, role?: 'primary' | 'backup'): PreviewText {
  if (role === undefined) return name;
  return text(KEYS.value.zoneRole, `${name} · ${role}`, { zone: name, role });
}

/** Every zone a person covers, with the role held in each. */
function zonesValue(entries: Array<{ name: string; role: 'primary' | 'backup' }>): PreviewText {
  if (entries.length === 0) return text(KEYS.value.none, 'none');
  return text(
    KEYS.value.zones,
    entries.map((entry) => `${entry.name} · ${entry.role}`).join(', '),
    slotParams({
      names: ['z', 'r'],
      items: entries.map((entry) => ({ z: entry.name, r: entry.role })),
      max: 16,
      sep: 'zs',
    })
  );
}

function permissionLine(template: string): PreviewText {
  const held = TEMPLATES[template as keyof typeof TEMPLATES] ?? [];
  const names = [
    'acknowledge alerts',
    ...held.map((permission) => PERMISSION_TEXT[permission] ?? permission),
  ];
  const english = `${TEMPLATE_NAME[template] ?? template} permissions: ${names.join(', ')}.`;
  if (!held.every((permission) => KNOWN_PERMISSIONS.has(permission))) return english;
  return text(KEYS.check.permissions, english, {
    template,
    ...slotParams({
      names: ['p'],
      items: held.map((permission) => ({ p: permission })),
      max: 4,
      sep: 'ps',
    }),
  });
}

function firstName(name: string): string {
  return name.split(' ')[0] ?? name;
}

interface Person {
  id: number;
  username: string;
  fullName: string;
  email: string | null;
  status: string;
  zones: Array<{ zoneId: number; name: string; role: 'primary' | 'backup' }>;
  permissions: string[];
  lastLoginAt: string | null;
}

async function findPerson(username: string): Promise<Person | null> {
  const roster = await listMaintainers();
  const person = roster.find((entry) => entry.username.toLowerCase() === username.toLowerCase());
  if (!person) return null;
  return {
    id: person.id,
    username: person.username,
    fullName: person.fullName,
    email: person.email,
    status: person.status,
    zones: person.zones.map((zone) => ({ zoneId: zone.zoneId, name: zone.name, role: zone.role })),
    permissions: person.permissions,
    lastLoginAt: null,
  };
}

const zoneRef = z.object({
  zone: z.string().min(1).max(60),
  role: z.enum(['primary', 'backup']),
});

/* ------------------------------------------------------------------ invite */

const inviteZoneRef = z.object({
  zone: z.string().min(1).max(60),
  role: z.enum(['primary', 'backup']).optional(),
});

const inviteSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    username: z.string().trim().min(3).max(50).optional(),
    email: z.string().email().optional(),
    phone: z.string().trim().max(40).nullable().default(null),
    template: z.enum(['trainee', 'technician', 'senior']).default('technician'),
    zones: z.array(inviteZoneRef).max(16).default([]),
    method: z.enum(['link', 'temp']).default('link'),
  })
  .strict();

/** The first name, lowercased, exactly as the invite dialog builds a username. */
function usernameFrom(fullName: string): string {
  return fullName
    .trim()
    .split(' ')[0]
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** The first free username from that base: rahim, then rahim2, rahim3 and on. */
async function suggestUsername(fullName: string): Promise<string> {
  const base = usernameFrom(fullName);
  if (base === '') return '';
  for (let n = 1; n < 100; n += 1) {
    const candidate = n === 1 ? base : `${base}${n}`;
    if (!(await UserModel.findByUsername(candidate))) return candidate;
  }
  return '';
}

const inviteAction: ActionDefinition<typeof inviteSchema> = {
  kind: 'invite_maintainer',
  level: 1,
  description:
    'Invites a new maintainer. Call it as soon as you have their full name and, if you have it, their email address. Leave the username out unless the person gave you one: the card suggests a username from the first name and the person approving can change it. The same goes for the role in each zone, which defaults to primary. Leave the email out if you do not know it: the card asks the person approving for it. Nothing is created until they approve.',
  schema: inviteSchema,
  parameters: objectSchema(
    {
      fullName: { type: 'string', description: 'Their full name.' },
      username: {
        type: 'string',
        description: 'Their username, only if the person gave you one.',
      },
      email: { type: 'string', description: 'Their email address, if you know it.' },
      phone: { type: 'string', description: 'Their phone number.' },
      template: {
        type: 'string',
        enum: ['trainee', 'technician', 'senior'],
        default: 'technician',
        description: 'The role template.',
      },
      zones: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            zone: { type: 'string', description: 'The zone name, for example Highway.' },
            role: {
              type: 'string',
              enum: ['primary', 'backup'],
              description: 'Only if the person said so; the card defaults to primary.',
            },
          },
          required: ['zone'],
          additionalProperties: false,
        },
      },
      method: {
        type: 'string',
        enum: ['link', 'temp'],
        default: 'link',
        description: 'link sends an invite link, temp hands over a temporary password.',
      },
    },
    ['fullName']
  ),
  keywords: ['invite', 'add', 'new', 'technician', 'maintainer', 'account', 'recruit'],
  allowed: adminOnly,

  async preview(_ctx, params): Promise<ActionPreview> {
    const checks: Check[] = [];
    const fields: Field[] = [];
    const rows: DiffRow[] = [
      { label: text(KEYS.row.name, 'Name'), before: '—', after: params.fullName },
    ];

    // A username the model gave, or one the card suggests and the person may
    // change before approving.
    const username = params.username ?? (await suggestUsername(params.fullName));
    if (params.username === undefined) {
      fields.push({
        name: 'username',
        label: text(KEYS.field.username, 'Username'),
        placeholder: username || text(KEYS.field.usernamePlaceholder, 'first name, lowercase'),
        value: username,
        type: 'text',
      });
    } else {
      rows.push({
        label: text(KEYS.row.username, 'Username'),
        before: '—',
        after: params.username,
      });
    }
    rows.push({
      label: text(KEYS.row.role, 'Role'),
      before: '—',
      after: templateValue(params.template),
    });

    const zones = await coverage();
    const chosen: Array<{ zoneId: number; role: 'primary' | 'backup' }> = [];
    for (const entry of params.zones) {
      const zone = zones.find(
        (candidate) =>
          candidate.name.toLowerCase() === entry.zone.toLowerCase() ||
          candidate.slug.toLowerCase() === entry.zone.toLowerCase()
      );
      if (!zone) {
        checks.push({
          level: 'bad',
          text: text(KEYS.check.noZone, `No zone called ${entry.zone}.`, { zone: entry.zone }),
        });
        continue;
      }
      const role = entry.role ?? 'primary';
      chosen.push({ zoneId: zone.zoneId, role });
      if (entry.role === undefined) {
        fields.push({
          name: `role:${entry.zone}`,
          label: text(KEYS.field.roleIn, `Role in ${zone.name} (primary or backup)`, {
            zone: zone.name,
          }),
          placeholder: 'primary',
          value: 'primary',
          type: 'text',
        });
        rows.push({ label: text(KEYS.row.zone, 'Zone'), before: '—', after: zone.name });
      } else {
        rows.push({
          label: text(KEYS.row.zone, 'Zone'),
          before: '—',
          after: zoneValue(zone.name, entry.role),
        });
      }
      if (role === 'primary' && zone.primaries.length > 0) {
        const names = zone.primaries.map((person) => firstName(person.name)).join(', ');
        checks.push({
          level: 'warn',
          text: text(
            KEYS.check.twoPrimaries,
            `${zone.name} will have two primaries (${names} and ${firstName(params.fullName)}).`,
            { zone: zone.name, names, name: firstName(params.fullName) }
          ),
        });
      }
    }

    const taken = username !== '' && Boolean(await UserModel.findByUsername(username));
    if (username === '') {
      checks.push({
        level: 'warn',
        text: text(
          KEYS.check.usernameNeeded,
          'A username is needed: the name has no letters to build one from.'
        ),
      });
    } else if (taken) {
      checks.push({
        level: 'bad',
        text: text(KEYS.check.usernameTaken, `The username “${username}” is taken.`, { username }),
      });
    } else {
      checks.push({
        level: 'ok',
        text: text(KEYS.check.usernameFree, `Username “${username}” is free.`, { username }),
      });
    }
    if (params.email && (await UserModel.findByEmail(params.email))) {
      checks.push({
        level: 'bad',
        text: text(KEYS.check.emailRegistered, 'That email address is already registered.'),
      });
    }
    checks.push({ level: 'ok', text: permissionLine(params.template) });

    if (!params.email) {
      fields.push({
        name: 'email',
        label: text(KEYS.field.inviteEmail, 'Email for the invite'),
        placeholder:
          username === ''
            ? text(KEYS.field.emailPlaceholderNoName, 'first name@greenwave.rajshahi.gov.bd')
            : `${username}@greenwave.rajshahi.gov.bd`,
        type: 'email',
      });
    }

    return {
      title: text(KEYS.title.invite, 'Invite a maintainer'),
      verb: text(KEYS.verb.createInvite, 'Create invite'),
      rows,
      checks,
      fields: fields.length > 0 ? fields : undefined,
      undoable: false,
      doneNote: text(
        KEYS.done.inviteExpires,
        `Invite expires in ${INVITE_TTL_HOURS} h. Recorded in the audit log.`,
        { hours: INVITE_TTL_HOURS }
      ),
      // Only what the card was built from: a value the person edits in a field
      // is not part of the state the card describes.
      fingerprint: fingerprint({
        fullName: params.fullName,
        template: params.template,
        zones: chosen.map((zone) => zone.zoneId),
        taken,
      }),
    };
  },

  mergeFields(params, fields) {
    const next: Record<string, unknown> = { ...params };

    if (next.username === undefined) {
      const username = (fields.username ?? '').trim().toLowerCase();
      if (username.length < 3 || username.length > 50) {
        return { ok: false, reason: 'A username of 3 to 50 characters is needed for the invite.' };
      }
      next.username = username;
    }

    if (Array.isArray(next.zones)) {
      const zones = [...(next.zones as Array<{ zone: string; role?: string }>)];
      for (let i = 0; i < zones.length; i += 1) {
        const entry = zones[i];
        if (entry.role) continue;
        const role = (fields[`role:${entry.zone}`] ?? '').trim().toLowerCase();
        if (role !== 'primary' && role !== 'backup') {
          return { ok: false, reason: `The role in ${entry.zone} must be primary or backup.` };
        }
        zones[i] = { ...entry, role };
      }
      next.zones = zones;
    }

    if (next.email === undefined) {
      const email = (fields.email ?? '').trim();
      if (!/^.+@.+\..+$/.test(email)) {
        return { ok: false, reason: 'An email address is needed for the invite.' };
      }
      next.email = email;
    }

    return { ok: true, params: next };
  },

  async execute(ctx, params) {
    const zones = await coverage();
    const chosen = params.zones.map((entry) => {
      const zone = zones.find(
        (candidate) =>
          candidate.name.toLowerCase() === entry.zone.toLowerCase() ||
          candidate.slug.toLowerCase() === entry.zone.toLowerCase()
      );
      if (!zone) throw new MaintainerError(404, `No zone called ${entry.zone}`);
      return { zoneId: zone.zoneId, role: entry.role ?? 'primary' };
    });

    const result = await inviteMaintainer(
      ctx.actor,
      {
        fullName: params.fullName,
        username: params.username as string,
        email: params.email as string,
        phone: params.phone,
        template: params.template,
        zones: chosen,
        method: params.method,
      },
      auditMeta(ctx)
    );

    return {
      // The card says only this; the link or password never leaves the response.
      result: { username: params.username, method: params.method },
      secret: result.inviteUrl
        ? { kind: 'inviteUrl', value: result.inviteUrl }
        : result.temporaryPassword
          ? { kind: 'temporaryPassword', value: result.temporaryPassword }
          : undefined,
    };
  },
};

/* ------------------------------------------------------------------ update */

const updateSchema = z
  .object({
    username: z.string().min(1).max(50),
    fullName: z.string().trim().max(120).optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    title: z.string().trim().max(80).nullable().optional(),
    permissions: z
      .array(z.enum(['control', 'mode', 'manual', 'preempt']))
      .max(4)
      .optional(),
    zones: z.array(zoneRef).max(16).optional(),
  })
  .strict();

const updateAction: ActionDefinition<typeof updateSchema> = {
  kind: 'update_maintainer',
  level: 1,
  description:
    'Edits a maintainer: their name, phone, title, the permissions they hold, or the zones they cover. Naming zones replaces the whole list.',
  schema: updateSchema,
  parameters: objectSchema(
    {
      username: { type: 'string', description: 'The maintainer, by username.' },
      fullName: { type: 'string' },
      phone: { type: 'string' },
      title: { type: 'string', description: 'Their job title.' },
      permissions: {
        type: 'array',
        items: { type: 'string', enum: ['control', 'mode', 'manual', 'preempt'] },
        description: 'What they may do. Acknowledge is always on.',
      },
      zones: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            zone: { type: 'string' },
            role: { type: 'string', enum: ['primary', 'backup'] },
          },
          required: ['zone', 'role'],
          additionalProperties: false,
        },
        description: 'The zones they cover, replacing whatever they had.',
      },
    },
    ['username']
  ),
  keywords: ['edit', 'update', 'profile', 'permissions', 'title', 'phone', 'name', 'change'],
  allowed: adminOnly,

  async preview(_ctx, params): Promise<ActionPreview> {
    const person = await findPerson(params.username);
    if (!person) {
      return {
        title: text(KEYS.title.edit, 'Edit a maintainer'),
        verb: text(KEYS.verb.approve, 'Approve'),
        rows: [],
        checks: [
          {
            level: 'bad',
            text: text(KEYS.check.noMaintainer, `No maintainer called ${params.username}.`, {
              username: params.username,
            }),
          },
        ],
        undoable: false,
        fingerprint: fingerprint(params),
      };
    }

    const rows: DiffRow[] = [];
    const checks: Check[] = [];
    if (params.fullName !== undefined && params.fullName !== person.fullName) {
      rows.push({
        label: text(KEYS.row.name, 'Name'),
        before: person.fullName,
        after: params.fullName,
      });
    }
    if (params.title !== undefined) {
      rows.push({
        label: text(KEYS.row.title, 'Title'),
        before: '—',
        after: params.title ?? '—',
      });
    }
    if (params.phone !== undefined) {
      rows.push({
        label: text(KEYS.row.phone, 'Phone'),
        before: '—',
        after: params.phone ?? '—',
      });
    }
    if (params.permissions) {
      rows.push({
        label: text(KEYS.row.permissions, 'Permissions'),
        before: permissionValue(person.permissions),
        after: permissionValue(params.permissions),
      });
      const wanted: string[] = params.permissions;
      const lost = person.permissions.filter((p) => !wanted.includes(p));
      if (lost.length > 0) {
        const name = firstName(person.fullName);
        checks.push({
          level: 'warn',
          text: text(KEYS.check.loses, `${name} loses ${lost.join(', ')}.`, {
            name,
            ...slotParams({
              names: ['p'],
              items: lost.map((p) => ({ p })),
              max: 4,
              sep: 'ps',
            }),
          }),
        });
      }
    }
    if (params.zones) {
      const zones = await coverage();
      rows.push({
        label: text(KEYS.row.zones, 'Zones'),
        before: zonesValue(person.zones.map((zone) => ({ name: zone.name, role: zone.role }))),
        after: zonesValue(params.zones.map((entry) => ({ name: entry.zone, role: entry.role }))),
      });
      for (const entry of params.zones) {
        if (!zones.some((zone) => zone.name.toLowerCase() === entry.zone.toLowerCase())) {
          checks.push({
            level: 'bad',
            text: text(KEYS.check.noZone, `No zone called ${entry.zone}.`, { zone: entry.zone }),
          });
        }
      }
    }
    if (rows.length === 0) {
      checks.push({
        level: 'warn',
        text: text(KEYS.check.nothingChanges, 'Nothing would change.'),
      });
    } else if (checks.length === 0) {
      checks.push({
        level: 'ok',
        text: text(KEYS.check.runsAsYou, 'Runs as you, with your permissions.'),
      });
    }

    return {
      title: text(KEYS.title.editNamed, `Edit ${person.fullName}`, { name: person.fullName }),
      verb: text(KEYS.verb.approve, 'Approve'),
      rows,
      checks,
      undoable: true,
      doneNote: text(KEYS.done.recorded, 'Recorded in the audit log.'),
      fingerprint: fingerprint({
        person: person.id,
        fullName: person.fullName,
        permissions: person.permissions,
        zones: person.zones,
      }),
    };
  },

  async execute(ctx, params) {
    const person = await findPerson(params.username);
    if (!person) throw new MaintainerError(404, `No maintainer called ${params.username}`);

    const patch: Parameters<typeof updateMaintainer>[2] = {};
    if (params.fullName !== undefined) patch.fullName = params.fullName;
    if (params.phone !== undefined) patch.phone = params.phone;
    if (params.title !== undefined) patch.title = params.title;
    if (params.permissions) patch.permissions = params.permissions;
    if (params.zones) {
      const zones = await coverage();
      patch.zones = params.zones.map((entry) => {
        const zone = zones.find(
          (candidate) =>
            candidate.name.toLowerCase() === entry.zone.toLowerCase() ||
            candidate.slug.toLowerCase() === entry.zone.toLowerCase()
        );
        if (!zone) throw new MaintainerError(404, `No zone called ${entry.zone}`);
        return { zoneId: zone.zoneId, role: entry.role };
      });
    }

    const before = {
      fullName: person.fullName,
      phone: null as string | null,
      title: null as string | null,
      permissions: person.permissions,
      zones: person.zones.map((zone) => ({ zoneId: zone.zoneId, role: zone.role })),
    };
    await updateMaintainer(ctx.actor, person.id, patch, auditMeta(ctx));
    return {
      result: { username: person.username },
      undo: { userId: person.id, ...before },
    };
  },

  async undo(ctx, undo) {
    if (typeof undo.userId !== 'number') return;
    await updateMaintainer(
      ctx.actor,
      undo.userId,
      {
        fullName: (undo.fullName as string) ?? null,
        phone: (undo.phone as string | null) ?? null,
        title: (undo.title as string | null) ?? null,
        permissions: (undo.permissions as string[]) ?? [],
        zones: (undo.zones as Array<{ zoneId: number; role: 'primary' | 'backup' }>) ?? [],
      },
      auditMeta(ctx)
    );
  },
};

/* ------------------------------------------------------------------ resend */

const usernameSchema = z.object({ username: z.string().min(1).max(50) }).strict();

const resendAction: ActionDefinition<typeof usernameSchema> = {
  kind: 'resend_invite',
  level: 1,
  description: 'Issues a fresh invite link for a maintainer who has not accepted yet.',
  schema: usernameSchema,
  parameters: objectSchema({ username: { type: 'string' } }, ['username']),
  keywords: ['resend', 'invite', 'link', 'again'],
  allowed: adminOnly,

  async preview(_ctx, params): Promise<ActionPreview> {
    const person = await findPerson(params.username);
    const checks: Check[] = [];
    if (!person) {
      checks.push({
        level: 'bad',
        text: text(KEYS.check.noMaintainer, `No maintainer called ${params.username}.`, {
          username: params.username,
        }),
      });
    } else if (person.status !== 'invited') {
      checks.push({
        level: 'bad',
        text: text(
          KEYS.check.alreadyAccepted,
          `${person.fullName} has already accepted the invite.`,
          {
            name: person.fullName,
          }
        ),
      });
    } else {
      checks.push({
        level: 'ok',
        text: text(
          KEYS.check.oldLinkStops,
          'The old link stops working the moment the new one is issued.'
        ),
      });
    }
    const name = person?.fullName ?? params.username;
    return {
      title: text(KEYS.title.resend, `Resend ${name}'s invite`, { name }),
      verb: text(KEYS.verb.resendInvite, 'Resend invite'),
      rows: [
        {
          label: text(KEYS.row.invite, 'Invite'),
          before: text(KEYS.value.pending, 'Pending'),
          after: text(KEYS.value.newLink, 'New link'),
        },
      ],
      checks,
      undoable: false,
      doneNote: text(KEYS.done.linkShownOnce, 'The link is shown once, on your screen.'),
      fingerprint: fingerprint({ person: person?.id ?? null, status: person?.status ?? null }),
    };
  },

  async execute(ctx, params) {
    const person = await findPerson(params.username);
    if (!person) throw new MaintainerError(404, `No maintainer called ${params.username}`);
    const { inviteUrl } = await resendInvite(ctx.actor, person.id, auditMeta(ctx));
    return {
      result: { username: person.username },
      secret: { kind: 'inviteUrl', value: inviteUrl },
    };
  },
};

/* -------------------------------------------------------------- sign out */

const signOutAction: ActionDefinition<typeof usernameSchema> = {
  kind: 'sign_out_everywhere',
  level: 1,
  description: 'Signs a maintainer out of every device they are signed in on.',
  schema: usernameSchema,
  parameters: objectSchema({ username: { type: 'string' } }, ['username']),
  keywords: ['sign out', 'signout', 'log out', 'logout', 'session', 'sessions'],
  allowed: adminOnly,

  async preview(_ctx, params): Promise<ActionPreview> {
    const person = await findPerson(params.username);
    const checks: Check[] = [];
    if (!person) {
      checks.push({
        level: 'bad',
        text: text(KEYS.check.noMaintainer, `No maintainer called ${params.username}.`, {
          username: params.username,
        }),
      });
    } else {
      checks.push({
        level: 'ok',
        text: text(
          KEYS.check.tokensStop,
          'Every token they hold stops working, and any live connection is dropped.'
        ),
      });
    }
    const name = person?.fullName ?? params.username;
    return {
      title: text(KEYS.title.signOut, `Sign ${name} out everywhere`, { name }),
      verb: text(KEYS.verb.signOut, 'Sign out'),
      rows: [
        {
          label: text(KEYS.row.sessions, 'Sessions'),
          before: text(KEYS.value.open, 'Open'),
          after: text(KEYS.value.closed, 'Closed'),
        },
      ],
      checks,
      undoable: false,
      doneNote: text(KEYS.done.recorded, 'Recorded in the audit log.'),
      fingerprint: fingerprint({ person: person?.id ?? null }),
    };
  },

  async execute(ctx, params) {
    const person = await findPerson(params.username);
    if (!person) throw new MaintainerError(404, `No maintainer called ${params.username}`);
    const { socketsDropped } = await signOutEverywhere(ctx.actor, person.id, auditMeta(ctx));
    return { result: { username: person.username, socketsDropped } };
  },
};

/* ------------------------------------------------------- suspend, reactivate */

const suspendAction: ActionDefinition<typeof usernameSchema> = {
  kind: 'suspend_maintainer',
  level: 2,
  description: 'Suspends a maintainer: they cannot sign in and control nothing until reactivated.',
  schema: usernameSchema,
  parameters: objectSchema({ username: { type: 'string' } }, ['username']),
  keywords: ['suspend', 'block', 'disable', 'revoke'],
  allowed: adminOnly,

  async preview(_ctx, params): Promise<ActionPreview> {
    const person = await findPerson(params.username);
    const checks: Check[] = [];
    if (!person) {
      checks.push({
        level: 'bad',
        text: text(KEYS.check.noMaintainer, `No maintainer called ${params.username}.`, {
          username: params.username,
        }),
      });
    } else {
      if (person.status === 'suspended') {
        checks.push({
          level: 'bad',
          text: text(KEYS.check.alreadySuspended, `${person.fullName} is already suspended.`, {
            name: person.fullName,
          }),
        });
      }
      checks.push({
        level: 'ok',
        text: text(
          KEYS.check.releasesLocks,
          'No junction is under their control: the suspension releases every lock they hold.'
        ),
      });
      const count = person.zones.length;
      checks.push({
        level: 'warn',
        text: text(
          KEYS.check.assignmentsStay,
          `${count} zone assignment${count === 1 ? '' : 's'} stay, so reactivating restores their cover.`,
          { count }
        ),
      });
    }
    const name = person?.fullName ?? params.username;
    return {
      title: text(KEYS.title.suspend, `Suspend ${name}`, { name }),
      verb: text(KEYS.verb.suspend, 'Suspend'),
      typed: person?.username ?? params.username,
      rows: [
        {
          label: text(KEYS.row.account, 'Account'),
          before: person ? `@${person.username}` : '—',
          after: text(KEYS.value.suspended, 'Suspended'),
        },
        {
          label: text(KEYS.row.zones, 'Zones'),
          before: person ? String(person.zones.length) : '—',
          after: text(KEYS.value.uncovered, 'Uncovered'),
        },
      ],
      checks,
      undoable: true,
      doneNote: text(KEYS.done.recorded, 'Recorded in the audit log.'),
      fingerprint: fingerprint({ person: person?.id ?? null, status: person?.status ?? null }),
    };
  },

  async execute(ctx, params) {
    const person = await findPerson(params.username);
    if (!person) throw new MaintainerError(404, `No maintainer called ${params.username}`);
    const { socketsDropped } = await suspendMaintainer(ctx.actor, person.id, auditMeta(ctx));
    return {
      result: { username: person.username, socketsDropped },
      undo: { userId: person.id },
    };
  },

  async undo(ctx, undo) {
    if (typeof undo.userId === 'number')
      await reactivateMaintainer(ctx.actor, undo.userId, auditMeta(ctx));
  },
};

const reactivateAction: ActionDefinition<typeof usernameSchema> = {
  kind: 'reactivate_maintainer',
  level: 2,
  description: 'Reactivates a suspended maintainer, restoring their sign-in and their zones.',
  schema: usernameSchema,
  parameters: objectSchema({ username: { type: 'string' } }, ['username']),
  keywords: ['reactivate', 'restore', 'unsuspend', 'enable'],
  allowed: adminOnly,

  async preview(_ctx, params): Promise<ActionPreview> {
    const person = await findPerson(params.username);
    const checks: Check[] = [];
    if (!person) {
      checks.push({
        level: 'bad',
        text: text(KEYS.check.noMaintainer, `No maintainer called ${params.username}.`, {
          username: params.username,
        }),
      });
    } else if (person.status !== 'suspended') {
      checks.push({
        level: 'bad',
        text: text(KEYS.check.notSuspended, `${person.fullName} is not suspended.`, {
          name: person.fullName,
        }),
      });
    } else {
      const zones = person.zones.map((zone) => zone.name).join(', ');
      checks.push({
        level: 'ok',
        text:
          zones === ''
            ? text(KEYS.check.restoredNoZone, 'Sign-in is restored, and they cover no zone.')
            : text(KEYS.check.restoredZones, `Sign-in is restored, and they cover ${zones}.`, {
                zones,
              }),
      });
    }
    const name = person?.fullName ?? params.username;
    return {
      title: text(KEYS.title.reactivate, `Reactivate ${name}`, { name }),
      verb: text(KEYS.verb.reactivate, 'Reactivate'),
      typed: person?.username ?? params.username,
      rows: [
        {
          label: text(KEYS.row.account, 'Account'),
          before: text(KEYS.value.suspended, 'Suspended'),
          after: text(KEYS.value.active, 'Active'),
        },
      ],
      checks,
      undoable: true,
      doneNote: text(KEYS.done.recorded, 'Recorded in the audit log.'),
      fingerprint: fingerprint({ person: person?.id ?? null, status: person?.status ?? null }),
    };
  },

  async execute(ctx, params) {
    const person = await findPerson(params.username);
    if (!person) throw new MaintainerError(404, `No maintainer called ${params.username}`);
    await reactivateMaintainer(ctx.actor, person.id, auditMeta(ctx));
    return { result: { username: person.username }, undo: { userId: person.id } };
  },

  async undo(ctx, undo) {
    if (typeof undo.userId === 'number')
      await suspendMaintainer(ctx.actor, undo.userId, auditMeta(ctx));
  },
};

/* ------------------------------------------------------------------ delete */

const deleteAction: ActionDefinition<typeof usernameSchema> = {
  kind: 'delete_maintainer',
  level: 2,
  description:
    'Deletes a maintainer account for good. Their past actions stay in the audit log. Prefer suspending someone who may come back.',
  schema: usernameSchema,
  parameters: objectSchema({ username: { type: 'string' } }, ['username']),
  keywords: ['delete', 'remove', 'erase', 'account'],
  allowed: adminOnly,

  async preview(_ctx, params): Promise<ActionPreview> {
    const person = await findPerson(params.username);
    const checks: Check[] = [];
    if (!person) {
      checks.push({
        level: 'bad',
        text: text(KEYS.check.noMaintainer, `No maintainer called ${params.username}.`, {
          username: params.username,
        }),
      });
    } else {
      const audit = await pool.query<{ n: string }>(
        'SELECT COUNT(*)::text AS n FROM audit_log WHERE actor_id = $1',
        [person.id]
      );
      const count = Number(audit.rows[0]?.n ?? 0);
      checks.push({
        level: 'ok',
        text: text(
          KEYS.check.auditKept,
          `${count} audit ${count === 1 ? 'entry is' : 'entries are'} kept, and will show as a deleted user.`,
          { count }
        ),
      });
      checks.push({
        level: 'warn',
        text: text(
          KEYS.check.cannotBeUndone,
          'This cannot be undone. If they might come back, keep them suspended instead.'
        ),
      });
    }
    const name = person?.fullName ?? params.username;
    return {
      title: text(KEYS.title.deleteAccount, `Delete ${name}'s account`, { name }),
      verb: text(KEYS.verb.deleteAccount, 'Delete account'),
      typed: person?.username ?? params.username,
      rows: [
        {
          label: text(KEYS.row.account, 'Account'),
          before: person
            ? text(KEYS.value.accountStatus, `@${person.username} · ${person.status}`, {
                username: person.username,
                status: person.status,
              })
            : '—',
          after: text(KEYS.value.deleted, 'Deleted'),
        },
        {
          label: text(KEYS.row.zones, 'Zones'),
          before: person ? String(person.zones.length) : '—',
          after: '—',
        },
      ],
      checks,
      undoable: false,
      doneNote: text(KEYS.done.accountDeleted, 'Account deleted. Audit entries kept.'),
      fingerprint: fingerprint({ person: person?.id ?? null }),
    };
  },

  async execute(ctx, params) {
    const person = await findPerson(params.username);
    if (!person) throw new MaintainerError(404, `No maintainer called ${params.username}`);
    await deleteMaintainer(ctx.actor, person.id, person.username, auditMeta(ctx));
    return { result: { username: person.username } };
  },
};

export const PEOPLE_ACTIONS: ActionDefinition[] = [
  inviteAction,
  updateAction,
  resendAction,
  signOutAction,
  suspendAction,
  reactivateAction,
  deleteAction,
];
