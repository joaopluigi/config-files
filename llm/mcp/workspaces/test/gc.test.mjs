import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collect, parseArgs } from "../gc.mjs";

const oldTime = Date.now() - 8 * 24 * 60 * 60 * 1000;

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "workspace-gc-root-"));
  await mkdir(join(root, "workspaces"));
  await mkdir(join(root, "registry"));
  return root;
}

async function record(root, id, value) {
  await writeFile(
    join(root, "registry", `${id}.json`),
    `${JSON.stringify(value)}\n`,
  );
}

test("GC initializes a fresh absent root with private directories", async () => {
  const parent = await mkdtemp(join(tmpdir(), "workspace-gc-parent-"));
  const root = join(parent, "fresh-root");

  assert.deepEqual(await collect({ root }), {
    scanned: 0,
    eligible: 0,
    deleted: 0,
    skipped: 0,
    failed: 0,
    dryRun: true,
  });
  for (const directory of [root, join(root, "registry")]) {
    assert.equal((await stat(directory)).mode & 0o777, 0o700);
  }
  await assert.rejects(() => stat(join(root, "workspaces")), {
    code: "ENOENT",
  });
});

test("GC defaults to dry-run and deletes old ordinary workspaces only with apply", async () => {
  const root = await setup();
  const id = "a".repeat(32);
  const path = join(root, "workspaces", `${id}-workspace`);
  await mkdir(path);
  await writeFile(join(path, "old.txt"), "old\n");
  await utimes(join(path, "old.txt"), oldTime / 1000, oldTime / 1000);
  await utimes(path, oldTime / 1000, oldTime / 1000);
  await record(root, id, {
    kind: "directory",
    path,
    createdAt: new Date(oldTime).toISOString(),
  });

  assert.deepEqual(await collect({ root }), {
    scanned: 1,
    eligible: 1,
    deleted: 0,
    skipped: 0,
    failed: 0,
    dryRun: true,
  });
  await assert.doesNotReject(() => stat(path));
  assert.deepEqual(await collect({ root, apply: true }), {
    scanned: 1,
    eligible: 1,
    deleted: 1,
    skipped: 0,
    failed: 0,
    dryRun: false,
  });
  await assert.rejects(() => stat(path));
});

test("GC removes old ordinary workspaces directly under the root", async () => {
  const root = await setup();
  const id = "1".repeat(32);
  const path = join(root, `${id}-workspace`);
  await mkdir(path);
  await writeFile(join(path, "old.txt"), "old\n");
  await utimes(join(path, "old.txt"), oldTime / 1000, oldTime / 1000);
  await utimes(path, oldTime / 1000, oldTime / 1000);
  await record(root, id, {
    kind: "directory",
    path,
    createdAt: new Date(oldTime).toISOString(),
  });

  assert.deepEqual(await collect({ root, apply: true }), {
    scanned: 1,
    eligible: 1,
    deleted: 1,
    skipped: 0,
    failed: 0,
    dryRun: false,
  });
  await assert.rejects(() => stat(path));
});

test("creation time floors the idle cutoff", async () => {
  const root = await setup();
  const id = "b".repeat(32);
  const path = join(root, "workspaces", `${id}-workspace`);
  await mkdir(path);
  await utimes(path, oldTime / 1000, oldTime / 1000);
  await record(root, id, {
    kind: "directory",
    path,
    createdAt: new Date(Date.now() - 1000).toISOString(),
  });
  const result = await collect({ root, apply: true });
  assert.equal(result.eligible, 0);
  await assert.doesNotReject(() => stat(path));
});

test("GC uses Git-aware removal and skips malformed or unregistered records", async () => {
  const root = await setup();
  const id = "c".repeat(32);
  const path = join(root, "workspaces", `${id}-workspace`);
  await mkdir(path);
  const canonicalPath = await realpath(path);
  await utimes(path, oldTime / 1000, oldTime / 1000);
  await record(root, id, {
    kind: "git",
    source: "/source/repository",
    path,
    createdAt: new Date(oldTime).toISOString(),
  });
  await writeFile(
    join(root, "registry", `${"d".repeat(32)}.json`),
    "not json\n",
  );
  await record(root, "e".repeat(32), {
    kind: "directory",
    path: "/tmp/outside",
    createdAt: new Date(oldTime).toISOString(),
  });
  const gitCalls = [];
  const result = await collect({
    root,
    apply: true,
    gitCommand: async (source, args) => gitCalls.push({ source, args }),
  });
  assert.equal(result.deleted, 1);
  assert.deepEqual(gitCalls, [
    {
      source: "/source/repository",
      args: ["worktree", "remove", "--force", canonicalPath],
    },
  ]);
  assert.equal(result.skipped, 1);
  await assert.rejects(() => stat(path));
});

