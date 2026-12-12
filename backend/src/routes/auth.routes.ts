import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { UserModel } from '../models/user.model';
import { AuditModel } from '../models/audit.model';
import { authenticate } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { loginRateLimiter } from '../middleware/rateLimit';
import { asyncHandler } from '../lib/errors';
import { controllableJunctionIds } from '../lib/access';
import { env } from '../config/env';

const router = Router();

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1, 'Password required'),
});

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(8).max(128),
  })
  .strict();

export { loginSchema, changePasswordSchema };

function issueToken(id: number, username: string, role: string, tokenVersion: number): string {
  return jwt.sign({ id, username, role, tv: tokenVersion }, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN as unknown as number,
  } as jwt.SignOptions);
}

router.post(
  '/login',
  loginRateLimiter,
  validate({ body: loginSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { email, password } = req.body as z.infer<typeof loginSchema>;

    const user = await UserModel.findByEmail(email);
    // Compare against a dummy hash when the account is missing so a wrong
    // address and a wrong password take the same time to answer.
    const hash =
      user?.password_hash ?? '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidin';
    const valid = await bcrypt.compare(password, hash);

    if (!user || !valid) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    // A suspended account cannot sign in at all; its tokens are already dead.
    if (user.status === 'suspended') {
      res.status(403).json({ error: 'This account is suspended' });
      return;
    }

    await UserModel.touchLogin(user.id);

    await AuditModel.append({
      actorId: user.id,
      actorRole: user.role,
      junctionId: null,
      action: 'auth.login',
    });

    // Assignments and permissions come back with the login so the client does
    // not need a second round-trip before it can render the right shell.
    const [subsystemIds, junctionIds, permissions] = await Promise.all([
      UserModel.subsystemIds(user.id),
      controllableJunctionIds(user.id, user.role),
      UserModel.permissions(user.id),
    ]);

    res.json({
      token: issueToken(user.id, user.username, user.role, user.token_version),
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        mustChangePassword: user.must_change_password,
      },
      subsystemIds,
      controllableJunctionIds: junctionIds,
      permissions,
    });
  })
);

router.get(
  '/me',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const [subsystemIds, junctionIds, permissions] = await Promise.all([
      UserModel.subsystemIds(user.id),
      controllableJunctionIds(user.id, user.role),
      UserModel.permissions(user.id),
    ]);

    res.json({
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        mustChangePassword: user.mustChangePassword,
      },
      // null means every junction, which is the administrator case.
      subsystemIds,
      controllableJunctionIds: junctionIds,
      permissions,
    });
  })
);

router.post(
  '/change-password',
  authenticate,
  validate({ body: changePasswordSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { currentPassword, newPassword } = req.body as z.infer<typeof changePasswordSchema>;
    const user = req.user!;

    const record = await UserModel.findById(user.id);
    if (!record) {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }

    const valid = await bcrypt.compare(currentPassword, record.password_hash);
    if (!valid) {
      res.status(401).json({ error: 'Current password is incorrect' });
      return;
    }

    if (currentPassword === newPassword) {
      res.status(400).json({ error: 'New password must differ from the current one' });
      return;
    }

    await UserModel.setPassword(user.id, await bcrypt.hash(newPassword, 10));
    await AuditModel.append({
      actorId: user.id,
      actorRole: user.role,
      junctionId: null,
      action: 'auth.password_changed',
    });

    res.json({ ok: true });
  })
);

export default router;
