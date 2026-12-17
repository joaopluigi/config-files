import { randomBytes } from "node:crypto";
import { lstat, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

const exec = promisify(execFile);
const id = () => randomBytes(16).toString("hex");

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

  constructor({ git: gitCommand = git, remove: removeCommand = rm } = {}) {
    this.git = gitCommand;
    this.remove = removeCommand;
    this.workspaces = new Map();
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
    if (workingTree.output) {
      return { kind: "git", source: workingTree.output };
    }
    if (hasGitMarker) throw new WorktreeError();

    const bare = await probeGit(source, ["rev-parse", "--is-bare-repository"]);
    if (bare.output === "true") return { kind: "git", source };
    const notRepository = (result) =>
      result.code === 128 && /not a git repository/i.test(result.error);
    if (!notRepository(workingTree) || !notRepository(bare))
      throw new WorktreeError();
    return { kind: "directory", source };
  }

  async #temporaryDirectory() {
    try {
      return await mkdtemp(join(tmpdir(), "config-files-workspace-"));
    } catch {
      throw new WorktreeError();
    }
  }

  async create({ sourcePath }) {
    if (!sourcePath) throw new WorktreeError();
    const sourceInfo = await this.#sourceKind(sourcePath);
    const workspaceId = id();
    if (sourceInfo.kind === "directory") {
      const path = await this.#temporaryDirectory();
      this.workspaces.set(workspaceId, {
        kind: "directory",
        path,
        registered: false,
      });
      return { workspaceId, path };
    }

    const source = sourceInfo.source;
    const baseline = await this.git(source, ["rev-parse", "HEAD"]);
    const path = await this.#temporaryDirectory();
    try {
      await this.git(source, ["worktree", "add", "--detach", path, baseline]);
    } catch {
      const registered = await this.#isRegistered(source, path);
      if (registered === false) {
        try {
          await this.remove(path, { recursive: true, force: true });
          throw new WorktreeError();
        } catch (error) {
          if (error instanceof WorktreeError) throw error;
          this.workspaces.set(workspaceId, {
            kind: "git",
            source,
            path,
            registered: false,
          });
          throw new WorktreeError(undefined, workspaceId);
        }
      }

      this.workspaces.set(workspaceId, {
        kind: "git",
        source,
        path,
        registered: true,
      });
      try {
        await this.git(source, ["worktree", "remove", "--force", path]);
        await this.remove(path, { recursive: true, force: true });
        this.workspaces.delete(workspaceId);
        throw new WorktreeError();
      } catch (error) {
        if (
          error instanceof WorktreeError &&
          !this.workspaces.has(workspaceId)
        ) {
          throw error;
        }
        throw new WorktreeError(undefined, workspaceId);
      }
    }
    this.workspaces.set(workspaceId, {
      kind: "git",
      source,
      path,
      registered: true,
    });
    return { workspaceId, path };
  }

  async delete(workspaceId) {
    const workspace = this.workspaces.get(workspaceId);
    if (!workspace) throw new WorktreeError();
    if (workspace.kind === "directory") {
      try {
        await this.remove(workspace.path, { recursive: true, force: true });
      } catch {
        throw new WorktreeError(undefined, workspaceId);
      }
      this.workspaces.delete(workspaceId);
      return { deleted: true };
    }

    const registered = await this.#isRegistered(
      workspace.source,
      workspace.path,
    );
    if (registered === null) throw new WorktreeError();
    if (registered) {
      await this.git(workspace.source, [
        "worktree",
        "remove",
        "--force",
        workspace.path,
      ]);
    }
    try {
      await this.remove(workspace.path, { recursive: true, force: true });
    } catch {
      throw new WorktreeError(undefined, workspaceId);
    }
    this.workspaces.delete(workspaceId);
    return { deleted: true };
  }
}
