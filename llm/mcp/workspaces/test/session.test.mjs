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
