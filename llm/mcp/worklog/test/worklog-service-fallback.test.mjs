import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = await mkdtemp(join(tmpdir(), 'worklog-service-fallback-'));
process.env.WORKLOG_DIR = root;
const { WorklogService } = await import('../src/service/worklog.mjs');

const orchestrationId = 'abcdef12';
const sessionDirectory = join(root, orchestrationId);
const mainFile = join(sessionDirectory, `${orchestrationId}-main.txt`);

try {
  await mkdir(sessionDirectory);
  await writeFile(
    join(sessionDirectory, 'session.json'),
    JSON.stringify({
      actor: 'orchestrator',
      goal: 'test fallback',
      done: 'fallback tested',
      steps: ['read fallback'],
    }),
  );
  const sourcesWithKindAndValue = [
    { kind: 'url', value: 'https://example.com/one' },
    { kind: 'path', value: 'docs/two.md' },
  ];
  const message = 'ordinary prose kept unchanged';
  const json = JSON.stringify(sourcesWithKindAndValue);
  await writeFile(
    mainFile,
    `working directory: ${root}\n\n2026-12-04T00:00:00.000Z #1 executor find ${message}\tSOURCES_JSON=${Buffer.byteLength(json)}:${json}\n`,
  );
} catch (error) {
  await rm(root, { recursive: true, force: true });
  throw error;
}

test('custom storage fallback parses structured sources as kind/value-only', async () => {
  const service = new WorklogService({ storage: {} });
  const result = await service.readWorklog(orchestrationId);

  assert.deepEqual(result.entries[0].sources, [
    { kind: 'url', value: 'https://example.com/one' },
    { kind: 'path', value: 'docs/two.md' },
  ]);
  assert.equal(result.entries[0].message, 'ordinary prose kept unchanged');
});

test.after(async () => {
  await rm(root, { recursive: true, force: true });
});
