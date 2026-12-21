import test from "node:test";
import assert from "node:assert/strict";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "../src/session.mjs";
import { WorktreeStore } from "../src/worktree.mjs";
import { createServer } from "../src/tools.mjs";

const result = async (tool, args) =>
  JSON.parse((await tool.handler(args)).content[0].text);

async function sourceDirectory() {
  const source = await mkdtemp(join(tmpdir(), "workspace-source-"));
  return source;
}

test("registers session tools with session-aware schemas and redacted listing", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-sessions-"));
  const sessions = new SessionStore({ root });
  const server = createServer(undefined, {
    sessionStore: sessions,
    createSessionStore: (sessionId) => new WorktreeStore({ root, sessionId }),
  });
  assert.deepEqual(Object.keys(server._registeredTools).sort(), [
    "workspace_create",
    "workspace_delete",
    "workspace_session_create",
    "workspace_sessions",
  ]);
  assert.deepEqual(
    Object.keys(
      server._registeredTools.workspace_create.inputSchema.def.shape,
    ).sort(),
    ["name", "session_id", "session_token", "sourcePath"],
  );
  assert.deepEqual(
    Object.keys(
      server._registeredTools.workspace_delete.inputSchema.def.shape,
    ).sort(),
    ["session_id", "session_token", "workspace_id"],
  );
  const created = await result(
    server._registeredTools.workspace_session_create,
    {},
  );
  assert.match(created.session_id, /^s-/);
  assert.equal(typeof created.session_token, "string");
  const listed = await result(server._registeredTools.workspace_sessions, {});
  assert.deepEqual(listed, [
    {
      session_id: created.session_id,
      created_at: listed[0].created_at,
      workspace_count: 0,
    },
  ]);
  assert.equal(JSON.stringify(listed).includes("session_token"), false);
  await rm(root, { recursive: true, force: true });
});

test("named creation omits source for an empty workspace and copies ordinary contents", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-named-root-"));
  const source = await sourceDirectory();
  await mkdir(join(source, "nested"), { recursive: true });
  await writeFile(join(source, "nested", ".hidden"), "hidden\n");
  await symlink("nested/.hidden", join(source, "link"));
  const sessions = new SessionStore({ root });
  const server = createServer(undefined, {
    sessionStore: sessions,
    createSessionStore: (sessionId) => new WorktreeStore({ root, sessionId }),
  });
  const session = await result(
    server._registeredTools.workspace_session_create,
    {},
  );
  const empty = await result(server._registeredTools.workspace_create, {
    session_id: session.session_id,
    session_token: session.session_token,
    name: "empty",
  });
  assert.deepEqual(await readdir(empty.path), []);
  const copied = await result(server._registeredTools.workspace_create, {
    session_id: session.session_id,
    session_token: session.session_token,
    name: "copied",
    sourcePath: source,
  });
  assert.equal(
    await readFile(join(copied.path, "nested", ".hidden"), "utf8"),
    "hidden\n",
  );
  assert.equal((await lstat(join(copied.path, "link"))).isSymbolicLink(), true);
  assert.equal(await readlink(join(copied.path, "link")), "nested/.hidden");
  assert.equal(
    await readFile(join(source, "nested", ".hidden"), "utf8"),
    "hidden\n",
  );
  await rm(root, { recursive: true, force: true });
  await rm(source, { recursive: true, force: true });
});

test("named creation rejects invalid sources without reserving a workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-invalid-root-"));
  const source = await sourceDirectory();
  const sessions = new SessionStore({ root });
  const server = createServer(undefined, {
    sessionStore: sessions,
    createSessionStore: (sessionId) => new WorktreeStore({ root, sessionId }),
  });
  const session = await result(
    server._registeredTools.workspace_session_create,
    {},
  );
  const args = {
    session_id: session.session_id,
    session_token: session.session_token,
    name: "bad",
  };
  for (const sourcePath of [
    "",
    join(source, "missing"),
    join(source, "file"),
  ]) {
    if (sourcePath.endsWith("file")) await writeFile(sourcePath, "file\n");
    const failed = await result(server._registeredTools.workspace_create, {
      ...args,
      sourcePath,
    });
    assert.equal(failed.error, "workspace operation failed");
  }
  const inside = join(root, session.session_id, "inside");
  await mkdir(inside, { recursive: true });
  const ancestor = join(root, session.session_id);
  for (const sourcePath of [inside, ancestor]) {
    const failed = await result(server._registeredTools.workspace_create, {
      ...args,
      sourcePath,
    });
    assert.equal(failed.error, "workspace operation failed");
  }
  assert.equal(
    await stat(join(root, session.session_id, "bad")).then(
      () => true,
      () => false,
    ),
    false,
  );
  const registryEntries = await readdir(join(root, "registry")).catch(
    (error) => {
      assert.equal(error.code, "ENOENT");
      return [];
    },
  );
  assert.deepEqual(registryEntries, []);
  await rm(root, { recursive: true, force: true });
  await rm(source, { recursive: true, force: true });
});

