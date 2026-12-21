import test from "node:test";
import assert from "node:assert/strict";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SessionStore } from "../src/session.mjs";
import { WorktreeStore } from "../src/worktree.mjs";

test("sessions generate private durable records and sanitized listings", async () => {
  const root = await mkdtemp(join(tmpdir(), "session-root-"));
  try {
    const store = new SessionStore({ root });
    const session = await store.create();
    assert.match(session.sessionId, /^[a-z][a-z0-9-]*$/);
    assert.equal(
      await store.verify(session.sessionId, session.sessionToken),
      true,
    );
    assert.equal(
      await store.verify(session.sessionId, `${session.sessionToken}x`),
      false,
    );
    assert.equal(
      (await lstat(join(root, session.sessionId))).mode & 0o777,
      0o700,
    );
    assert.equal(
      (await lstat(join(root, session.sessionId, "session.json"))).mode & 0o777,
      0o600,
    );
    const persisted = await readFile(
      join(root, session.sessionId, "session.json"),
      "utf8",
    );
    assert.equal(persisted.includes(session.sessionToken), false);
    assert.deepEqual(await store.list(), [
      {
        sessionId: session.sessionId,
        createdAt: session.createdAt,
        workspaceCount: 0,
      },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("session listings omit records with untrusted metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "session-root-"));
  try {
    const store = new SessionStore({ root });
    const valid = await store.create("valid-session");
    const malformed = [
      [
        "mismatched-id",
        { sessionId: "spoofed-id", createdAt: valid.createdAt },
      ],
      [
        "invalid-created-at",
        { sessionId: "invalid-created-at", createdAt: "not-a-date" },
      ],
      [
        "invalid-token-hash",
        {
          sessionId: "invalid-token-hash",
          createdAt: valid.createdAt,
          tokenHash: "bad",
        },
      ],
      [
        "Invalid-id",
        {
          sessionId: "Invalid-id",
          createdAt: valid.createdAt,
          tokenHash: "a".repeat(64),
        },
      ],
    ];
    for (const [sessionId, record] of malformed) {
      await mkdir(join(root, sessionId), { mode: 0o700 });
      await writeFile(
        join(root, sessionId, "session.json"),
        JSON.stringify(record),
        { mode: 0o600 },
      );
    }

    assert.deepEqual(await store.list(), [
      {
        sessionId: valid.sessionId,
        createdAt: valid.createdAt,
        workspaceCount: 0,
      },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("one session supports multiple named workspaces and rejects duplicate names safely", async () => {
  const root = await mkdtemp(join(tmpdir(), "session-root-"));
  const source = await mkdtemp(join(tmpdir(), "session-source-"));
  try {
    const sessions = new SessionStore({ root });
    const session = await sessions.create("many-workspaces");
    const store = new WorktreeStore({ root, sessionId: session.sessionId });
    const first = await store.create({ sourcePath: source, name: "first" });
    const second = await store.create({ sourcePath: source, name: "second" });
    assert.notEqual(first.workspaceId, second.workspaceId);
    assert.deepEqual(
      (await sessions.list()).find((x) => x.sessionId === session.sessionId),
      {
        sessionId: session.sessionId,
        createdAt: session.createdAt,
        workspaceCount: 2,
      },
    );

    const attempts = await Promise.allSettled([
      store.create({ sourcePath: source, name: "duplicate" }),
      store.create({ sourcePath: source, name: "duplicate" }),
    ]);
    assert.equal(attempts.filter((x) => x.status === "fulfilled").length, 1);
    assert.equal(attempts.filter((x) => x.status === "rejected").length, 1);
    assert.deepEqual(
      (await sessions.list()).find((x) => x.sessionId === session.sessionId)
        .workspaceCount,
      3,
    );
    await assert.rejects(
      () => store.create({ sourcePath: source, name: "duplicate" }),
      /workspace operation failed/,
    );
    await assert.doesNotReject(() =>
      lstat(join(root, session.sessionId, "duplicate")),
    );

    const other = await sessions.create("other-session");
    const otherStore = new WorktreeStore({ root, sessionId: other.sessionId });
    await otherStore.create({ sourcePath: source, name: "duplicate" });
    assert.equal(
      (await sessions.list()).find((x) => x.sessionId === other.sessionId)
        .workspaceCount,
      1,
    );
  } finally {
    await rm(source, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});
