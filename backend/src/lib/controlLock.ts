/**
 * The per-junction control lock.
 *
 * Shared by the socket and the REST command routes so neither can bypass the
 * other. A lock is a soft claim: it stops a second maintainer issuing commands
 * at the same junction, and an administrator can always override it.
 */

/** A held lock is released after this long without a command. */
export const LOCK_IDLE_MS = 5 * 60 * 1000;

export interface Lock {
  userId: number;
  username: string;
  expiresAt: number;
}

const locks = new Map<string, Lock>();

export function currentLock(junctionId: string): Lock | null {
  const lock = locks.get(junctionId);
  if (!lock) return null;
  if (lock.expiresAt <= Date.now()) {
    locks.delete(junctionId);
    return null;
  }
  return lock;
}

export function setLock(junctionId: string, userId: number, username: string): Lock {
  const lock: Lock = { userId, username, expiresAt: Date.now() + LOCK_IDLE_MS };
  locks.set(junctionId, lock);
  return lock;
}

export function clearLock(junctionId: string): void {
  locks.delete(junctionId);
}

/** Every junction this account currently holds, expired locks included. */
export function locksHeldBy(userId: number): string[] {
  const held: string[] = [];
  for (const [junctionId, lock] of locks) {
    if (lock.userId === userId && lock.expiresAt > Date.now()) held.push(junctionId);
  }
  return held;
}

/** Extends the idle window when the holder issues a command. */
export function touchLock(junctionId: string, userId: number): void {
  const lock = currentLock(junctionId);
  if (lock && lock.userId === userId) {
    lock.expiresAt = Date.now() + LOCK_IDLE_MS;
  }
}

/**
 * Whether this account may command the junction right now.
 * Returns null when allowed, or a reason when not.
 */
export function lockRefusal(junctionId: string, userId: number, role: string): string | null {
  const lock = currentLock(junctionId);
  if (!lock) return null;
  if (lock.userId === userId) return null;
  if (role === 'ADMIN') return null;
  return `${lock.username} holds control`;
}
