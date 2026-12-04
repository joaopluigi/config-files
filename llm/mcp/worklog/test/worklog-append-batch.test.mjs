import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendEntries } from '../src/storage/repository.mjs';
import { validateSources } from '../src/domain/worklog.mjs';

test('appendEntries preserves input order and validates against progressive content', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'worklog-batch-'));
  const path = join(dir, 'log.txt');
  await writeFile(path, 'plan\n  1. first\n  2. second\n\n');

  const result = await appendEntries(path, 'executor', [
    { item: 1, tag: 'progress', message: 'first' },
    { item: 2, tag: 'progress', message: 'second' },
  ]);

  assert.equal(result.length, 2);
  assert.equal(result[0].item, 1);
  assert.equal(result[0].actor, 'executor');
  assert.equal(result[0].tag, 'progress');
  assert.equal(result[0].message, 'first');
  assert.deepEqual(result[0].sources, []);
  assert.equal(result[1].item, 2);
  assert.equal(result[1].actor, 'executor');
  assert.equal(result[1].tag, 'progress');
  assert.equal(result[1].message, 'second');
  assert.deepEqual(result[1].sources, []);
  assert.match(
    await readFile(path, 'utf8'),
    /\n\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z #1 executor progress first\tSOURCES_JSON=2:\[\]\n\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z #2 executor progress second\tSOURCES_JSON=2:\[\]\n$/,
  );
});

test('appendEntries rejects a later invalid entry without changing the file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'worklog-batch-'));
  const path = join(dir, 'log.txt');
  const before = 'plan\n  1. first\n\n';
  await writeFile(path, before);

  await assert.rejects(
    appendEntries(path, 'executor', [
      { item: 1, tag: 'progress', message: 'valid first' },
      { item: 99, tag: 'progress', message: 'invalid second' },
    ]),
    /unknown plan item: 99/,
  );
  assert.equal(await readFile(path, 'utf8'), before);
});

test('appendEntries requires one shared actor and a non-empty batch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'worklog-batch-'));
  const path = join(dir, 'log.txt');
  await writeFile(path, 'plan\n  1. first\n\n');

  await assert.rejects(appendEntries(path, 'executor', []), /entries must not be empty/);
  await assert.rejects(
    appendEntries(path, 'not-an-actor', [{ item: 1, tag: 'progress', message: 'x' }]),
    /invalid actor/,
  );
});

test('source labels reject actual carriage returns and newlines', () => {
  assert.deepEqual(
    validateSources([{ kind: 'url', value: 'https://example.com', label: 'literal r and n' }]),
    [{ kind: 'url', value: 'https://example.com', label: 'literal r and n' }],
  );
  assert.throws(
    () => validateSources([{ kind: 'url', value: 'https://example.com', label: 'bad\rlabel' }]),
    /source label must be a safe string/,
  );
  assert.throws(
    () => validateSources([{ kind: 'url', value: 'https://example.com', label: 'bad\nlabel' }]),
    /source label must be a safe string/,
  );
});

test('appendEntries checks plan membership before requiring find sources', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'worklog-batch-'));
  const path = join(dir, 'log.txt');
  await writeFile(path, 'plan\n  1. first\n\n');

  await assert.rejects(
    appendEntries(path, 'executor', [{ item: 99, tag: 'find', message: 'missing source' }]),
    /unknown plan item: 99/,
  );
});
