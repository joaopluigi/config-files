import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  lstat,
  mkdir,
  opendir,
  readFile,
  readdir,
  realpath,
  rm,
} from "node:fs/promises";
import { promisify } from "node:util";
import { join, resolve, sep, isAbsolute } from "node:path";
import { defaultRoot } from "./src/worktree.mjs";

const exec = promisify(execFile);
const validId = /^[a-f0-9]{32}$/;
const validSessionId = /^[a-z][a-z0-9-]*$/;
const validWorkspaceName = /^[A-Za-z0-9._-]+$/;
const git = async (cwd, args) =>
  exec("git", args, { cwd, maxBuffer: 1024 * 1024 });

function parseArgs(args) {
  let root = defaultRoot;
  let idleDays = 7;
  let apply = false;
  let seenRoot = false;
  let seenIdleDays = false;
  let seenApply = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--apply") {
      if (seenApply) throw new Error("--apply may only be specified once");
      seenApply = true;
      apply = true;
    } else if (arg === "--workspace-root") {
      if (seenRoot)
        throw new Error("--workspace-root may only be specified once");
      seenRoot = true;
      const value = args[++index];
      if (!value || !isAbsolute(value))
        throw new Error(
          "--workspace-root must be followed by an absolute path",
        );
      root = value;
    } else if (arg === "--idle-days") {
      if (seenIdleDays)
        throw new Error("--idle-days may only be specified once");
      seenIdleDays = true;
      const value = Number(args[++index]);
      if (!Number.isFinite(value) || value < 0)
        throw new Error("--idle-days must be a non-negative number");
      idleDays = value;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { root: resolve(root), idleDays, apply };
}

async function safeRoot(root) {
  try {
    const existing = await lstat(root);
    if (!existing.isDirectory() || existing.isSymbolicLink())
      throw new Error("unsafe root");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    await mkdir(root, { recursive: true, mode: 0o700 });
    const created = await lstat(root);
    if (!created.isDirectory() || created.isSymbolicLink())
      throw new Error("unsafe root");
  }
  const rootReal = await realpath(root);
  const registry = join(rootReal, "registry");
  try {
    const entry = await lstat(registry);
    if (!entry.isDirectory() || entry.isSymbolicLink())
      throw new Error("unsafe root");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    await mkdir(registry, { mode: 0o700 });
  }
  const registryReal = await realpath(registry);
  if (registryReal !== registry) throw new Error("unsafe root");
  const managed = join(rootReal, "workspaces");
  try {
    const entry = await lstat(managed);
    if (!entry.isDirectory() || entry.isSymbolicLink())
      throw new Error("unsafe root");
    if ((await realpath(managed)) !== managed) throw new Error("unsafe root");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return { root: rootReal, managed, registry };
}

function workspaceName(workspaceId, path) {
  const name = path.slice(path.lastIndexOf(sep) + 1);
  return (
    name.startsWith(`${workspaceId}-`) && name.length > workspaceId.length + 1
  );
}

function validWorkspacePath(path, workspaceId, locations) {
  const parent = path.slice(0, path.lastIndexOf(sep));
  if (locations.sessionRoot) {
    const name = path.slice(path.lastIndexOf(sep) + 1);
    return (
      parent === locations.sessionRoot &&
      validWorkspaceName.test(name) &&
      name !== "." &&
      name !== ".."
    );
  }
  if (!workspaceName(workspaceId, path)) return false;
  return parent === locations.root || parent === locations.managed;
}

async function contentMtime(path) {
  const entry = await lstat(path);
  if (entry.isSymbolicLink()) return { unsafe: true, mtimeMs: entry.mtimeMs };
  let latest = entry.mtimeMs;
  if (entry.isDirectory()) {
    const directory = await opendir(path);
    try {
      for await (const child of directory) {
        const childResult = await contentMtime(join(path, child.name));
        if (childResult.unsafe) return childResult;
        latest = Math.max(latest, childResult.mtimeMs);
      }
    } finally {
      await directory.close().catch(() => {});
    }
  }
  return { unsafe: false, mtimeMs: latest };
}

function validSource(record) {
  return (
    record.kind === "directory" ||
    (typeof record.source === "string" && isAbsolute(record.source))
  );
}

async function readRecords(registry, locations) {
  const records = [];
  let entries;
  try {
    entries = await readdir(registry);
  } catch {
    return records;
  }
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    const workspaceId = name.slice(0, -5);
    if (!validId.test(workspaceId)) continue;
    const metadataPath = join(registry, name);
    try {
      const metadata = await lstat(metadataPath);
      if (metadata.isSymbolicLink() || !metadata.isFile()) continue;
      const record = JSON.parse(await readFile(metadataPath, "utf8"));
      if (
        !record ||
        !["git", "directory"].includes(record.kind) ||
        typeof record.path !== "string" ||
        !isAbsolute(record.path) ||
        typeof record.createdAt !== "string" ||
        !validSource(record)
      )
        continue;
      records.push({ workspaceId, record, metadataPath, locations });
    } catch {
      // Ignore malformed or partially-written registry records.
    }
  }
  return records;
}

