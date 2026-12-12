import { Server as HttpServer } from 'http';
import { Server as SocketServer, type Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import { UserModel } from '../models/user.model';
import { AuditModel } from '../models/audit.model';
import { canControlJunction, passwordChangedSecond } from '../lib/access';
import {
  clearLock,
  currentLock,
  lockRefusal,
  locksHeldBy,
  setLock,
  touchLock,
} from '../lib/controlLock';
import { permissionRefusal, refusalFor } from '../lib/maintainers/permissions';
import { commandSchema } from '../lib/simCommand';
import { simServer } from '../engine/simServer';
import { aiModeRefusal } from '../lib/ai/guard';
import { env } from '../config/env';
import { logger } from '../config/logger';

const MAX_WS_CLIENTS = 50;

interface Presence {
  userId: number;
  username: string;
  role: string;
}

interface SocketUser {
  id: number;
  username: string;
  role: 'ADMIN' | 'MAINTAINER';
  /** What this account may do; an administrator passes every check. */
  permissions: string[];
}

const presence = new Map<string, Map<string, Presence>>();
let io: SocketServer;

/** The network map needs presence for every junction, not just the one it opened. */
function presenceCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [id, room] of presence) {
    if (room.size > 0) counts[id] = room.size;
  }
  return counts;
}

function roomOf(junctionId: string): string {
  return `junction:${junctionId}`;
}

function presenceList(junctionId: string): Presence[] {
  return [...(presence.get(junctionId)?.values() ?? [])];
}

function broadcastPresence(junctionId: string): void {
  io.to(roomOf(junctionId)).emit('junction:presence', {
    id: junctionId,
    viewers: presenceList(junctionId),
    lock: currentLock(junctionId),
  });
}

/**
 * The socket layer for junction viewing.
 *
 * Reading is open to any authenticated account: joining a junction room is
 * situational awareness. Writing needs control rights for that junction and,
 * when someone else holds the lock, either the lock itself or administrator
 * override.
 */
