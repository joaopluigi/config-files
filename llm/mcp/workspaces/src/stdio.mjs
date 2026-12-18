import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { startGarbageCollection } from "./gc-scheduler.mjs";

export function startStdio(server, { workspaceRoot } = {}) {
  console.error("workspaces MCP server running on stdio");
  void serveStdio(() => server);
  startGarbageCollection({ root: workspaceRoot });
}
