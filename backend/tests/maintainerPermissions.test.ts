import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { io as connect, type Socket } from 'socket.io-client';
import app from '../src/app';
import pool from '../src/config/db';
import { env } from '../src/config/env';
import { UserModel } from '../src/models/user.model';
import { simServer } from '../src/engine/simServer';
import { initializeWebSocket } from '../src/websocket/liveSocket';
import { acquireDbLock, releaseDbLock } from './helpers/dbLock';

/**
 * What a maintainer may do, enforced in both command paths, and what happens
 * to a token when the account is suspended.
 */

jest.setTimeout(900_000);

const USERNAME = 'perm-test-maintainer';
const EMAIL = 'perm-test@example.com';

let maintainerId = 0;
let adminToken = '';
let junctionId = '';
let server: http.Server;
let io: ReturnType<typeof initializeWebSocket>;
let port = 0;

const tokenFor = (id: number, username: string, role: string, tv = 0): string =>
  jwt.sign({ id, username, role, tv }, env.JWT_SECRET, { expiresIn: '1h' });

beforeAll(async () => {
  await acquireDbLock();

  const admin = await pool.query<{ id: number; username: string }>(
    "SELECT id, username FROM users WHERE role = 'ADMIN' LIMIT 1"
  );
  adminToken = tokenFor(admin.rows[0].id, admin.rows[0].username, 'ADMIN');

  const junction = await pool.query<{ id: string }>(
    "SELECT id FROM junction_def WHERE code = 'T01'"
  );
  junctionId = junction.rows[0].id;

  await pool.query('DELETE FROM users WHERE username = $1', [USERNAME]);
  const created = await pool.query<{ id: number }>(
    `INSERT INTO users (username, email, password_hash, role, must_change_password)
     VALUES ($1, $2, $3, 'MAINTAINER', FALSE) RETURNING id`,
    [USERNAME, EMAIL, await bcrypt.hash('irrelevant', 10)]
  );
  maintainerId = created.rows[0].id;
  await pool.query(
    `INSERT INTO maintainer_subsystem (user_id, subsystem_id)
     SELECT $1, subsystem_id FROM junction_subsystem WHERE junction_id = $2`,
    [maintainerId, junctionId]
  );

  await simServer.initialize();
  server = http.createServer(app);
  io = initializeWebSocket(server, '*');
  await new Promise<void>((resolve) => server.listen(0, resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await pool.query('DELETE FROM users WHERE username = $1', [USERNAME]);
  simServer.stop();
  // A socket whose handshake was refused can still be holding its transport
  // open, and server.close() waits for every connection. Closing the socket
  // server drops them all, and the http server then closes at once.
  io.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  releaseDbLock();
  await pool.end();
});

beforeEach(async () => {
  await pool.query('DELETE FROM audit_log WHERE junction_id = $1', [junctionId]);
  await pool.query('UPDATE users SET status = $2, token_version = 0 WHERE id = $1', [
    maintainerId,
    'active',
  ]);
  await UserModel.setPermissions(maintainerId, ['control', 'mode', 'preempt']);
});

const maintainerToken = (): string => tokenFor(maintainerId, USERNAME, 'MAINTAINER');

/**
 * A refusal that names this permission, once the server has written it.
 *
 * The socket answers before it appends to the audit log, and a socket from the
 * previous test can still be appending, so this waits for its own row rather
 * than reading whichever row happens to be newest.
 */
async function refusalMentioning(needle: string): Promise<string | null> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const rows = await pool.query<{ after: { reason?: string } }>(
      `SELECT after FROM audit_log
        WHERE action = 'command.refused' AND junction_id = $1 AND after->>'reason' LIKE $2
        ORDER BY id DESC LIMIT 1`,
      [junctionId, `%${needle}%`]
    );
    if (rows.rows[0]?.after.reason) return rows.rows[0].after.reason;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return null;
}

async function refused(): Promise<string | null> {
  const rows = await pool.query<{ after: { reason?: string } }>(
    "SELECT after FROM audit_log WHERE action = 'command.refused' AND junction_id = $1 ORDER BY id DESC LIMIT 1",
    [junctionId]
  );
  return rows.rows[0]?.after.reason ?? null;
}

/** Sends one command over the socket and reports whichever answer comes back. */
async function socketCommand(
  token: string,
  command: unknown
): Promise<{ ok?: unknown; error?: string }> {
  const socket = await socketFor(token);
  return new Promise((resolve) => {
    const done = (outcome: { ok?: unknown; error?: string }) => {
      socket.disconnect();
      resolve(outcome);
    };
    socket.on('junction:error', (payload: { error: string }) => done({ error: payload.error }));
    socket.on('junction:command-ok', (payload: unknown) => done({ ok: payload }));
    socket.emit('junction:join', { id: junctionId });
    setTimeout(() => socket.emit('junction:command', { id: junctionId, command }), 150);
  });
}

function socketFor(token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(`http://localhost:${port}`, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
    });
    socket.on('connect', () => resolve(socket));
    socket.on('connect_error', reject);
  });
}