test("GC deletes through the canonical path for symlinked parent aliases", async () => {
  const root = await setup();
  const canonicalRoot = await realpath(root);
  const aliasParent = await mkdtemp(join(tmpdir(), "workspace-gc-alias-"));
  const alias = join(aliasParent, "root-link");
  await symlink(root, alias);

  const gitId = "7".repeat(32);
  const gitPath = join(alias, "workspaces", `${gitId}-git-workspace`);
  await mkdir(gitPath);
  await utimes(gitPath, oldTime / 1000, oldTime / 1000);
  await record(root, gitId, {
    kind: "git",
    source: "/source/repository",
    path: gitPath,
    createdAt: new Date(oldTime).toISOString(),
  });

  const directoryId = "8".repeat(32);
  const directoryPath = join(
    alias,
    "workspaces",
    `${directoryId}-directory-workspace`,
  );
  await mkdir(directoryPath);
  await utimes(directoryPath, oldTime / 1000, oldTime / 1000);
  await record(root, directoryId, {
    kind: "directory",
    path: directoryPath,
    createdAt: new Date(oldTime).toISOString(),
  });

  const gitCalls = [];
  const removeCalls = [];
  const result = await collect({
    root,
    apply: true,
    gitCommand: async (source, args) => gitCalls.push({ source, args }),
    remove: async (path, options) => {
      removeCalls.push(path);
      await rm(path, options);
    },
  });

  assert.equal(result.deleted, 2);
  assert.deepEqual(gitCalls, [
    {
      source: "/source/repository",
      args: [
        "worktree",
        "remove",
        "--force",
        join(canonicalRoot, "workspaces", `${gitId}-git-workspace`),
      ],
    },
  ]);
  assert.deepEqual(removeCalls.slice(0, 2), [
    join(canonicalRoot, "workspaces", `${gitId}-git-workspace`),
    join(canonicalRoot, "registry", `${gitId}.json`),
  ]);
  assert.deepEqual(removeCalls.slice(2, 4), [
    join(canonicalRoot, "workspaces", `${directoryId}-directory-workspace`),
    join(canonicalRoot, "registry", `${directoryId}.json`),
  ]);
  await assert.rejects(() =>
    stat(join(root, "workspaces", `${gitId}-git-workspace`)),
  );
  await assert.rejects(() =>
    stat(join(root, "workspaces", `${directoryId}-directory-workspace`)),
  );
});

test("GC rejects symlinked workspace contents and unsafe roots", async () => {
  const root = await setup();
  const id = "f".repeat(32);
  const path = join(root, "workspaces", `${id}-workspace`);
  await mkdir(path);
  await record(root, id, {
    kind: "directory",
    path,
    createdAt: new Date(oldTime).toISOString(),
  });
  const registryPath = join(root, "registry", `${id}-workspace`);
  await mkdir(registryPath);
  await record(root, "0".repeat(32), {
    kind: "directory",
    path: registryPath,
    createdAt: new Date(oldTime).toISOString(),
  });
  const arbitraryPath = join(root, "arbitrary");
  await mkdir(arbitraryPath);
  await record(root, "1".repeat(32), {
    kind: "directory",
    path: arbitraryPath,
    createdAt: new Date(oldTime).toISOString(),
  });
  const outside = await mkdtemp(join(tmpdir(), "workspace-gc-outside-"));
  await symlink(outside, join(path, "link"));
  const result = await collect({ root, apply: true });
  assert.equal(result.skipped, 3);
  await assert.doesNotReject(() => stat(registryPath));
  await assert.doesNotReject(() => stat(arbitraryPath));
  const rootParent = await mkdtemp(join(tmpdir(), "workspace-gc-link-parent-"));
  const symlinkRoot = join(rootParent, "root-link");
  await symlink(outside, symlinkRoot);
  await assert.rejects(() => collect({ root: symlinkRoot }));

  const danglingTarget = join(rootParent, "not-created");
  const danglingRoot = join(rootParent, "dangling-root");
  await symlink(danglingTarget, danglingRoot);
  await assert.rejects(() => collect({ root: danglingRoot }));
  await assert.rejects(() => stat(danglingTarget), { code: "ENOENT" });
});

test("GC skips symlinked registry records before reading them", async () => {
  const root = await setup();
  const id = "2".repeat(32);
  const path = join(root, "workspaces", `${id}-workspace`);
  await mkdir(path);
  const target = join(root, "registry", "record-target.json");
  await writeFile(
    target,
    `${JSON.stringify({
      kind: "directory",
      path,
      createdAt: new Date(oldTime).toISOString(),
    })}\n`,
  );
  await symlink(target, join(root, "registry", `${id}.json`));

  assert.deepEqual(await collect({ root, apply: true }), {
    scanned: 0,
    eligible: 0,
    deleted: 0,
    skipped: 0,
    failed: 0,
    dryRun: false,
  });
  await assert.doesNotReject(() => stat(path));
});

