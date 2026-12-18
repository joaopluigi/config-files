import { collect } from "../gc.mjs";

export const GC_INTERVAL_MS = 60 * 60 * 1000;

export function startGarbageCollection({
  root,
  sweep = () => collect({ root, apply: true }),
  intervalMs = GC_INTERVAL_MS,
  setIntervalFn = setInterval,
  logger = () => {},
} = {}) {
  let running = false;

  const run = async () => {
    if (running) return;
    running = true;
    try {
      await sweep();
    } catch {
      logger("workspace garbage collection failed");
    } finally {
      running = false;
    }
  };

  void run();
  const timer = setIntervalFn(() => void run(), intervalMs);
  timer.unref?.();
  return timer;
}
