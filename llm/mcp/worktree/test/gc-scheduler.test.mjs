import test from "node:test";
import assert from "node:assert/strict";
import { startGarbageCollection } from "../src/gc-scheduler.mjs";

test("GC starts immediately, runs hourly, and does not overlap", async () => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let calls = 0;
  let scheduled;
  let unrefCalls = 0;
  const timer = {
    unref() {
      unrefCalls += 1;
    },
  };
  startGarbageCollection({
    sweep: async () => {
      calls += 1;
      if (calls === 1) await pending;
    },
    setIntervalFn: (callback, intervalMs) => {
      scheduled = { callback, intervalMs };
      return timer;
    },
  });
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.equal(scheduled.intervalMs, 60 * 60 * 1000);
  assert.equal(unrefCalls, 1);

  scheduled.callback();
  await Promise.resolve();
  assert.equal(calls, 1);
  release();
  await pending;
  await Promise.resolve();
  scheduled.callback();
  await Promise.resolve();
  assert.equal(calls, 2);
});

test("GC isolates sweep errors", async () => {
  const messages = [];
  const timer = { unref() {} };
  startGarbageCollection({
    sweep: async () => {
      throw new Error("secret details");
    },
    setIntervalFn: () => timer,
    logger: (message) => messages.push(message),
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(messages, ["workspace garbage collection failed"]);
});
