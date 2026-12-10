import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { UserModel } from '../models/user.model';
import { SubsystemModel } from '../models/subsystem.model';
import { JunctionModel } from '../models/junction.model';
import { simServer } from '../engine/simServer';
import { AuditModel } from '../models/audit.model';
import { authenticate, authorize, requireUsableAccount } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';
import maintainersRouter from './maintainers.routes';

const router = Router();

router.use(authenticate, requireUsableAccount, authorize('ADMIN'));

// The maintainer pages: the roster, coverage, the schedule, leave and invites.
router.use(maintainersRouter);

const createUserSchema = z
  .object({
    username: z.string().min(3).max(50),
    email: z.string().email(),
    password: z.string().min(8).max(128),
    subsystemIds: z.array(z.number().int().positive()).default([]),
  })
  .strict();

const updateAssignmentsSchema = z
  .object({ subsystemIds: z.array(z.number().int().positive()) })
  .strict();

const resetPasswordSchema = z.object({ password: z.string().min(8).max(128) }).strict();

const createSubsystemSchema = z
  .object({
    slug: z
      .string()
      .min(2)
      .max(50)
      .regex(/^[a-z0-9-]+$/, 'Slug must be lowercase letters, digits and dashes'),
    name: z.string().min(2).max(100),
    description: z.string().max(500).nullable().default(null),
  })
  .strict();

const updateSubsystemSchema = z
  .object({
    name: z.string().min(2).max(100),
    description: z.string().max(500).nullable().default(null),
  })
  .strict();

const assignJunctionSchema = z.object({ subsystemId: z.number().int().positive() }).strict();

const idParamSchema = z.object({ id: z.coerce.number().int().positive() });

export {
  createUserSchema,
  updateAssignmentsSchema,
  resetPasswordSchema,
  createSubsystemSchema,
  updateSubsystemSchema,
  assignJunctionSchema,
};

/** Rejects an assignment list that names a subsystem which does not exist. */
async function assertSubsystemsExist(subsystemIds: number[]): Promise<string | null> {
  for (const id of subsystemIds) {
    if (!(await SubsystemModel.findById(id))) return `Unknown subsystem: ${id}`;
  }
  return null;
}

router.get(
  '/users',
  asyncHandler(async (_req: Request, res: Response) => {
    const users = await UserModel.list();
    const withSubsystems = await Promise.all(
      users.map(async (user) => ({
        ...user,
        subsystemIds: await UserModel.subsystemIds(user.id),
      }))
    );
    res.json({ data: withSubsystems });
  })
);

router.post(
  '/users',
  validate({ body: createUserSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { username, email, password, subsystemIds } = req.body as z.infer<
      typeof createUserSchema
    >;
    const actor = req.user!;

    const invalid = await assertSubsystemsExist(subsystemIds);
    if (invalid) {
      res.status(400).json({ error: invalid });
      return;
    }

    if (await UserModel.findByEmail(email)) {
      res.status(409).json({ error: 'Email already registered' });
      return;
    }
    if (await UserModel.findByUsername(username)) {
      res.status(409).json({ error: 'Username already taken' });
      return;
    }

    let created;
    try {
      created = await UserModel.createWithSubsystems(
        username,
        email,
        await bcrypt.hash(password, 10),
        'MAINTAINER',
        true,
        subsystemIds
      );
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        res.status(409).json({ error: 'That username or email is already registered' });
        return;
      }
      throw err;
    }

    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.user_created',
      after: { id: created.id, username, email, role: 'MAINTAINER', subsystemIds },
    });

    res.status(201).json({ data: { ...created, subsystemIds } });
  })
);

router.put(
  '/users/:id/subsystems',
  validate({ params: idParamSchema, body: updateAssignmentsSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParamSchema>;
    const { subsystemIds } = req.body as z.infer<typeof updateAssignmentsSchema>;
    const actor = req.user!;

    const target = await UserModel.findById(id);
    if (!target) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const invalid = await assertSubsystemsExist(subsystemIds);
    if (invalid) {
      res.status(400).json({ error: invalid });
      return;
    }

    const before = await UserModel.subsystemIds(id);
    await UserModel.setSubsystems(id, subsystemIds);

    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.assignments_changed',
      before: { userId: id, subsystemIds: before },
      after: { userId: id, subsystemIds },
    });

    res.json({ data: { userId: id, subsystemIds } });
  })
);

