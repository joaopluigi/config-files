import test from "node:test";
import assert from "node:assert/strict";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { WorktreeError, WorktreeStore } from "../src/worktree.mjs";
import { createServer } from "../src/tools.mjs";

const run = promisify(execFile);

async function repo() {
  const root = await mkdtemp(join(tmpdir(), "workspace-repo-"));
  await run("git", ["init", "-q", root]);
  await run("git", [
    "-C",
    root,
    "config",
    "user.email",
    "test@example.invalid",
  ]);
  await run("git", ["-C", root, "config", "user.name", "Test"]);
  await run("git", ["-C", root, "config", "commit.gpgSign", "false"]);
  await writeFile(join(root, "README"), "one\n");
  await run("git", ["-C", root, "add", "README"]);
  await run("git", ["-C", root, "commit", "-qm", "initial"]);
  return root;
}

test("create uses the source baseline and returns only generic workspace fields", async () => {
  const sourcePath = await repo();
  const root = await mkdtemp(join(tmpdir(), "workspace-root-"));
  const store = new WorktreeStore({ root });
  const result = await store.create({ sourcePath });
  assert.deepEqual(Object.keys(result).sort(), ["path", "workspaceId"]);
  const workspacePath = await realpath(result.path);
  const configuredRoot = await realpath(root);
  assert.equal(workspacePath.startsWith(`${configuredRoot}${sep}`), true);
  assert.equal(workspacePath.slice(configuredRoot.length).split(sep).length, 2);
  await assert.rejects(() => lstat(join(configuredRoot, "workspaces")));
  assert.equal(
    (await lstat(join(configuredRoot, "registry"))).mode & 0o777,
    0o700,
  );
  assert.equal(await readFile(join(result.path, "README"), "utf8"), "one\n");
  assert.notEqual(result.workspaceId, sourcePath);
  await store.delete(result.workspaceId);
});

test("create rolls back a Git workspace when registry persistence fails", async () => {
  const sourcePath = await repo();
  const root = await mkdtemp(join(tmpdir(), "workspace-root-registry-"));
  const registry = join(root, "registry");
  await mkdir(registry, { mode: 0o700 });
  await chmod(registry, 0o500);
  try {
    let addCalls = 0;
    const store = new WorktreeStore({
      root,
      git: async (cwd, args) => {
        if (args[0] === "worktree" && args[1] === "add") addCalls += 1;
        return run("git", args, { cwd }).then(({ stdout }) => stdout.trim());
      },
    });
    await assert.rejects(
      () => store.create({ sourcePath }),
      /workspace operation failed/,
    );
    assert.equal(addCalls, 0);
    const worktrees = await run("git", [
      "-C",
      sourcePath,
      "worktree",
      "list",
      "--porcelain",
    ]);
    assert.doesNotMatch(worktrees.stdout, new RegExp(`${root}/[a-f0-9]{32}-`));
    assert.deepEqual(
      (await readdir(root)).filter((name) => name !== "registry"),
      [],
    );
    assert.equal(store.workspaces.size, 0);
  } finally {
    await chmod(registry, 0o700);
    await rm(root, { recursive: true, force: true });
    await rm(sourcePath, { recursive: true, force: true });
  }
});

test("named Git creation persists metadata before failed registration and cleans up", async () => {
  const sourcePath = await repo();
  const root = await mkdtemp(join(tmpdir(), "workspace-root-named-git-"));
  let addSawMetadata = false;
  const store = new WorktreeStore({
    root,
    git: async (cwd, args) => {
      if (args[0] === "worktree" && args[1] === "add") {
        const records = await readdir(join(root, "registry"));
        addSawMetadata = records.some((entry) => entry.endsWith(".json"));
        throw new WorktreeError();
      }
      return run("git", args, { cwd }).then(({ stdout }) => stdout.trim());
    },
  });
  try {
    await assert.rejects(
      () => store.create({ sourcePath, name: "named-git" }),
      /workspace operation failed/,
    );
    assert.equal(addSawMetadata, true);
    await assert.rejects(() => realpath(join(root, "named-git")));
    assert.deepEqual(
      (await readdir(join(root, "registry"))).filter((name) =>
        name.endsWith(".json"),
      ),
      [],
    );
    assert.equal(store.workspaces.size, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(sourcePath, { recursive: true, force: true });
  }
});

test("create makes an empty workspace for an ordinary directory", async () => {
  const sourcePath = await mkdtemp(join(tmpdir(), "workspace-directory-"));
  await writeFile(join(sourcePath, "source.txt"), "keep me\n");
  const store = new WorktreeStore();
  const result = await store.create({ sourcePath });
  assert.deepEqual(await readdir(result.path), []);
  assert.equal(
    await readFile(join(sourcePath, "source.txt"), "utf8"),
    "keep me\n",
  );
  assert.deepEqual(await store.delete(result.workspaceId), { deleted: true });
  await assert.rejects(() => realpath(result.path));
  assert.equal(
    await readFile(join(sourcePath, "source.txt"), "utf8"),
    "keep me\n",
  );
});

test("workspace deletion survives a store restart for both workspace kinds", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-root-restart-"));
  const sourceDirectory = await mkdtemp(join(tmpdir(), "workspace-directory-"));
  const sourceGit = await repo();
  const first = new WorktreeStore({ root });
  const directory = await first.create({ sourcePath: sourceDirectory });
  const git = await first.create({ sourcePath: sourceGit });
  const second = new WorktreeStore({ root });
  assert.deepEqual(await second.delete(directory.workspaceId), {
    deleted: true,
  });
  assert.deepEqual(await second.delete(git.workspaceId), { deleted: true });
  await assert.rejects(() => realpath(directory.path));
  await assert.rejects(() => realpath(git.path));
});