async function sessionRegistries(root) {
  const result = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (!validSessionId.test(entry.name)) continue;
    const sessionRoot = join(root, entry.name);
    try {
      const session = await lstat(sessionRoot);
      if (session.isSymbolicLink() || !session.isDirectory()) continue;
      if ((await realpath(sessionRoot)) !== sessionRoot) continue;
      const sessionPath = join(sessionRoot, "session.json");
      const metadata = await lstat(sessionPath);
      if (metadata.isSymbolicLink() || !metadata.isFile()) continue;
      const record = JSON.parse(await readFile(sessionPath, "utf8"));
      if (!record || record.sessionId !== entry.name) continue;
      const registry = join(sessionRoot, "registry");
      const registryEntry = await lstat(registry);
      if (registryEntry.isSymbolicLink() || !registryEntry.isDirectory())
        continue;
      if ((await realpath(registry)) !== registry) continue;
      result.push({ registry, sessionRoot });
    } catch {
      // Ignore malformed, unsafe, or incomplete session entries.
    }
  }
  return result;
}

export async function collect({
  root = defaultRoot,
  idleDays = 7,
  apply = false,
  now = Date.now(),
  remove = rm,
  gitCommand = git,
} = {}) {
  const locations = await safeRoot(resolve(root));
  const cutoff = now - idleDays * 24 * 60 * 60 * 1000;
  const summary = {
    scanned: 0,
    eligible: 0,
    deleted: 0,
    skipped: 0,
    failed: 0,
    dryRun: !apply,
  };
  const registries = [
    { registry: locations.registry, locations },
    ...(await sessionRegistries(locations.root)).map(
      ({ registry, sessionRoot }) => ({
        registry,
        locations: { sessionRoot },
      }),
    ),
  ];
  for (const { registry, locations: recordLocations } of registries) {
    for (const {
      workspaceId,
      record,
      metadataPath,
      locations: workspaceLocations,
    } of await readRecords(registry, recordLocations)) {
      summary.scanned += 1;
      const workspacePath = resolve(record.path);
      let workspaceReal;
      try {
        workspaceReal = await realpath(workspacePath);
      } catch {
        summary.skipped += 1;
        continue;
      }
      if (!validWorkspacePath(workspaceReal, workspaceId, workspaceLocations)) {
        summary.skipped += 1;
        continue;
      }
      let current;
      try {
        current = await contentMtime(workspacePath);
      } catch {
        summary.skipped += 1;
        continue;
      }
      const createdAt = Date.parse(record.createdAt);
      if (
        current.unsafe ||
        !Number.isFinite(createdAt) ||
        createdAt > cutoff ||
        current.mtimeMs > cutoff
      ) {
        summary.skipped += 1;
        continue;
      }
      summary.eligible += 1;
      if (!apply) continue;

      let recheck;
      try {
        recheck = await contentMtime(workspacePath);
      } catch {
        summary.failed += 1;
        continue;
      }
      if (recheck.unsafe || recheck.mtimeMs > cutoff) {
        summary.skipped += 1;
        continue;
      }
      try {
        if (record.kind === "git") {
          await gitCommand(record.source, [
            "worktree",
            "remove",
            "--force",
            workspaceReal,
          ]);
        }
        await remove(workspaceReal, { recursive: true, force: true });
        await remove(metadataPath, { force: true });
        summary.deleted += 1;
      } catch {
        summary.failed += 1;
      }
    }
  }
  return summary;
}

export { parseArgs };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const summary = await collect(options);
    process.stdout.write(`${JSON.stringify(summary)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
