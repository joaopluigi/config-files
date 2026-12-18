import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { defaultRoot } from "./worktree.mjs";

const validSessionId = /^[a-z][a-z0-9-]*$/;
const validTokenHash = /^[0-9a-f]{64}$/;
const validTimestamp = (value) =>
  typeof value === "string" && Number.isFinite(Date.parse(value));
const digest = (token) => createHash("sha256").update(token).digest();
const safeTokenEqual = (a, b) => a.length === b.length && timingSafeEqual(a, b);

export class SessionError extends Error {}

export class SessionStore {
  #root;
  constructor({ root = defaultRoot } = {}) {
    this.#root = resolve(root);
  }
  async #rootReady() {
    if (!this.#root.startsWith(sep) || this.#root === sep)
      throw new SessionError();
    try {
      const entry = await lstat(this.#root);
      if (!entry.isDirectory() || entry.isSymbolicLink())
        throw new SessionError();
    } catch (error) {
      if (error instanceof SessionError || error.code !== "ENOENT")
        throw new SessionError();
      await mkdir(this.#root, { recursive: true, mode: 0o700 });
    }
  }
  async create(sessionId = `s-${randomBytes(16).toString("hex")}`) {
    if (!validSessionId.test(sessionId)) throw new SessionError();
    await this.#rootReady();
    const token = randomBytes(32).toString("base64url");
    const createdAt = new Date().toISOString();
    const path = join(this.#root, sessionId);
    try {
      await mkdir(path, { mode: 0o700 });
      await writeFile(
        join(path, "session.json"),
        JSON.stringify({
          sessionId,
          createdAt,
          tokenHash: digest(token).toString("hex"),
        }) + "\n",
        { mode: 0o600, flag: "wx" },
      );
    } catch {
      throw new SessionError();
    }
    return { sessionId, sessionToken: token, createdAt };
  }
  async #load(sessionId) {
    if (!validSessionId.test(sessionId)) throw new SessionError();
    await this.#rootReady();
    const path = join(this.#root, sessionId);
    try {
      const dir = await lstat(path);
      if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error();
      const file = await lstat(join(path, "session.json"));
      if (!file.isFile() || file.isSymbolicLink()) throw new Error();
      return JSON.parse(await readFile(join(path, "session.json"), "utf8"));
    } catch {
      throw new SessionError();
    }
  }
  async verify(sessionId, sessionToken) {
    if (typeof sessionToken !== "string") return false;
    try {
      const record = await this.#load(sessionId);
      return safeTokenEqual(
        digest(sessionToken),
        Buffer.from(record.tokenHash, "hex"),
      );
    } catch {
      return false;
    }
  }
  async list() {
    await this.#rootReady();
    const entries = await readdir(this.#root, { withFileTypes: true });
    const result = [];
    for (const entry of entries) {
      if (
        !entry.isDirectory() ||
        entry.isSymbolicLink() ||
        !validSessionId.test(entry.name)
      )
        continue;
      try {
        const record = await this.#load(entry.name);
        if (
          !record ||
          record.sessionId !== entry.name ||
          !validTimestamp(record.createdAt) ||
          typeof record.tokenHash !== "string" ||
          !validTokenHash.test(record.tokenHash)
        )
          continue;
        const names = await readdir(join(this.#root, entry.name), {
          withFileTypes: true,
        });
        result.push({
          sessionId: entry.name,
          createdAt: record.createdAt,
          workspaceCount: names.filter(
            (x) => x.isDirectory() && x.name !== "registry",
          ).length,
        });
      } catch {
        // Ignore malformed session entries in sanitized listings.
      }
    }
    return result;
  }
}

export { validSessionId };
