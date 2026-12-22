import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectSessions, validateIdleDays } from '../src/storage/gc.mjs';
import { parseArgs } from '../gc.mjs';

const day = 24 * 60 * 60 * 1000;
const now = Date.parse('2026-12-22T00:00:00.000Z');

async function session(root, id, registry, mtime = now - 31 * day) {
  const path = join(root, id);
  await mkdir(path, { recursive: true });
  await writeFile(join(path, 'session.json'), JSON.stringify(registry));
  const date = new Date(mtime);
  await utimes(join(path, 'session.json'), date, date);
  return path;
}

test('validates finite non-negative idle days and CLI defaults to dry-run', () => {
  assert.deepEqual(parseArgs([]), { idleDays: 30, root: parseArgs([]).root, apply: false });
  assert.deepEqual(parseArgs(['--idle-days', '0', '--apply', '--root', '/tmp/x']), {
    idleDays: 0,
    root: '/tmp/x',
    apply: true,
  });
  assert.equal(validateIdleDays('0'), 0);
  assert.equal(validateIdleDays(30), 30);
  assert.throws(() => validateIdleDays(-1), /finite non-negative/);
  assert.throws(() => validateIdleDays('Infinity'), /finite non-negative/);
});

test('dry-run finds idle open, force-closed, and peer-active sessions without deleting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'worklog-gc-'));
  try {
    await session(
      root,
      'deadbeef',
      { createdAt: new Date(now - 40 * day).toISOString(), peers: [] },
      now - 40 * day,
    );
    await session(
      root,
      'cafebabe',
      {
        createdAt: new Date(now - 40 * day).toISOString(),
        forceClosed: { at: new Date(now - 35 * day).toISOString() },
        peers: [{ createdAt: new Date(now - 31 * day).toISOString(), timing: {} }],
      },
      now - 31 * day,
    );
    const result = await collectSessions({ root, now, idleDays: 30 });
    assert.equal(result.candidates.length, 2);
    assert.equal(result.apply, false);
    const applied = await collectSessions({ root, now, idleDays: 30, apply: true });
    assert.equal(applied.candidates.length, 2);
    assert.equal(
      applied.candidates.every((item) => item.deleted),
      true,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('newer regular files veto deletion and malformed or symlink children are skipped', async () => {
  const root = await mkdtemp(join(tmpdir(), 'worklog-gc-'));
  try {
    const path = await session(root, 'deadbeef', {
      createdAt: new Date(now - 40 * day).toISOString(),
      peers: [],
    });
    await writeFile(join(path, 'new-write.txt'), 'new');
    const malformed = join(root, 'cafebabe');
    await mkdir(malformed);
    await writeFile(join(malformed, 'session.json'), '{');
    await symlink(path, join(root, 'feedface'));
    const result = await collectSessions({ root, now, idleDays: 30, apply: true });
    assert.equal(result.candidates.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
