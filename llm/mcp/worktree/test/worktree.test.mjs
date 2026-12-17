import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  realpath,
  readdir,
  readFile,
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
  const store = new WorktreeStore();
  const result = await store.create({ sourcePath });
  assert.deepEqual(Object.keys(result).sort(), ["path", "workspaceId"]);
  const workspacePath = await realpath(result.path);
  const temporaryRoot = await realpath(tmpdir());
  assert.equal(workspacePath.startsWith(`${temporaryRoot}${sep}`), true);
  assert.equal(await readFile(join(result.path, "README"), "utf8"), "one\n");
  assert.notEqual(result.workspaceId, sourcePath);
  await store.delete(result.workspaceId);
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

test("create preserves a partially registered workspace for delete retry", async () => {
  const sourcePath = await repo();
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
  const store = new WorktreeStore({ git: injectedGit });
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
  assert.deepEqual(await store.delete(failure.workspaceId), { deleted: true });
  assert.equal(removeAttempts, 2);
  await assert.rejects(() => realpath(workspace.path));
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

test("public MCP surface contains only workspace create and delete", () => {
  const server = createServer({ create: () => {}, delete: () => {} });
  const names = Object.keys(server._registeredTools || server._tools || {});
  assert.deepEqual(names.sort(), ["workspace_create", "workspace_delete"]);
});
