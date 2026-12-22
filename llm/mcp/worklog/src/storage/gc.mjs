import { lstat, readFile, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { withSessionLock } from './locks.mjs';

export const defaultRoot = process.env.WORKLOG_DIR || '/tmp/worklogs';
const sessionIdPattern = /^[a-f0-9]{8}$/;

export function validateIdleDays(value) {
  const days = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(days) || days < 0)
    throw new Error('idle days must be a finite non-negative number');
  return days;
}

function timestamp(value) {
  const result = Date.parse(value ?? '');
  return Number.isFinite(result) ? result : undefined;
}

function timestampsFor(registry) {
  const values = [
    registry.createdAt,
    registry.timing?.created_at,
    registry.timing?.last_activity_at,
    registry.timing?.closed_at,
    registry.completedAt,
    registry.forceClosed?.at,
  ];
  for (const peer of registry.peers ?? []) {
    values.push(
      peer.createdAt,
      peer.completedAt,
      peer.timing?.created_at,
      peer.timing?.last_activity_at,
      peer.timing?.closed_at,
    );
  }
  return values.map(timestamp).filter(Number.isFinite);
}

export function effectiveLastSeen(registry) {
  const timestamps = timestampsFor(registry);
  return timestamps.length ? Math.max(...timestamps) : undefined;
}

async function newestRegularFile(root) {
  let newest;
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      const nested = await newestRegularFile(path);
      if (nested !== undefined) newest = newest === undefined ? nested : Math.max(newest, nested);
    } else if (entry.isFile()) {
      try {
        const fileStat = await stat(path);
        newest = newest === undefined ? fileStat.mtimeMs : Math.max(newest, fileStat.mtimeMs);
      } catch {
        return undefined;
      }
    }
  }
  return newest;
}

async function readCandidate(sessionPath, now, idleDays) {
  try {
    const sessionStat = await lstat(sessionPath);
    if (!sessionStat.isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  let registry;
  try {
    registry = JSON.parse(await readFile(join(sessionPath, 'session.json'), 'utf8'));
  } catch {
    return undefined;
  }
  if (!registry || typeof registry !== 'object' || !Array.isArray(registry.peers)) return undefined;
  const lastSeen = effectiveLastSeen(registry);
  if (lastSeen === undefined) return undefined;
  const newestFile = await newestRegularFile(sessionPath);
  if (newestFile !== undefined && newestFile > lastSeen) return undefined;
  const cutoff = now - idleDays * 24 * 60 * 60 * 1000;
  if (lastSeen > cutoff) return undefined;
  return { lastSeen, newestFile, cutoff };
}

async function validSessionChildren(root) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && sessionIdPattern.test(entry.name))
    .map((entry) => join(root, entry.name));
}

export async function collectSessions({
  root = defaultRoot,
  idleDays = 30,
  now = Date.now(),
  apply = false,
} = {}) {
  const days = validateIdleDays(idleDays);
  if (!Number.isFinite(now)) throw new Error('now must be finite');
  const candidates = [];
  const skipped = [];
  for (const sessionPath of await validSessionChildren(root)) {
    const initial = await readCandidate(sessionPath, now, days);
    if (!initial) continue;
    const sessionId = sessionPath.split('/').at(-1);
    if (!apply) {
      candidates.push({ sessionId, path: sessionPath, ...initial });
      continue;
    }
    try {
      await withSessionLock(sessionPath, async () => {
        const current = await readCandidate(sessionPath, now, days);
        if (!current) return;
        await rm(sessionPath, { recursive: true, force: true });
        candidates.push({ sessionId, path: sessionPath, ...current, deleted: true });
      });
    } catch (error) {
      skipped.push({ sessionId, path: sessionPath, reason: error.message });
    }
  }
  return { root, idleDays: days, now, apply, candidates, skipped };
}
