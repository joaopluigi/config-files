import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { WorktreeStore, WorktreeError } from "./worktree.mjs";

const text = (value) => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
});
const fail = (error) => ({
  isError: true,
  ...text({
    error: error.message,
    ...(error.workspaceId ? { workspaceId: error.workspaceId } : {}),
  }),
});

export function createServer(store = new WorktreeStore()) {
  const server = new McpServer(
    { name: "temporary-workspace", version: "0.1.0" },
    {
      instructions:
        "Create a temporary workspace for isolated work, use only the returned path, and explicitly delete it when finished. Deletion permanently removes all workspace contents. Do not use another workspace or apply changes back without authorization.",
    },
  );
  const wrap = (handler) => async (args) => {
    try {
      return text(await handler(args));
    } catch (error) {
      return fail(error);
    }
  };
  server.registerTool(
    "workspace_create",
    {
      description:
        "Create a temporary workspace from the supplied source path without copying ordinary source contents, and return its opaque ID and path.",
      inputSchema: z.object({ sourcePath: z.string() }),
    },
    wrap((args) => store.create(args)),
  );
  server.registerTool(
    "workspace_delete",
    {
      description:
        "Explicitly delete a temporary workspace by opaque ID; this permanently removes all workspace contents.",
      inputSchema: z.object({ workspaceId: z.string() }),
    },
    wrap(({ workspaceId }) => store.delete(workspaceId)),
  );
  return server;
}

export { WorktreeError };
