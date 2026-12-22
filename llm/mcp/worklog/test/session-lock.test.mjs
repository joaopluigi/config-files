import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, stat, utimes, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = await mkdtemp(join(tmpdir(), 'worklog-session-lock-'));
const sessionPath = join(root, 'deadbeef');
const modulePath = new URL('../src/storage/locks.mjs', import.meta.url).pathname;
const { withSessionLock, sessionLockPath } = await import('../src/storage/locks.mjs');

function runChild(script, args = []) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, ...args], {
    env: { ...process.env, WORKLOG_SESSION_LOCK_WAIT_MS: '300' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => (code ? reject(new Error(`child exited ${code}`)) : resolve()));
  });
  return { child, output: () => output, done };
}

const childScript = `
  import { withSessionLock } from ${JSON.stringify(modulePath)};
  const path = process.argv[1];
  await withSessionLock(path, async () => {
    console.log('acquired');
    await new Promise((resolve) => setTimeout(resolve, Number(process.argv[2])));
  });
`;

async function waitForOutput(processHandle, marker) {
  if (processHandle.output().includes(marker)) return;
  await new Promise((resolve, reject) => {
    const onData = () => {
      if (processHandle.output().includes(marker)) {
        processHandle.child.stdout.off('data', onData);
        resolve();
      }
    };
    processHandle.child.stdout.on('data', onData);
    processHandle.child.once('error', reject);
    processHandle.child.once('exit', (code) => {
      if (!processHandle.output().includes(marker))
        reject(new Error(`child exited before ${marker}: ${code}`));
    });
  });
}

test.after(async () => {
  await rm(root, { recursive: true, force: true });
});

test('serializes session operations across processes using a lock outside the session directory', async () => {
  const first = runChild(childScript, [sessionPath, '140']);
  await waitForOutput(first, 'acquired');
  const started = Date.now();
  const second = runChild(childScript, [sessionPath, '0']);
  await waitForOutput(second, 'acquired');
  const elapsed = Date.now() - started;
  await Promise.all([first.done, second.done]);
  assert.ok(elapsed >= 100, `second owner acquired too early after ${elapsed}ms`);
  assert.equal((await stat(join(root, '.session-locks'))).isDirectory(), true);
});

test('does not steal an old-looking lock from a live owner', async () => {
  const first = runChild(childScript, [sessionPath, '1000']);
  await waitForOutput(first, 'acquired');
  const lock = join(root, '.session-locks', 'deadbeef.lock');
  const old = new Date(Date.now() - 60_000);
  await utimes(lock, old, old);
  const contender = runChild(
    `
    import { withSessionLock } from ${JSON.stringify(modulePath)};
    try {
      await withSessionLock(process.argv[1], async () => {});
      console.log('unexpected-acquire');
    } catch (error) {
      console.log(error.message);
      process.exitCode = 0;
    }
  `,
    [sessionPath],
  );
  await waitForOutput(contender, 'timed out waiting for session lock');
  assert.doesNotMatch(contender.output(), /unexpected-acquire/);
  await Promise.all([first.done, contender.done]);
});

test('fails conservatively for dead or ambiguous owners', async () => {
  const lock = sessionLockPath(sessionPath);
  await mkdir(lock, { recursive: true });
  await writeFile(join(lock, 'owner'), JSON.stringify({ pid: 2147483647, token: 'dead' }));
  await assert.rejects(() => withSessionLock(sessionPath, async () => {}), /owner is not running/);
  await writeFile(join(lock, 'owner'), 'not-json');
  await assert.rejects(
    () => withSessionLock(sessionPath, async () => {}),
    /ambiguous session lock owner/,
  );
});
