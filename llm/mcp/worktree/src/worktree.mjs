import { randomBytes } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

const exec = promisify(execFile);
const id = () => randomBytes(16).toString("hex");
const defaultRoot = join(
  process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"),
  "eca",
  "workspaces",
);
const validId = /^[a-f0-9]{32}$/;

export class WorktreeError extends Error {
  constructor(message = "workspace operation failed", workspaceId) {
    super(message);
    this.workspaceId = workspaceId;
  }
}

async function git(cwd, args) {
  try {
    const { stdout } = await exec("git", args, {
      cwd,
      maxBuffer: 1024 * 1024,
    });
    return stdout.trim();
  } catch {
    throw new WorktreeError();
  }
}

async function probeGit(cwd, args) {
  try {
    const { stdout } = await exec("git", args, {
      cwd,
      maxBuffer: 1024 * 1024,
    });
    return { output: stdout.trim() };
  } catch (error) {
    if (typeof error.code === "number") {
      return { code: error.code, error: error.stderr?.trim() || "" };
    }
    throw new WorktreeError();
  }
}

export class WorktreeStore {
  #root;
  #registry;

  #isRegistered = async (source, path) => {
    try {
      const output = await this.git(source, [
        "worktree",
        "list",
        "--porcelain",
      ]);
      const candidates = output
        .split("\n")
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice("worktree ".length));
      let expected;
      try {
        expected = await realpath(path);
      } catch {
        expected = resolve(path);
      }
      for (const candidate of candidates) {
        try {
          if (
            (await realpath(candidate)) === expected ||
            resolve(candidate) === resolve(path)
          ) {
            return true;
          }
        } catch {
          if (resolve(candidate) === resolve(path)) return true;
        }
      }
      return false;
    } catch {
      return null;
    }
  };

  constructor({
    root = defaultRoot,
    git: gitCommand = git,
    remove: removeCommand = rm,
  } = {}) {
    this.git = gitCommand;
    this.remove = removeCommand;
    this.workspaces = new Map();
    this.#root = resolve(root);
    this.#registry = join(this.#root, "registry");
  }

  async #ensureRoot() {
    if (!this.#root.startsWith(sep) || this.#root === sep)
      throw new WorktreeError();
    try {
      const existing = await lstat(this.#root);
      if (!existing.isDirectory() || existing.isSymbolicLink())
        throw new WorktreeError();
    } catch (error) {
      if (error instanceof WorktreeError || error.code !== "ENOENT")
        throw new WorktreeError();
      await mkdir(this.#root, { recursive: true, mode: 0o700 });
    }
    const rootReal = await realpath(this.#root).catch(() => null);
    if (!rootReal) throw new WorktreeError();
    this.#root = rootReal;
    this.#registry = join(this.#root, "registry");
    try {
      const entry = await lstat(this.#registry);
      if (!entry.isDirectory() || entry.isSymbolicLink())
        throw new WorktreeError();
    } catch (error) {
      if (error instanceof WorktreeError || error.code !== "ENOENT")
        throw new WorktreeError();
      await mkdir(this.#registry, { mode: 0o700 });
    }
  }

  async #validateWorkspacePath(workspaceId, workspace) {
    const path = resolve(workspace.path);
    const name = path.slice(path.lastIndexOf(sep) + 1);
    const validName =
      name.startsWith(`${workspaceId}-`) &&
      name.length > workspaceId.length + 1;
    if (!validId.test(workspaceId) || !validName)
      throw new WorktreeError(undefined, workspaceId);
    const root = await realpath(this.#root);
    const managed = join(root, "workspaces");
    let actual;
    try {
      const entry = await lstat(path);
      if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error();
      actual = await realpath(path);
    } catch (error) {
      if (error.code === "ENOENT") {
        const parent = await realpath(
          path.slice(0, path.lastIndexOf(sep)),
        ).catch(() => null);
        if (parent !== root && parent !== managed)
          throw new WorktreeError(undefined, workspaceId);
        return { path: resolve(path), legacy: parent === managed };
      }
      throw new WorktreeError(undefined, workspaceId);
    }
    const actualParent = actual.slice(0, actual.lastIndexOf(sep));
    const direct = actualParent === root;
    const legacy = actualParent === managed;
    if (!direct && !legacy) throw new WorktreeError(undefined, workspaceId);
    return { path: actual, legacy };
  }

  #metadataPath(workspaceId) {
    if (!validId.test(workspaceId)) throw new WorktreeError();
    return join(this.#registry, `${workspaceId}.json`);
  }

  async #save(workspaceId, workspace) {
    const path = this.#metadataPath(workspaceId);
    const temporary = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    const metadata = {
      kind: workspace.kind,
      path: workspace.path,
      ...(workspace.kind === "git" ? { source: workspace.source } : {}),
      createdAt: workspace.createdAt,
    };
    try {
      await writeFile(temporary, `${JSON.stringify(metadata)}\n`, {
        mode: 0o600,
        flag: "wx",
      });
      await rename(temporary, path);
    } catch {
      await rm(temporary, { force: true }).catch(() => {});
      throw new WorktreeError(undefined, workspaceId);
    }
  }

  async #load(workspaceId) {
    const path = this.#metadataPath(workspaceId);
    try {
      const entry = await lstat(path);
      if (!entry.isFile() || entry.isSymbolicLink()) throw new Error();
      const workspace = JSON.parse(await readFile(path, "utf8"));
      if (
        !workspace ||
        !["git", "directory"].includes(workspace.kind) ||
        typeof workspace.path !== "string" ||
        typeof workspace.createdAt !== "string" ||
        (workspace.kind === "git" &&
          (typeof workspace.source !== "string" ||
            !isAbsolute(workspace.source)))
      )
        throw new Error();
      return workspace;
    } catch {
      throw new WorktreeError();
    }
  }

  async #workspace(workspaceId) {
    if (!this.workspaces.has(workspaceId)) {
      const workspace = await this.#load(workspaceId);
      await this.#validateWorkspacePath(workspaceId, workspace);
      this.workspaces.set(workspaceId, workspace);
    }
    return this.workspaces.get(workspaceId);
  }

  async #sourceKind(sourcePath) {
    let source;
    try {
      const sourceStats = await stat(sourcePath);
      if (!sourceStats.isDirectory()) throw new WorktreeError();
      source = await realpath(sourcePath);
    } catch (error) {
      if (error instanceof WorktreeError) throw error;
      throw new WorktreeError();
    }

    let hasGitMarker = false;
    try {
      await lstat(join(source, ".git"));
      hasGitMarker = true;
    } catch (error) {
      if (error.code !== "ENOENT") throw new WorktreeError();
    }

    const workingTree = await probeGit(source, [
      "rev-parse",
      "--show-toplevel",
    ]);
    if (workingTree.output) return { kind: "git", source: workingTree.output };
    if (hasGitMarker) throw new WorktreeError();

    const bare = await probeGit(source, ["rev-parse", "--is-bare-repository"]);
    if (bare.output === "true") return { kind: "git", source };
    const notRepository = (result) =>
      result.code === 128 && /not a git repository/i.test(result.error);
    if (!notRepository(workingTree) || !notRepository(bare))
      throw new WorktreeError();
    return { kind: "directory", source };
  }

  async #temporaryDirectory(workspaceId) {
    try {
      return await mkdtemp(join(this.#root, `${workspaceId}-`));
    } catch {
      throw new WorktreeError(undefined, workspaceId);
    }
  }

  async create({ sourcePath }) {
    if (!sourcePath) throw new WorktreeError();
    await this.#ensureRoot();
    const sourceInfo = await this.#sourceKind(sourcePath);
    const workspaceId = id();
    const createdAt = new Date().toISOString();
    if (sourceInfo.kind === "directory") {
      const path = await this.#temporaryDirectory(workspaceId);
      const workspace = { kind: "directory", path, createdAt };
      try {
        await this.#save(workspaceId, workspace);
      } catch (error) {
        await this.remove(path, { recursive: true, force: true }).catch(
          () => {},
        );
        throw error;
      }
      this.workspaces.set(workspaceId, workspace);
      return { workspaceId, path };
    }

    const source = sourceInfo.source;
    const baseline = await this.git(source, ["rev-parse", "HEAD"]);
    const path = await this.#temporaryDirectory(workspaceId);
    const workspace = { kind: "git", source, path, createdAt };
    try {
      await this.#save(workspaceId, workspace);
    } catch (error) {
      await this.remove(path, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    this.workspaces.set(workspaceId, workspace);
    try {
      await this.git(source, ["worktree", "add", "--detach", path, baseline]);
    } catch {
      const registered = await this.#isRegistered(source, path);
      if (registered === true || registered === null) {
        throw new WorktreeError(undefined, workspaceId);
      }
      let filesystemRemoved = false;
      try {
        await this.remove(path, { recursive: true, force: true });
        filesystemRemoved = true;
      } catch {
        // Retain the entry for an explicit retry when cleanup is uncertain.
      }
      if (filesystemRemoved) {
        try {
          await rm(this.#metadataPath(workspaceId), { force: true });
          this.workspaces.delete(workspaceId);
          throw new WorktreeError();
        } catch (error) {
          if (error instanceof WorktreeError) throw error;
          throw new WorktreeError(undefined, workspaceId);
        }
      }
      throw new WorktreeError(undefined, workspaceId);
    }
    return { workspaceId, path };
  }

  async delete(workspaceId) {
    await this.#ensureRoot();
    const workspace = await this.#workspace(workspaceId);
    const validated = await this.#validateWorkspacePath(workspaceId, workspace);
    if (workspace.kind === "directory") {
      try {
        await this.remove(validated.path, { recursive: true, force: true });
        await rm(this.#metadataPath(workspaceId), { force: true });
      } catch {
        throw new WorktreeError(undefined, workspaceId);
      }
      this.workspaces.delete(workspaceId);
      return { deleted: true };
    }

    const registered = await this.#isRegistered(
      workspace.source,
      validated.path,
    );
    if (registered === null) throw new WorktreeError(undefined, workspaceId);
    if (registered) {
      try {
        await this.git(workspace.source, [
          "worktree",
          "remove",
          "--force",
          validated.path,
        ]);
      } catch {
        throw new WorktreeError(undefined, workspaceId);
      }
    }
    try {
      await this.remove(validated.path, { recursive: true, force: true });
      await rm(this.#metadataPath(workspaceId), { force: true });
    } catch {
      throw new WorktreeError(undefined, workspaceId);
    }
    this.workspaces.delete(workspaceId);
    return { deleted: true };
  }
}

export { defaultRoot };
