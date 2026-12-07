import test from 'node:test';
import assert from 'node:assert/strict';

const { WorklogService } = await import('../src/service/worklog.mjs');

for (const storage of [{}, { readWorklog: 'not a function' }]) {
  test(`storage without a readWorklog function throws TypeError (${JSON.stringify(storage)})`, async () => {
    const service = new WorklogService({ storage });

    await assert.rejects(
      service.readWorklog('abcdef12'),
      new TypeError('worklog storage must provide readWorklog'),
    );
  });
}