test("legacy nested workspace records remain deletable", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-root-legacy-"));
  const workspaceId = "a".repeat(32);
  const legacyRoot = join(root, "workspaces");
  const workspacePath = join(legacyRoot, `${workspaceId}-legacy`);
  await mkdir(legacyRoot, { mode: 0o700 });
  await mkdir(workspacePath, { mode: 0o700 });
  await mkdir(join(root, "registry"), { mode: 0o700 });
  await writeFile(
    join(root, "registry", `${workspaceId}.json`),
    `${JSON.stringify({
      kind: "directory",
      path: workspacePath,
      createdAt: new Date().toISOString(),
    })}\n`,
  );
  const store = new WorktreeStore({ root });
  assert.deepEqual(await store.delete(workspaceId), { deleted: true });
  await assert.rejects(() => realpath(workspacePath));
});

test("session delete rejects a nested legacy workspace path", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-root-session-nested-"));
  const sessionId = "session-one";
  const workspaceId = "b".repeat(32);
  const workspacePath = join(root, sessionId, "workspaces", "nested");
  await mkdir(workspacePath, { recursive: true, mode: 0o700 });
  const store = new WorktreeStore({ root, sessionId });
  store.workspaces.set(workspaceId, {
    kind: "directory",
    path: workspacePath,
    createdAt: new Date().toISOString(),
  });

  await assert.rejects(
    () => store.delete(workspaceId),
    /workspace operation failed/,
  );
  await assert.doesNotReject(() => lstat(workspacePath));
});

test("restart delete rejects symlinked registry metadata before removal", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-root-metadata-link-"));
  const outside = await mkdtemp(join(tmpdir(), "workspace-metadata-outside-"));
  const workspaceId = "d".repeat(32);
  const workspacePath = join(root, `${workspaceId}-workspace`);
  const registry = join(root, "registry");
  const metadataPath = join(registry, `${workspaceId}.json`);
  const outsideMetadata = join(outside, "record.json");
  await mkdir(workspacePath, { mode: 0o700 });
  await mkdir(registry, { mode: 0o700 });
  await writeFile(
    outsideMetadata,
    `${JSON.stringify({
      kind: "directory",
      path: workspacePath,
      createdAt: new Date().toISOString(),
    })}\n`,
  );
  await symlink(outsideMetadata, metadataPath);
  let removeCalls = 0;
  const store = new WorktreeStore({
    root,
    remove: async () => {
      removeCalls += 1;
    },
  });
  await assert.rejects(
    () => store.delete(workspaceId),
    /workspace operation failed/,
  );
  assert.equal(removeCalls, 0);
  await assert.doesNotReject(() => realpath(workspacePath));
  assert.equal(await readFile(outsideMetadata, "utf8").then(Boolean), true);
  assert.equal((await lstat(metadataPath)).isSymbolicLink(), true);
});

test("restart delete rejects relative Git sources before backend or filesystem removal", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-root-relative-source-"));
  const outside = await mkdtemp(
    join(tmpdir(), "workspace-relative-source-outside-"),
  );
  const workspaceId = "e".repeat(32);
  const workspacePath = join(root, `${workspaceId}-workspace`);
  const registry = join(root, "registry");
  await mkdir(workspacePath, { mode: 0o700 });
  await mkdir(registry, { mode: 0o700 });
  await writeFile(
    join(registry, `${workspaceId}.json`),
    `${JSON.stringify({
      kind: "git",
      path: workspacePath,
      source: "../relative-source",
      createdAt: new Date().toISOString(),
    })}\n`,
  );
  let gitCalls = 0;
  let removeCalls = 0;
  const store = new WorktreeStore({
    root,
    git: async () => {
      gitCalls += 1;
      throw new Error("unexpected git call");
    },
    remove: async () => {
      removeCalls += 1;
    },
  });
  await assert.rejects(
    () => store.delete(workspaceId),
    /workspace operation failed/,
  );
  assert.equal(gitCalls, 0);
  assert.equal(removeCalls, 0);
  await assert.doesNotReject(() => realpath(outside));
});