router.post(
  '/users/:id/reset-password',
  validate({ params: idParamSchema, body: resetPasswordSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParamSchema>;
    const { password } = req.body as z.infer<typeof resetPasswordSchema>;
    const actor = req.user!;

    const target = await UserModel.findById(id);
    if (!target) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    await UserModel.resetPassword(id, await bcrypt.hash(password, 10));

    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.password_reset',
      after: { userId: id, username: target.username, mustChangePassword: true },
    });

    res.json({ ok: true });
  })
);

router.delete(
  '/users/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParamSchema>;
    const actor = req.user!;

    if (id === actor.id) {
      res.status(400).json({ error: 'You cannot delete your own account' });
      return;
    }

    const target = await UserModel.findById(id);
    if (!target) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    await UserModel.remove(id);
    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.user_deleted',
      before: { id, username: target.username, email: target.email },
    });

    res.json({ ok: true });
  })
);

router.get(
  '/subsystems',
  asyncHandler(async (_req: Request, res: Response) => {
    res.json({ data: await SubsystemModel.list() });
  })
);

router.post(
  '/subsystems',
  validate({ body: createSubsystemSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { slug, name, description } = req.body as z.infer<typeof createSubsystemSchema>;
    const actor = req.user!;

    try {
      const created = await SubsystemModel.create(slug, name, description);
      await AuditModel.append({
        actorId: actor.id,
        actorRole: actor.role,
        junctionId: null,
        action: 'admin.subsystem_created',
        after: { id: created.id, slug, name },
      });
      res.status(201).json({ data: created });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        res.status(409).json({ error: 'That slug is already in use' });
        return;
      }
      throw err;
    }
  })
);

router.put(
  '/subsystems/:id',
  validate({ params: idParamSchema, body: updateSubsystemSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as z.infer<typeof idParamSchema>;
    const { name, description } = req.body as z.infer<typeof updateSubsystemSchema>;
    const actor = req.user!;

    const before = await SubsystemModel.findById(id);
    if (!before) {
      res.status(404).json({ error: 'Subsystem not found' });
      return;
    }

    const updated = await SubsystemModel.update(id, name, description);
    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.subsystem_updated',
      before: { name: before.name, description: before.description },
      after: { name, description },
    });

    res.json({ data: updated });
  })
);

router.put(
  '/junctions/:id/subsystem',
  validate({ params: z.object({ id: z.string().min(1).max(32) }), body: assignJunctionSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params as unknown as { id: string };
    const { subsystemId } = req.body as z.infer<typeof assignJunctionSchema>;
    const actor = req.user!;

    if (!(await SubsystemModel.findById(subsystemId))) {
      res.status(404).json({ error: 'Subsystem not found' });
      return;
    }
    if (!(await JunctionModel.getById(id))) {
      res.status(404).json({ error: `junction not found: ${id}` });
      return;
    }

    const before = await SubsystemModel.subsystemIdForJunction(id);
    await SubsystemModel.assignJunction(id, subsystemId);

    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: id,
      action: 'admin.junction_subsystem_changed',
      before: { subsystemId: before },
      after: { subsystemId },
    });

    res.json({ data: { junctionId: id, subsystemId } });
  })
);

export default router;

const speedSchema = z.object({ speed: z.number().int().min(1).max(300) }).strict();

/**
 * The simulation clock rate. This exists so a demonstration does not take
 * hours; metrics stay stamped in simulation time.
 */
router.put(
  '/simulation/speed',
  validate({ body: speedSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { speed } = req.body as z.infer<typeof speedSchema>;
    const actor = req.user!;

    simServer.setSpeed(speed);
    await AuditModel.append({
      actorId: actor.id,
      actorRole: actor.role,
      junctionId: null,
      action: 'admin.simulation_speed_changed',
      after: { speed },
    });

    res.json({ data: { speed: simServer.getSpeed() } });
  })
);
