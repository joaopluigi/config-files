import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "./src/tools.mjs";
import { SessionStore } from "./src/session.mjs";
import { WorktreeStore } from "./src/worktree.mjs";
import { startStdio } from "./src/stdio.mjs";

export function parseArgs(args) {
  let workspaceRoot;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== "--workspace-root")
      throw new Error(`unknown argument: ${args[index]}`);
    if (workspaceRoot || !args[index + 1] || !isAbsolute(args[index + 1]))
      throw new Error("--workspace-root must be followed by an absolute path");
    workspaceRoot = args[++index];
  }
  return workspaceRoot;
}

const workspaceRoot = parseArgs(process.argv.slice(2));
const server = createServer(new WorktreeStore({ root: workspaceRoot }), {
  sessionStore: new SessionStore({ root: workspaceRoot }),
  createSessionStore: (sessionId) =>
    new WorktreeStore({ root: workspaceRoot, sessionId }),
});
if (process.argv[1] === fileURLToPath(import.meta.url))
  startStdio(server, { workspaceRoot });
