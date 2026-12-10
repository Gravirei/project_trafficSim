import { closeSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * A lock across Jest workers.
 *
 * Several suites write to the same tables and then assert on what the whole
 * database holds, so two of them running at once would see each other's rows —
 * and each other's `beforeEach` would delete them. They take this lock instead,
 * which makes those suites run one after another without weakening a single
 * assertion.
 *
 * It is a file, so it works across processes, and it records the pid that holds
 * it so a worker that dies mid-suite does not block the rest forever.
 */

const LOCK_PATH = path.join(os.tmpdir(), 'greenwave-test-db.lock');

function holderIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function tryTake(): boolean {
  try {
    const fd = openSync(LOCK_PATH, 'wx');
    writeFileSync(fd, String(process.pid));
    closeSync(fd);
    return true;
  } catch {
    return false;
  }
}

function clearStaleLock(): void {
  try {
    const pid = Number(readFileSync(LOCK_PATH, 'utf8'));
    if (!Number.isFinite(pid) || !holderIsAlive(pid)) unlinkSync(LOCK_PATH);
  } catch {
    // It has gone between the read and the unlink, which is fine.
  }
}

export async function acquireDbLock(timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (tryTake()) return;
    clearStaleLock();
    if (Date.now() > deadline) {
      throw new Error(`could not take the test database lock within ${timeoutMs} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

export function releaseDbLock(): void {
  try {
    const pid = Number(readFileSync(LOCK_PATH, 'utf8'));
    if (pid === process.pid) unlinkSync(LOCK_PATH);
  } catch {
    // Nothing to release.
  }
}
