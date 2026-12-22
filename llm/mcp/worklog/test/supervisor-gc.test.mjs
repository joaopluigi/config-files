import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, rm, stat, utimes, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCollector } from '../supervisor.mjs';

test('collector scheduler immediately applies configured root and idle days', async () => {
  const root = await mkdtemp(join(tmpdir(), 'supervisor-gc-'));
  const session = join(root, 'deadbeef');
  try {
    await mkdir(session);
    const created = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    await writeFile(
      join(session, 'session.json'),
      JSON.stringify({ createdAt: created.toISOString(), peers: [] }),
    );
    await utimes(join(session, 'session.json'), created, created);
    const cancel = startCollector(root, 5, 60 * 60 * 1000);
    for (let attempt = 0; attempt < 50; attempt += 1) {
      try {
        await stat(session);
      } catch (error) {
        if (error.code === 'ENOENT') break;
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await assert.rejects(stat(session), { code: 'ENOENT' });
    cancel();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