test("creates and deletes only with the matching session token", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-session-auth-"));
  const source = await sourceDirectory();
  const sessions = new SessionStore({ root });
  const server = createServer(undefined, {
    sessionStore: sessions,
    createSessionStore: (sessionId) => new WorktreeStore({ root, sessionId }),
  });
  const first = await result(
    server._registeredTools.workspace_session_create,
    {},
  );
  const second = await result(
    server._registeredTools.workspace_session_create,
    {},
  );
  const createArgs = {
    session_id: first.session_id,
    session_token: first.session_token,
    name: "safe-name",
    sourcePath: source,
  };
  const created = await result(
    server._registeredTools.workspace_create,
    createArgs,
  );
  assert.equal(created.name, "safe-name");
  assert.equal(
    await stat(join(root, first.session_id, "safe-name")).then(() => true),
    true,
  );
  const wrongToken = await result(server._registeredTools.workspace_delete, {
    ...createArgs,
    session_token: "wrong-token",
    workspace_id: created.workspaceId,
  });
  assert.equal(wrongToken.error, "session authentication failed");
  const crossSession = await result(server._registeredTools.workspace_delete, {
    session_id: second.session_id,
    session_token: second.session_token,
    workspace_id: created.workspaceId,
  });
  assert.equal(crossSession.error, "workspace operation failed");
  const deleted = await result(server._registeredTools.workspace_delete, {
    session_id: first.session_id,
    session_token: first.session_token,
    workspace_id: created.workspaceId,
  });
  assert.deepEqual(deleted, { deleted: true });
  await rm(source, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
});

test("keeps named workspaces isolated across names and sessions", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-named-boundary-"));
  const sessions = new SessionStore({ root });
  const server = createServer(undefined, {
    sessionStore: sessions,
    createSessionStore: (sessionId) => new WorktreeStore({ root, sessionId }),
  });
  const create = server._registeredTools.workspace_create;
  const createSession = server._registeredTools.workspace_session_create;
  const listSessions = server._registeredTools.workspace_sessions;

  try {
    const first = await result(createSession, {});
    const second = await result(createSession, {});
    const firstArgs = (name) => ({
      session_id: first.session_id,
      session_token: first.session_token,
      name,
    });

    const firstWorkspace = await result(create, firstArgs("first"));
    await result(create, firstArgs("second"));
    assert.equal(
      await stat(join(root, first.session_id, "first")).then(() => true),
      true,
    );
    assert.equal(
      await stat(join(root, first.session_id, "second")).then(() => true),
      true,
    );
    const listed = await result(listSessions, {});
    const firstListed = listed.find(
      ({ session_id }) => session_id === first.session_id,
    );
    assert.equal(firstListed.workspace_count, 2);

    const duplicate = await result(create, firstArgs("first"));
    assert.equal(duplicate.error, "workspace operation failed");
    assert.equal(await stat(firstWorkspace.path).then(() => true), true);

    const raceArgs = firstArgs("race");
    const raceResults = await Promise.all([
      result(create, raceArgs),
      result(create, raceArgs),
    ]);
    const winners = raceResults.filter(({ path }) => path);
    assert.equal(winners.length, 1);
    assert.equal(
      raceResults.filter(({ error }) => error === "workspace operation failed")
        .length,
      1,
    );
    assert.equal(await stat(winners[0].path).then(() => true), true);

    const otherSession = await result(create, {
      session_id: second.session_id,
      session_token: second.session_token,
      name: "first",
    });
    assert.equal(await stat(otherSession.path).then(() => true), true);
    assert.equal(
      await stat(join(root, second.session_id, "first")).then(() => true),
      true,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