test("delete rejects symlink workspace paths before removal", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-root-escape-"));
  const outside = await mkdtemp(join(tmpdir(), "workspace-outside-"));
  const workspaceId = "b".repeat(32);
  const workspacePath = join(root, `${workspaceId}-escape`);
  await mkdir(join(root, "registry"), { mode: 0o700 });
  await symlink(outside, workspacePath);
  await writeFile(
    join(root, "registry", `${workspaceId}.json`),
    `${JSON.stringify({
      kind: "directory",
      path: workspacePath,
      createdAt: new Date().toISOString(),
    })}\n`,
  );
  let removeCalls = 0;
  const store = new WorktreeStore({
    root,
    remove: async () => {
      removeCalls += 1;
    },
  });
  await assert.rejects(
    () => store.delete(workspaceId),
    /workspace operation failed/,
  );
  assert.equal(removeCalls, 0);
  assert.equal(await realpath(workspacePath), await realpath(outside));
  await assert.doesNotReject(() => realpath(outside));
});

test("delete uses the canonical path for a symlink alias to the managed root", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-root-alias-"));
  const managedRoot = join(root, "workspaces");
  const aliasRoot = join(
    tmpdir(),
    `workspace-managed-alias-${process.pid}-${Date.now()}`,
  );
  const workspaceId = "c".repeat(32);
  const canonicalPath = join(managedRoot, `${workspaceId}-alias`);
  const aliasedPath = join(aliasRoot, `${workspaceId}-alias`);
  await mkdir(managedRoot, { mode: 0o700 });
  await mkdir(canonicalPath, { mode: 0o700 });
  const canonicalRealPath = await realpath(canonicalPath);
  await mkdir(join(root, "registry"), { mode: 0o700 });
  await symlink(managedRoot, aliasRoot);
  await writeFile(
    join(root, "registry", `${workspaceId}.json`),
    `${JSON.stringify({
      kind: "directory",
      path: aliasedPath,
      createdAt: new Date().toISOString(),
    })}\n`,
  );
  const removeCalls = [];
  const store = new WorktreeStore({
    root,
    remove: async (...args) => {
      removeCalls.push(args);
    },
  });
  assert.deepEqual(await store.delete(workspaceId), { deleted: true });
  assert.deepEqual(removeCalls, [
    [canonicalRealPath, { recursive: true, force: true }],
  ]);
});

test("unsafe symlink roots are rejected without creating outside the root", async () => {
  const target = await mkdtemp(join(tmpdir(), "workspace-root-target-"));
  const link = join(
    tmpdir(),
    `workspace-root-link-${process.pid}-${Date.now()}-${Math.random()}`,
  );
  await symlink(target, link);
  await assert.rejects(
    () => new WorktreeStore({ root: link }).create({ sourcePath: target }),
    /workspace operation failed/,
  );
});

test("create failures return a generic error for missing and file paths", async () => {
  const store = new WorktreeStore();
  const filePath = join(tmpdir(), "workspace-source-file");
  await writeFile(filePath, "not a directory\n");
  for (const sourcePath of [
    join(tmpdir(), "missing-workspace-source"),
    filePath,
  ]) {
    await assert.rejects(
      () => store.create({ sourcePath }),
      /workspace operation failed/,
    );
  }
  assert.equal(store.workspaces.size, 0);
});

test("empty Git repositories fail before allocating a workspace", async () => {
  const sourcePath = await mkdtemp(join(tmpdir(), "workspace-empty-repo-"));
  await run("git", ["init", "-q", sourcePath]);
  const before = new Set(
    (await readdir(tmpdir())).filter((name) =>
      name.startsWith("config-files-workspace-"),
    ),
  );
  await assert.rejects(
    () => new WorktreeStore().create({ sourcePath }),
    /workspace operation failed/,
  );
  const after = new Set(
    (await readdir(tmpdir())).filter((name) =>
      name.startsWith("config-files-workspace-"),
    ),
  );
  assert.deepEqual(after, before);
});

test("a broken Git marker is not treated as an ordinary directory", async () => {
  const sourcePath = await mkdtemp(join(tmpdir(), "workspace-broken-git-"));
  await writeFile(join(sourcePath, ".git"), "broken\n");
  await assert.rejects(
    () => new WorktreeStore().create({ sourcePath }),
    /workspace operation failed/,
  );
});

