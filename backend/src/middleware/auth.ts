import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { UserModel, type Role } from '../models/user.model';
import { canControlJunction, passwordChangedSecond } from '../lib/access';

export interface AuthenticatedUser {
  id: number;
  username: string;
  role: Role;
  mustChangePassword: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      requestId?: string;
    }
  }
}

/**
 * Verifies the bearer token, then reloads the account so a role change or a
 * password reset takes effect immediately rather than at token expiry.
 */
export async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  let userId: number;
  let issuedAt: number;
  let tokenVersion: number;
  try {
    const decoded = jwt.verify(authHeader.slice(7), env.JWT_SECRET) as {
      id: number;
      iat: number;
      tv?: number;
    };
    userId = decoded.id;
    issuedAt = decoded.iat;
    // A token minted before token versions existed counts as version zero.
    tokenVersion = typeof decoded.tv === 'number' ? decoded.tv : 0;
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  const user = await UserModel.findById(userId);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  // A token minted before the last password change is no longer trustworthy.
  if (issuedAt < passwordChangedSecond(user.password_changed_at)) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  // Suspending an account or signing it out everywhere bumps the version, so
  // every token it already has stops working on the next request.
  if (tokenVersion !== user.token_version) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  // And a suspended account is refused outright, whatever the token says.
  if (user.status === 'suspended') {
    res.status(401).json({ error: 'This account is suspended' });
    return;
  }

  req.user = {
    id: user.id,
    username: user.username,
    role: user.role,
    mustChangePassword: user.must_change_password,
  };
  next();
}

/**
 * Holds an account on its forced password change. Applied to everything except
 * the endpoints needed to complete that change.
 */
export function requireUsableAccount(req: Request, res: Response, next: NextFunction): void {
  if (req.user?.mustChangePassword) {
    res.status(403).json({ error: 'Password change required', code: 'PASSWORD_CHANGE_REQUIRED' });
    return;
  }
  next();
}

export function authorize(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: 'Insufficient permissions' });
      return;
    }
    next();
  };
}

/**
 * Gates a mutating junction route on the `:id` path parameter. Administrators
 * pass; a maintainer passes only for junctions in their assigned subsystems.
 */
export function requireJunctionControl(req: Request, res: Response, next: NextFunction): void {
  const user = req.user;
  if (!user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const raw = req.params.id;
  const junctionId = Array.isArray(raw) ? raw[0] : raw;
  if (!junctionId) {
    res.status(400).json({ error: 'Junction id required' });
    return;
  }

  canControlJunction(user.id, user.role, junctionId)
    .then((allowed) => {
      if (!allowed) {
        res.status(403).json({ error: 'You are not assigned to this junction' });
        return;
      }
      next();
    })
    .catch(next);
}
