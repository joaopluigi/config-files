import { serveStdio } from "@modelcontextprotocol/server/stdio";

export function startStdio(server) {
  console.error("temporary-workspace MCP server running on stdio");
  void serveStdio(() => server);
}
