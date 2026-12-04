import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendEntry, entriesFromContent } from '../src/storage/repository.mjs';
import { validateSources } from '../src/domain/worklog.mjs';

async function preparedLog() {
  const dir = await mkdtemp(join(tmpdir(), 'worklog-structured-sources-'));
  const path = join(dir, 'log.txt');
  await writeFile(path, 'plan\n  1. first\n  2. second\n\n');
  return path;
}

test('find requires sources while non-find entries default to an empty source array', async () => {
  const path = await preparedLog();

  await assert.rejects(
    appendEntry(path, 1, 'executor', 'find', 'locate evidence'),
    /find entries require at least one source/,
  );
  const entry = await appendEntry(path, 1, 'executor', 'progress', 'record progress');
  assert.deepEqual(entry.sources, []);
});

test('source shape, kind, value, URL scheme, and path traversal are rejected', () => {
  const invalidSources = [
    null,
    {},
    { kind: 'file', value: 'notes.md' },
    { kind: 'path', value: '' },
    { kind: 'path', value: 'notes\n.md' },
    { kind: 'url', value: 'javascript:alert(1)' },
    { kind: 'url', value: 'data:text/plain,unsafe' },
    { kind: 'url', value: 'file:///tmp/unsafe' },
    { kind: 'path', value: '../notes.md' },
    { kind: 'path', value: 'safe/../../notes.md' },
    { kind: 'path', value: 'safe\\..\\notes.md' },
    { kind: 'path', value: 'file:///tmp/%2e%2e/etc/passwd' },
    { kind: 'path', value: 'file:///tmp/%2E%2e/etc/passwd' },
  ];

  for (const source of invalidSources) {
    assert.throws(() => validateSources([source]), /source|unsafe/);
  }
});

test('safe URLs and local relative or absolute paths preserve their values', () => {
  const relativePath = 'evidence/notes.md';
  const absolutePath = join(process.cwd(), 'evidence', 'notes.md');
  const sources = [
    { kind: 'url', value: 'https://example.com/evidence', label: 'web evidence' },
    { kind: 'url', value: 'http://localhost:8080/health' },
    { kind: 'path', value: relativePath, label: 'relative evidence' },
    { kind: 'path', value: absolutePath },
    { kind: 'path', value: 'file:///tmp/space%20name/report.md' },
  ];

  assert.deepEqual(validateSources(sources), sources);
});

test('structured source trailer round-trips source order, values, and labels without changing prose', async () => {
  const path = await preparedLog();
  const sources = [
    { kind: 'url', value: 'https://example.com/rfc', label: 'RFC' },
    { kind: 'path', value: 'docs/decision.md', label: 'decision record' },
    { kind: 'url', value: 'http://localhost:8080/trace' },
  ];
  const message = 'evidence gathered from the review';

  const appended = await appendEntry(path, 1, 'executor', 'find', message, undefined, sources);
  const content = await readFile(path, 'utf8');
  const storedLine = content.trimEnd().split('\n').at(-1);
  const json = JSON.stringify(sources);

  assert.equal(appended.message, message);
  assert.deepEqual(appended.sources, sources);
  const trailer = storedLine.slice(storedLine.indexOf('\tSOURCES_JSON=') + 1);
  assert.equal(trailer, `SOURCES_JSON=${Buffer.byteLength(json)}:${json}`);
  assert.doesNotMatch(storedLine, /src:/);
  assert.equal(
    storedLine.slice(0, storedLine.indexOf('\tSOURCES_JSON=')),
    `${storedLine.match(/^\S+ #\d+ \S+ \S+ /)[0]}${message}`,
  );

  const [readEntry] = entriesFromContent(content);
  assert.equal(readEntry.message, message);
  assert.deepEqual(readEntry.sources, sources);
});

test('old flat entries without a structured source trailer are explicitly unsupported', () => {
  assert.throws(
    () =>
      entriesFromContent(
        'plan\n  1. first\n\n2026-12-03T00:00:00.000Z #1 executor find source src: https://example.com\n',
      ),
    /unsupported old flat log entry: missing structured sources/,
  );
});