export function initializeWebSocket(httpServer: HttpServer, corsOrigin: string): SocketServer {
  io = new SocketServer(httpServer, {
    cors: { origin: corsOrigin, methods: ['GET', 'POST'] },
  });

  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('Authentication error: Token required'));

    let userId: number;
    let issuedAt: number;
    let tokenVersion: number;
    try {
      const decoded = jwt.verify(token, env.JWT_SECRET) as {
        id: number;
        iat: number;
        tv?: number;
      };
      userId = decoded.id;
      issuedAt = decoded.iat;
      tokenVersion = typeof decoded.tv === 'number' ? decoded.tv : 0;
    } catch {
      return next(new Error('Authentication error: Invalid or expired token'));
    }

    const user = await UserModel.findById(userId);
    if (!user || user.must_change_password || user.status === 'suspended') {
      return next(new Error('Authentication error: Invalid or expired token'));
    }
    if (issuedAt < passwordChangedSecond(user.password_changed_at)) {
      return next(new Error('Authentication error: Invalid or expired token'));
    }
    if (tokenVersion !== user.token_version) {
      return next(new Error('Authentication error: Invalid or expired token'));
    }

    socket.data.user = {
      id: user.id,
      username: user.username,
      role: user.role,
      permissions: await UserModel.permissions(user.id),
    } satisfies SocketUser;
    next();
  });

  simServer.setBroadcaster((snapshot) => {
    io.to(roomOf(snapshot.id)).emit('junction:tick', snapshot);
  });

  simServer.setLogBroadcaster((id, entries) => {
    io.to(roomOf(id)).emit('junction:log', { id, entries });
  });

  // The map does not need 10 Hz; one frame a second is plenty for markers.
  const networkInterval = setInterval(() => {
    io.to('network').emit('network:status', {
      junctions: simServer.networkStatus(),
      viewers: presenceCounts(),
    });
  }, 1000);
  networkInterval.unref();

  io.on('connection', (socket: Socket) => {
    if (io.sockets.sockets.size > MAX_WS_CLIENTS) {
      socket.emit('error', { message: 'Server at capacity' });
      socket.disconnect(true);
      return;
    }

    const user = socket.data.user as SocketUser;
    const joined = new Set<string>();

    // The map opts into the network room; a desk-only client does not need it.
    socket.on('network:subscribe', () => {
      socket.join('network');
    });

    socket.on('junction:join', (payload: { id?: string }) => {
      const id = typeof payload?.id === 'string' ? payload.id : '';
      if (!simServer.has(id)) {
        socket.emit('junction:error', { id, error: 'unknown junction' });
        return;
      }

      socket.join(roomOf(id));
      joined.add(id);
      if (!presence.has(id)) presence.set(id, new Map());
      presence
        .get(id)!
        .set(socket.id, { userId: user.id, username: user.username, role: user.role });

      socket.emit('junction:def', { id, def: simServer.def(id) });
      const snapshot = simServer.snapshot(id);
      if (snapshot) socket.emit('junction:tick', snapshot);
      socket.emit('junction:log', { id, entries: simServer.logs(id) });
      broadcastPresence(id);
    });

    socket.on('junction:leave', (payload: { id?: string }) => {
      const id = typeof payload?.id === 'string' ? payload.id : '';
      leave(socket, id, user);
      joined.delete(id);
    });

    socket.on('junction:take-control', async (payload: { id?: string }) => {
      const id = typeof payload?.id === 'string' ? payload.id : '';
      if (!simServer.has(id)) return;

      // The lock is released when its holder stops watching, so it can only be
      // taken by a socket that is watching.
      if (!joined.has(id)) {
        socket.emit('junction:error', { id, error: 'Join the junction before taking control' });
        return;
      }

      if (!(await canControlJunction(user.id, user.role, id))) {
        socket.emit('junction:error', { id, error: 'You are not assigned to this junction' });
        return;
      }

      const denied = refusalFor(user.role, user.permissions, 'control');
      if (denied) {
        socket.emit('junction:error', { id, error: denied });
        await AuditModel.append({
          actorId: user.id,
          actorRole: user.role,
          junctionId: id,
          action: 'command.refused',
          after: { reason: denied, wanted: 'control' },
        });
        return;
      }

      const refusal = lockRefusal(id, user.id, user.role);
      if (refusal) {
        socket.emit('junction:error', { id, error: refusal });
        return;
      }

      setLock(id, user.id, user.username);
      await AuditModel.append({
        actorId: user.id,
        actorRole: user.role,
        junctionId: id,
        action: 'control.taken',
      });
      broadcastPresence(id);
    });

    socket.on('junction:release-control', async (payload: { id?: string }) => {
      const id = typeof payload?.id === 'string' ? payload.id : '';
      const lock = currentLock(id);
      if (!lock) return;
      if (lock.userId !== user.id && user.role !== 'ADMIN') return;

      clearLock(id);
      await AuditModel.append({
        actorId: user.id,
        actorRole: user.role,
        junctionId: id,
        action: 'control.released',
      });
      broadcastPresence(id);
    });

    socket.on('junction:command', async (payload: { id?: string; command?: unknown }) => {
      const id = typeof payload?.id === 'string' ? payload.id : '';
      if (!simServer.has(id)) return;

      const refuse = async (reason: string) => {
        // A refused command is worth recording: it is how an operator finds out
        // someone tried to act on a junction they do not control. It is
        // recorded before the person is told, so the log never lags the answer.
        await AuditModel.append({
          actorId: user.id,
          actorRole: user.role,
          junctionId: id,
          action: 'command.refused',
          after: { reason },
        });
        socket.emit('junction:error', { id, error: reason });
      };

      const parsed = commandSchema.safeParse(payload?.command);
      if (!parsed.success) {
        await refuse('Malformed command');
        return;
      }
      const command = parsed.data;

      const aiRefusal = command.kind === 'setMode' ? await aiModeRefusal(id, command.mode) : null;
      if (aiRefusal) {
        await refuse(aiRefusal);
        return;
      }

      if (!(await canControlJunction(user.id, user.role, id))) {
        await refuse('You are not assigned to this junction');
        return;
      }

      const denied = permissionRefusal(user.role, user.permissions, command);
      if (denied) {
        await refuse(denied);
        return;
      }

      const refusal = lockRefusal(id, user.id, user.role);
      if (refusal) {
        await refuse(refusal);
        return;
      }

      const before = simServer.snapshot(id);
      const result = await simServer.apply(id, command);
      if (!result.ok) {
        await refuse(result.reason);
        return;
      }

      touchLock(id, user.id);
      await AuditModel.append({
        actorId: user.id,
        actorRole: user.role,
        junctionId: id,
        action: `command.${command.kind}`,
        before: before && { mode: before.mode, phase: before.phase, interval: before.interval },
        after: result.status,
      });

      socket.emit('junction:command-ok', { id, kind: command.kind, status: result.status });
    });

    socket.on('disconnect', () => {
      for (const id of joined) leave(socket, id, user);
      logger.info({ socketId: socket.id }, 'Client disconnected');
    });
  });

  logger.info('WebSocket server initialized');
  return io;
}

/**
 * Drops every socket this account has and releases the junctions it holds.
 *
 * Suspending an account calls this, so a suspended maintainer cannot keep
 * watching or holding a lock on the strength of a connection that was opened
 * before the suspension.
 */
export async function disconnectUser(userId: number, reason: string): Promise<number> {
  let dropped = 0;
  // The API can run without the socket layer, in which case there is nobody to
  // disconnect; the locks below are still released.
  for (const socket of io ? io.sockets.sockets.values() : []) {
    const user = socket.data.user as SocketUser | undefined;
    if (user?.id !== userId) continue;
    socket.disconnect(true);
    dropped++;
  }

  for (const junctionId of locksHeldBy(userId)) {
    clearLock(junctionId);
    await AuditModel.append({
      actorId: userId,
      actorRole: 'MAINTAINER',
      junctionId,
      action: 'control.released',
      after: { reason },
    });
    broadcastPresence(junctionId);
  }

  return dropped;
}

function leave(socket: Socket, junctionId: string, user: SocketUser): void {
  if (!junctionId) return;
  socket.leave(roomOf(junctionId));

  const room = presence.get(junctionId);
  if (room) {
    room.delete(socket.id);
    if (room.size === 0) presence.delete(junctionId);
  }

  // A lock is released when its holder stops watching the junction.
  const lock = currentLock(junctionId);
  if (lock && lock.userId === user.id && !stillWatching(junctionId, user.id)) {
    clearLock(junctionId);
  }

  broadcastPresence(junctionId);
}

function stillWatching(junctionId: string, userId: number): boolean {
  return presenceList(junctionId).some((p) => p.userId === userId);
}
