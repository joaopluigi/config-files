import { mkdir, readFile, writeFile, rm, stat, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const queues = new Map();
const staleLockMs = Number(process.env.WORKLOG_LOCK_STALE_MS || 30_000);
const lockWaitMs = Number(process.env.WORKLOG_LOCK_WAIT_MS || 10_000);
const token = () => randomBytes(32).toString('hex');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lockPath = (path) => `${path}.lock`;
async function lockOwner(path) {
  try {
    return (await readFile(join(lockPath(path), 'owner'), 'utf8')).trim();
  } catch (e) {
    if (e.code === 'ENOENT') return undefined;
    throw e;
  }
}

export async function withLock(key, fn) {
  const hadLocalQueue = queues.has(key);
  const previous = queues.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const queued = previous.then(() => current);
  queues.set(key, queued);
  await previous;
  const lock = lockPath(key);
  const owner = token();
  const started = Date.now();
  let acquired = false;
  try {
    for (;;) {
      try {
        await mkdir(lock);
        await writeFile(join(lock, 'owner'), owner, { flag: 'wx' });
        acquired = true;
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        let stale = false;
        try {
          stale = Date.now() - (await stat(lock)).mtimeMs > staleLockMs;
        } catch (statError) {
          if (statError.code !== 'ENOENT') throw statError;
        }
        if (stale && !hadLocalQueue) {
          const replacement = `${lock}.stale-${token()}`;
          try {
            await rename(lock, replacement);
            await rm(replacement, { recursive: true, force: true });
          } catch (renameError) {
            if (!['ENOENT', 'EEXIST'].includes(renameError.code)) throw renameError;
          }
          continue;
        }
        if (Date.now() - started >= lockWaitMs)
          throw new Error(`timed out waiting for lock: ${key}`);
        await sleep(10);
      }
    }
    return await fn();
  } finally {
    if (acquired && (await lockOwner(key)) === owner)
      await rm(lock, { recursive: true, force: true });
    release();
    if (queues.get(key) === queued) queues.delete(key);
  }
}

export async function withClaim(key, fn) {
  const lock = lockPath(key);
  const owner = token();
  let acquired = false;
  try {
    try {
      await mkdir(lock);
      await writeFile(join(lock, 'owner'), owner, { flag: 'wx' });
      acquired = true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let stale = false;
      try {
        stale = Date.now() - (await stat(lock)).mtimeMs > staleLockMs;
      } catch (statError) {
        if (statError.code !== 'ENOENT') throw statError;
      }
      if (stale) {
        const replacement = `${lock}.stale-${token()}`;
        try {
          await rename(lock, replacement);
          await rm(replacement, { recursive: true, force: true });
        } catch (renameError) {
          if (!['ENOENT', 'EEXIST'].includes(renameError.code)) throw renameError;
        }
        await mkdir(lock);
        await writeFile(join(lock, 'owner'), owner, { flag: 'wx' });
        acquired = true;
      } else {
        throw new Error(`predecessor continuation is already in progress: ${key}`);
      }
    }
    return await fn();
  } finally {
    if (acquired && (await lockOwner(key)) === owner)
      await rm(lock, { recursive: true, force: true });
  }
}

const sessionLockWaitMs = Number(process.env.WORKLOG_SESSION_LOCK_WAIT_MS || 250);
const sessionQueues = new Map();
const sessionLockRoot = (sessionPath) => join(sessionPath, '..', '.session-locks');
export const sessionLockPath = (sessionPath) =>
  join(sessionLockRoot(sessionPath), `${sessionPath.split('/').at(-1)}.lock`);

async function sessionOwner(lock) {
  try {
    return JSON.parse(await readFile(join(lock, 'owner'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function ownerState(owner) {
  if (!owner || !Number.isInteger(owner.pid) || owner.pid < 1 || typeof owner.token !== 'string')
    return 'ambiguous';
  try {
    process.kill(owner.pid, 0);
    return 'live';
  } catch (error) {
    if (error.code === 'ESRCH') return 'dead';
    return 'ambiguous';
  }
}

async function acquireSessionLock(sessionPath) {
  const lock = sessionLockPath(sessionPath);
  await mkdir(sessionLockRoot(sessionPath), { recursive: true });
  const owner = { pid: process.pid, token: token() };
  try {
    await mkdir(lock);
    await writeFile(join(lock, 'owner'), JSON.stringify(owner), { flag: 'wx' });
    return { lock, owner };
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = await sessionOwner(lock);
    const state = ownerState(existing);
    if (state === 'dead') throw new Error(`session lock owner is not running: ${sessionPath}`);
    if (state === 'ambiguous') throw new Error(`ambiguous session lock owner: ${sessionPath}`);
    const started = Date.now();
    while (Date.now() - started < sessionLockWaitMs) {
      await sleep(10);
      try {
        await mkdir(lock);
        await writeFile(join(lock, 'owner'), JSON.stringify(owner), { flag: 'wx' });
        return { lock, owner };
      } catch (retryError) {
        if (retryError.code !== 'EEXIST') throw retryError;
      }
    }
    throw new Error(`timed out waiting for session lock: ${sessionPath}`);
  }
}

export async function withSessionLock(sessionPath, fn) {
  const previous = sessionQueues.get(sessionPath) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const queued = previous.then(() => current);
  sessionQueues.set(sessionPath, queued);
  await previous;
  try {
    const { lock, owner } = await acquireSessionLock(sessionPath);
    try {
      return await fn();
    } finally {
      const currentOwner = await sessionOwner(lock);
      if (currentOwner?.pid === owner.pid && currentOwner?.token === owner.token)
        await rm(lock, { recursive: true, force: true });
    }
  } finally {
    release();
    if (sessionQueues.get(sessionPath) === queued) sessionQueues.delete(sessionPath);
  }
}