describe('the REST command path', () => {
  it('lets a maintainer with the permission through', async () => {
    const res = await request(app)
      .post(`/api/commands/${junctionId}/set-mode`)
      .set('Authorization', `Bearer ${maintainerToken()}`)
      .send({ mode: 'actuated' });
    expect(res.status).toBe(200);
  });

  it('refuses a command the maintainer has no permission for, and records why', async () => {
    await UserModel.setPermissions(maintainerId, ['control']);

    const res = await request(app)
      .post(`/api/commands/${junctionId}/set-mode`)
      .set('Authorization', `Bearer ${maintainerToken()}`)
      .send({ mode: 'fixed' });

    expect(res.status).toBe(403);
    expect(res.body.reason).toContain('mode');
    expect(await refused()).toContain('mode');
  });

  it('refuses manual to a technician, and says which permission is missing', async () => {
    const res = await request(app)
      .post(`/api/commands/${junctionId}/set-mode`)
      .set('Authorization', `Bearer ${maintainerToken()}`)
      .send({ mode: 'manual' });

    expect(res.status).toBe(403);
    expect(res.body.reason).toContain('manual');
    expect(await refused()).toContain('manual');
    expect((await simServer.snapshot(junctionId))?.mode).not.toBe('manual');
  });

  it('still lets a technician switch between adaptive, fixed and AI', async () => {
    for (const mode of ['actuated', 'fixed', 'ai'] as const) {
      const res = await request(app)
        .post(`/api/commands/${junctionId}/set-mode`)
        .set('Authorization', `Bearer ${maintainerToken()}`)
        .send({ mode });
      expect([mode, res.status]).toEqual([mode, 200]);
    }
  });

  it('lets a senior technician switch to manual', async () => {
    await UserModel.setPermissions(maintainerId, ['control', 'mode', 'manual', 'preempt']);

    const res = await request(app)
      .post(`/api/commands/${junctionId}/set-mode`)
      .set('Authorization', `Bearer ${maintainerToken()}`)
      .send({ mode: 'manual' });

    expect(res.status).toBe(200);
    expect((await simServer.snapshot(junctionId))?.mode).toBe('manual');
  });

  it('refuses manual to an account that may hold phases but not switch modes', async () => {
    await UserModel.setPermissions(maintainerId, ['control', 'manual']);

    const res = await request(app)
      .post(`/api/commands/${junctionId}/set-mode`)
      .set('Authorization', `Bearer ${maintainerToken()}`)
      .send({ mode: 'manual' });

    expect(res.status).toBe(403);
    expect(res.body.reason).toContain('mode');
  });

  it('gives a maintainer no timing permission until an admin grants one', async () => {
    const held = await UserModel.permissions(maintainerId);
    expect(held).not.toContain('timing');
  });

  it('tells the console which permissions this account holds', async () => {
    await UserModel.setPermissions(maintainerId, ['control', 'mode']);

    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${maintainerToken()}`);

    expect(res.status).toBe(200);
    expect(res.body.permissions.sort()).toEqual(['control', 'mode']);
  });

  it('lets an administrator do everything', async () => {
    await request(app)
      .post(`/api/commands/${junctionId}/set-mode`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ mode: 'actuated' });
    const res = await request(app)
      .post(`/api/commands/${junctionId}/preempt`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ leg: 0 });
    expect([200, 400, 409]).toContain(res.status);
  });
});

describe('the socket command path', () => {
  it('refuses a command the maintainer has no permission for', async () => {
    await UserModel.setPermissions(maintainerId, ['control']);
    const socket = await socketFor(maintainerToken());

    const error = await new Promise<{ error: string }>((resolve) => {
      socket.on('junction:error', resolve);
      socket.emit('junction:join', { id: junctionId });
      setTimeout(
        () =>
          socket.emit('junction:command', {
            id: junctionId,
            command: { kind: 'setMode', mode: 'fixed' },
          }),
        150
      );
    });

    expect(error.error).toContain('mode');
    expect(await refused()).toContain('mode');
    socket.disconnect();
  });

  it('refuses taking control without the control permission', async () => {
    await UserModel.setPermissions(maintainerId, ['mode']);
    const socket = await socketFor(maintainerToken());

    const error = await new Promise<{ error: string }>((resolve) => {
      socket.on('junction:error', resolve);
      socket.emit('junction:join', { id: junctionId });
      setTimeout(() => socket.emit('junction:take-control', { id: junctionId }), 150);
    });

    expect(error.error).toContain('control');
    socket.disconnect();
  });

  it('refuses a timing change over the socket without the timing permission', async () => {
    const outcome = await socketCommand(maintainerToken(), { kind: 'setTiming', thru: 30 });
    expect(outcome.error).toContain('timing');
    expect(await refusalMentioning('timing')).toContain('timing');
  });

  it('allows a timing change over the socket with it', async () => {
    await UserModel.setPermissions(maintainerId, ['control', 'mode', 'preempt', 'timing']);

    const outcome = await socketCommand(maintainerToken(), { kind: 'setTiming', thru: 30 });
    expect(outcome.error).toBeUndefined();
    expect(outcome.ok).toBeDefined();
  });

  it('refuses manual over the socket to a technician and allows it to a senior', async () => {
    const refusedManual = await socketCommand(maintainerToken(), {
      kind: 'setMode',
      mode: 'manual',
    });
    expect(refusedManual.error).toContain('manual');
    expect(await refusalMentioning('manual')).toContain('manual');

    await UserModel.setPermissions(maintainerId, ['control', 'mode', 'manual', 'preempt']);
    const allowed = await socketCommand(maintainerToken(), { kind: 'setMode', mode: 'manual' });
    expect(allowed.error).toBeUndefined();
  });

  it('rejects a token minted before the account was suspended', async () => {
    const stale = maintainerToken();
    await pool.query(
      'UPDATE users SET status = $2, token_version = token_version + 1 WHERE id = $1',
      [maintainerId, 'suspended']
    );

    const res = await request(app)
      .post(`/api/commands/${junctionId}/set-mode`)
      .set('Authorization', `Bearer ${stale}`)
      .send({ mode: 'actuated' });
    expect(res.status).toBe(401);

    await expect(socketFor(stale)).rejects.toThrow(/Authentication error/);
  });

  it('rejects a suspended account even with a fresh token', async () => {
    await pool.query("UPDATE users SET status = 'suspended' WHERE id = $1", [maintainerId]);
    const fresh = maintainerToken();

    const res = await request(app)
      .post(`/api/commands/${junctionId}/set-mode`)
      .set('Authorization', `Bearer ${fresh}`)
      .send({ mode: 'actuated' });
    expect(res.status).toBe(401);
  });
});
