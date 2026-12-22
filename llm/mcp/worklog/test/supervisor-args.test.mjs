import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSupervisorArgs } from '../supervisor.mjs';

test('supervisor args use explicit root and idle days', () => {
  assert.deepEqual(
    parseSupervisorArgs(['--worklog-root', '/var/lib/worklogs', '--idle-days', '12.5'], {
      WORKLOG_DIR: '/ inherited',
    }),
    { worklogRoot: '/var/lib/worklogs', idleDays: 12.5 },
  );
});

test('supervisor args use inherited root then legacy fallback', () => {
  assert.equal(parseSupervisorArgs([], { WORKLOG_DIR: '/tmp/custom' }).worklogRoot, '/tmp/custom');
  assert.deepEqual(parseSupervisorArgs([], {}), { worklogRoot: '/tmp/worklogs', idleDays: 30 });
});

test('supervisor args reject relative, duplicate, unknown, and invalid values', () => {
  assert.throws(() => parseSupervisorArgs(['--worklog-root', 'relative']), /absolute path/);
  assert.throws(
    () => parseSupervisorArgs(['--worklog-root', '/a', '--worklog-root', '/b']),
    /absolute path/,
  );
  assert.throws(() => parseSupervisorArgs(['--idle-days', '-1']), /finite non-negative/);
  assert.throws(() => parseSupervisorArgs(['--idle-days', 'Infinity']), /finite non-negative/);
  assert.throws(() => parseSupervisorArgs(['--idle-days', 'nope']), /finite non-negative/);
  assert.throws(() => parseSupervisorArgs(['--unknown']), /unknown supervisor argument/);
});