test("a dangling Git marker is not treated as an ordinary directory", async () => {
  const sourcePath = await mkdtemp(join(tmpdir(), "workspace-dangling-git-"));
  await symlink(join(sourcePath, "missing-git-dir"), join(sourcePath, ".git"));
  await assert.rejects(
    () => new WorktreeStore().create({ sourcePath }),
    /workspace operation failed/,
  );
});

test("create preserves a partially registered workspace for restarted delete retry", async () => {
  const sourcePath = await repo();
  const root = await mkdtemp(join(tmpdir(), "workspace-root-partial-git-"));
  let removeAttempts = 0;
  const injectedGit = async (cwd, args) => {
    if (args[0] === "worktree" && args[1] === "remove") {
      removeAttempts += 1;
      if (removeAttempts === 1) throw new WorktreeError();
    }
    const { stdout } = await run("git", args, { cwd });
    if (args[0] === "worktree" && args[1] === "add") {
      throw new WorktreeError();
    }
    return stdout.trim();
  };
  const store = new WorktreeStore({ root, git: injectedGit });
  let failure;
  await assert.rejects(
    () => store.create({ sourcePath }),
    (error) => {
      failure = error;
      return error.message === "workspace operation failed";
    },
  );
  assert.match(failure.workspaceId, /^[a-f0-9]{32}$/);
  const workspace = store.workspaces.get(failure.workspaceId);
  assert.ok(workspace);
  await assert.doesNotReject(() => realpath(workspace.path));
  const metadataPath = join(root, "registry", `${failure.workspaceId}.json`);
  assert.equal(await readFile(metadataPath, "utf8").then(Boolean), true);

  const restarted = new WorktreeStore({ root, git: injectedGit });
  await assert.rejects(
    () => restarted.delete(failure.workspaceId),
    /workspace operation failed/,
  );
  assert.equal(await readFile(metadataPath, "utf8").then(Boolean), true);
  assert.deepEqual(await restarted.delete(failure.workspaceId), {
    deleted: true,
  });
  assert.equal(removeAttempts, 2);
  await assert.rejects(() => realpath(workspace.path));
  await assert.rejects(() => readFile(metadataPath, "utf8"));
});

test("delete retries filesystem cleanup after backend removal succeeds", async () => {
  const sourcePath = await repo();
  const store = new WorktreeStore();
  const result = await store.create({ sourcePath });
  const remove = store.remove;
  let removeAttempts = 0;
  store.remove = async (...args) => {
    removeAttempts += 1;
    if (removeAttempts === 1) throw new Error("injected filesystem failure");
    return remove(...args);
  };
  await assert.rejects(
    () => store.delete(result.workspaceId),
    /workspace operation failed/,
  );
  assert.equal(store.workspaces.has(result.workspaceId), true);
  assert.deepEqual(await store.delete(result.workspaceId), { deleted: true });
  assert.equal(removeAttempts, 2);
  assert.equal(store.workspaces.has(result.workspaceId), false);
});

test("delete removes the temporary workspace by opaque id and is explicit", async () => {
  const sourcePath = await repo();
  const store = new WorktreeStore();
  const result = await store.create({ sourcePath });
  await writeFile(join(result.path, "temporary"), "content");
  const deleted = await store.delete(result.workspaceId);
  assert.deepEqual(deleted, { deleted: true });
  await assert.rejects(() => realpath(result.path));
  await assert.rejects(
    () => store.delete(result.workspaceId),
    /workspace operation failed/,
  );
});

test("delete keeps the workspace registered when backend removal fails", async () => {
  const sourcePath = await repo();
  const store = new WorktreeStore();
  const result = await store.create({ sourcePath });
  const original = store.workspaces.get(result.workspaceId);
  store.workspaces.set(result.workspaceId, {
    ...original,
    source: join(sourcePath, "missing"),
  });
  await assert.rejects(
    () => store.delete(result.workspaceId),
    /workspace operation failed/,
  );
  assert.equal(store.workspaces.has(result.workspaceId), true);
  await assert.doesNotReject(() => realpath(result.path));
  store.workspaces.set(result.workspaceId, original);
  await store.delete(result.workspaceId);
});

test("public MCP surface contains the session-aware workspace tools", () => {
  const server = createServer({ create: () => {}, delete: () => {} });
  const names = Object.keys(server._registeredTools || server._tools || {});
  assert.deepEqual(names.sort(), [
    "workspace_create",
    "workspace_delete",
    "workspace_session_create",
    "workspace_sessions",
  ]);
});