test("GC skips Git records with relative sources", async () => {
  const root = await setup();
  const id = "3".repeat(32);
  const path = join(root, "workspaces", `${id}-workspace`);
  await mkdir(path);
  await utimes(path, oldTime / 1000, oldTime / 1000);
  await record(root, id, {
    kind: "git",
    source: "relative/repository",
    path,
    createdAt: new Date(oldTime).toISOString(),
  });

  assert.deepEqual(await collect({ root, apply: true }), {
    scanned: 0,
    eligible: 0,
    deleted: 0,
    skipped: 0,
    failed: 0,
    dryRun: false,
  });
  await assert.doesNotReject(() => stat(path));
});

test("GC discovers and deletes old named workspaces inside valid sessions", async () => {
  const root = await setup();
  const sessionId = "session-one";
  const sessionRoot = join(root, sessionId);
  await mkdir(join(sessionRoot, "registry"), { recursive: true });
  await writeFile(
    join(sessionRoot, "session.json"),
    `${JSON.stringify({ sessionId, createdAt: new Date(oldTime).toISOString() })}\n`,
  );
  const id = "9".repeat(32);
  const path = join(sessionRoot, "named.workspace");
  await mkdir(path);
  await utimes(path, oldTime / 1000, oldTime / 1000);
  await writeFile(
    join(sessionRoot, "registry", `${id}.json`),
    `${JSON.stringify({
      kind: "directory",
      path,
      createdAt: new Date(oldTime).toISOString(),
    })}\n`,
  );

  assert.deepEqual(await collect({ root, apply: true }), {
    scanned: 1,
    eligible: 1,
    deleted: 1,
    skipped: 0,
    failed: 0,
    dryRun: false,
  });
  await assert.rejects(() => stat(path));
  await assert.doesNotReject(() => stat(sessionRoot));
  await assert.doesNotReject(() => stat(join(sessionRoot, "session.json")));
});

test("GC ignores unsafe session entries and out-of-session records", async () => {
  const root = await setup();
  const sessionId = "session-two";
  const sessionRoot = join(root, sessionId);
  await mkdir(join(sessionRoot, "registry"), { recursive: true });
  await writeFile(
    join(sessionRoot, "session.json"),
    `${JSON.stringify({ sessionId, createdAt: new Date(oldTime).toISOString() })}\n`,
  );
  const outside = await mkdtemp(
    join(tmpdir(), "workspace-gc-session-outside-"),
  );
  const validId = "a".repeat(32);
  const invalidNameId = "b".repeat(32);
  await record(root, validId, {
    kind: "directory",
    path: join(outside, "outside"),
    createdAt: new Date(oldTime).toISOString(),
  });
  const invalidName = join(sessionRoot, "bad/name");
  await mkdir(join(sessionRoot, "bad"));
  await mkdir(invalidName);
  await utimes(join(sessionRoot, "bad"), oldTime / 1000, oldTime / 1000);
  await writeFile(
    join(sessionRoot, "registry", `${invalidNameId}.json`),
    `${JSON.stringify({
      kind: "directory",
      path: invalidName,
      createdAt: new Date(oldTime).toISOString(),
    })}\n`,
  );
  const malformed = join(root, "Not-a-session");
  await mkdir(malformed);
  await writeFile(join(malformed, "session.json"), "not json\n");
  const symlinkTarget = await mkdtemp(
    join(tmpdir(), "workspace-gc-session-link-"),
  );
  await symlink(symlinkTarget, join(root, "linked-session"));

  const result = await collect({ root, apply: true });
  assert.equal(result.deleted, 0);
  assert.equal(result.skipped, 2);
  await assert.doesNotReject(() => stat(invalidName));
  await assert.doesNotReject(() => stat(symlinkTarget));
});

test("CLI parsing requires explicit apply only for mutation", () => {
  assert.deepEqual(
    parseArgs(["--workspace-root", "/tmp/root", "--idle-days", "7"]),
    { root: "/tmp/root", idleDays: 7, apply: false },
  );
  assert.equal(parseArgs(["--apply"]).apply, true);
});

test("CLI parsing rejects duplicate workspace roots", () => {
  assert.throws(
    () =>
      parseArgs([
        "--workspace-root",
        "/tmp/root",
        "--workspace-root",
        "/tmp/other",
      ]),
    /--workspace-root may only be specified once/,
  );
});

test("CLI parsing rejects duplicate idle-day options", () => {
  assert.throws(
    () => parseArgs(["--idle-days", "7", "--idle-days", "8"]),
    /--idle-days may only be specified once/,
  );
});

test("CLI parsing rejects duplicate apply options", () => {
  assert.throws(
    () => parseArgs(["--apply", "--apply"]),
    /--apply may only be specified once/,
  );
});
