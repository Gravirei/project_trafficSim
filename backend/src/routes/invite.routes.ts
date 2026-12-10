import { Router, Request, Response } from 'express';
import { createHash } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import pool from '../config/db';
import { UserModel } from '../models/user.model';
import { AuditModel } from '../models/audit.model';
import { controllableJunctionIds } from '../lib/access';
import { env } from '../config/env';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../lib/errors';

/**
 * Accepting an invite. Public, because the person has no account yet.
 *
 * The token is never stored: only its SHA-256 is, so a dump of the table gives
 * nobody a usable invite.
 */

const router = Router();

const acceptSchema = z.object({ password: z.string().min(8).max(128) }).strict();

/** The same token hashing the issuer used. */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

interface InviteRow {
  id: string;
  user_id: number;
  expires_at: Date;
  used_at: Date | null;
  username: string;
  email: string | null;
  full_name: string | null;
  status: 'active' | 'suspended';
}

async function findInvite(token: string): Promise<InviteRow | null> {
  const result = await pool.query<InviteRow>(
    `SELECT i.id, i.user_id, i.expires_at, i.used_at,
            u.username, u.email, u.full_name, u.status
       FROM invite i JOIN users u ON u.id = i.user_id
      WHERE i.token_hash = $1`,
    [hashToken(token)]
  );
  return result.rows[0] ?? null;
}

/** Why an invite cannot be used, or null when it can. */
function unusable(invite: InviteRow | null): string | null {
  if (!invite) return 'This invite is not valid';
  if (invite.used_at) return 'This invite has already been used';
  if (invite.expires_at.getTime() <= Date.now()) return 'This invite has expired';
  if (invite.status === 'suspended') return 'This account is suspended';
  return null;
}

router.get(
  '/:token',
  asyncHandler(async (req: Request, res: Response) => {
    const invite = await findInvite(req.params.token as string);
    const reason = unusable(invite);
    if (reason || !invite) {
      res.status(404).json({ error: reason ?? 'This invite is not valid' });
      return;
    }
    res.json({
      data: {
        fullName: invite.full_name ?? invite.username,
        username: invite.username,
        email: invite.email,
        expiresAt: invite.expires_at.toISOString(),
      },
    });
  })
);

router.post(
  '/:token',
  validate({ body: acceptSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { password } = req.body as z.infer<typeof acceptSchema>;
    const invite = await findInvite(req.params.token as string);
    const reason = unusable(invite);
    if (reason || !invite) {
      res.status(404).json({ error: reason ?? 'This invite is not valid' });
      return;
    }

    await UserModel.setPassword(invite.user_id, await bcrypt.hash(password, 10));
    await pool.query('UPDATE invite SET used_at = NOW() WHERE id = $1', [invite.id]);

    await AuditModel.append({
      actorId: invite.user_id,
      actorRole: 'MAINTAINER',
      junctionId: null,
      action: 'auth.invite_accepted',
      after: { userId: invite.user_id, username: invite.username },
    });

    const user = await UserModel.findById(invite.user_id);
    const [subsystemIds, junctionIds] = await Promise.all([
      UserModel.subsystemIds(invite.user_id),
      controllableJunctionIds(invite.user_id, 'MAINTAINER'),
    ]);

    res.json({
      token: jwt.sign(
        {
          id: invite.user_id,
          username: invite.username,
          role: 'MAINTAINER',
          tv: user?.token_version ?? 0,
        },
        env.JWT_SECRET,
        { expiresIn: env.JWT_EXPIRES_IN as unknown as number } as jwt.SignOptions
      ),
      user: {
        id: invite.user_id,
        username: invite.username,
        email: invite.email,
        role: 'MAINTAINER',
        mustChangePassword: false,
      },
      subsystemIds,
      controllableJunctionIds: junctionIds,
    });
  })
);

export default router;
