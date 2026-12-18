import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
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
