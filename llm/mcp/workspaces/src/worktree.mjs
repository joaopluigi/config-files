import { randomBytes } from "node:crypto";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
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
const validWorkspaceName = /^[A-Za-z0-9._-]+$/;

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
  #sessionMode;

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
    sessionId,
    git: gitCommand = git,
    remove: removeCommand = rm,
  } = {}) {
    this.git = gitCommand;
    this.remove = removeCommand;
    this.workspaces = new Map();
    this.#sessionMode = Boolean(sessionId);
    this.#root = resolve(sessionId ? join(root, sessionId) : root);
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
    const validName = this.#sessionMode
      ? validWorkspaceName.test(name) && name !== "." && name !== ".."
      : name.startsWith(`${workspaceId}-`) &&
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
        if (parent !== root && (this.#sessionMode || parent !== managed))
          throw new WorktreeError(undefined, workspaceId);
        return {
          path: resolve(path),
          legacy: !this.#sessionMode && parent === managed,
        };
      }
      throw new WorktreeError(undefined, workspaceId);
    }
    const actualParent = actual.slice(0, actual.lastIndexOf(sep));
    const direct = actualParent === root;
    const legacy = !this.#sessionMode && actualParent === managed;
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

  async #validateNamedSource(source) {
    const root = await realpath(this.#root);
    const isWithin = (path, parent) =>
      path === parent || path.startsWith(`${parent}${sep}`);
    if (isWithin(source, root) || isWithin(root, source))
      throw new WorktreeError();
  }

  async #copyEntry(source, destination) {
    const entry = await lstat(source);
    if (entry.isSymbolicLink()) {
      await symlink(await readlink(source), destination);
    } else if (entry.isDirectory()) {
      await mkdir(destination, { mode: entry.mode & 0o777 });
      for (const child of await readdir(source))
        await this.#copyEntry(join(source, child), join(destination, child));
    } else {
      await cp(source, destination, { dereference: false });
    }
  }

  async #copyDirectoryContents(source, destination) {
    for (const entry of await readdir(source))
      await this.#copyEntry(join(source, entry), join(destination, entry));
  }

  async #createNamed({ sourcePath, name }) {
    if (
      typeof name !== "string" ||
      !validWorkspaceName.test(name) ||
      name === "." ||
      name === ".." ||
      name.includes(sep)
    )
      throw new WorktreeError();
    await this.#ensureRoot();
    const sourceInfo =
      sourcePath === undefined
        ? { kind: "directory" }
        : await this.#sourceKind(sourcePath);
    if (sourceInfo.source) await this.#validateNamedSource(sourceInfo.source);
    const path = join(this.#root, name);
    try {
      await lstat(path);
      throw new WorktreeError();
    } catch (error) {
      if (error instanceof WorktreeError) throw error;
      if (error.code !== "ENOENT") throw new WorktreeError();
    }
    const workspaceId = id();
    const createdAt = new Date().toISOString();
    const workspace = {
      kind: sourceInfo.kind,
      path,
      createdAt,
      ...(sourceInfo.kind === "git" ? { source: sourceInfo.source } : {}),
    };
    if (sourceInfo.kind === "directory") {
      let reserved = false;
      try {
        await mkdir(path, { mode: 0o700 });
        reserved = true;
        await this.#save(workspaceId, workspace);
      } catch (error) {
        if (reserved)
          await this.remove(path, { recursive: true, force: true }).catch(
            () => {},
          );
        throw error instanceof WorktreeError
          ? error
          : new WorktreeError(undefined, workspaceId);
      }
      this.workspaces.set(workspaceId, workspace);
      try {
        if (sourceInfo.source)
          await this.#copyDirectoryContents(sourceInfo.source, path);
      } catch {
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
      return { workspaceId, name, path };
    }

    const baseline = await this.git(sourceInfo.source, ["rev-parse", "HEAD"]);
    let reserved = false;
    try {
      await mkdir(path, { mode: 0o700 });
      reserved = true;
      await this.#save(workspaceId, workspace);
    } catch (error) {
      if (reserved)
        await this.remove(path, { recursive: true, force: true }).catch(
          () => {},
        );
      throw error instanceof WorktreeError
        ? error
        : new WorktreeError(undefined, workspaceId);
    }
    this.workspaces.set(workspaceId, workspace);
    try {
      await this.git(sourceInfo.source, [
        "worktree",
        "add",
        "--detach",
        path,
        baseline,
      ]);
    } catch {
      const registered = await this.#isRegistered(sourceInfo.source, path);
      if (registered === true || registered === null)
        throw new WorktreeError(undefined, workspaceId);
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
    return { workspaceId, name, path };
  }

  async list() {
    await this.#ensureRoot();
    const result = [];
    let entries;
    try {
      entries = await (
        await import("node:fs/promises")
      ).readdir(this.#registry, { withFileTypes: true });
    } catch {
      return result;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const workspaceId = entry.name.slice(0, -5);
      if (!validId.test(workspaceId)) continue;
      try {
        const workspace = await this.#load(workspaceId);
        const validated = await this.#validateWorkspacePath(
          workspaceId,
          workspace,
        );
        const name = validated.path.slice(validated.path.lastIndexOf(sep) + 1);
        if (!validated.legacy && validWorkspaceName.test(name))
          result.push({ workspaceId, name, createdAt: workspace.createdAt });
      } catch {
        // Ignore malformed records in list output.
      }
    }
    return result;
  }

  async create({ sourcePath, name }) {
    if (name !== undefined) return this.#createNamed({ sourcePath, name });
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
