import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { SessionStore } from "./session.mjs";
import { WorktreeStore, WorktreeError } from "./worktree.mjs";

const text = (value) => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
});
const fail = (error) => ({
  isError: true,
  ...text({
    error: error.message || "workspace operation failed",
    ...(error.workspaceId ? { workspaceId: error.workspaceId } : {}),
  }),
});
const authError = () => new WorktreeError("session authentication failed");

export function createServer(
  store = new WorktreeStore(),
  {
    sessionStore = new SessionStore(),
    createSessionStore = (sessionId) => new WorktreeStore({ sessionId }),
  } = {},
) {
  void store;
  const server = new McpServer(
    { name: "workspaces", version: "0.1.0" },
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
  const authenticatedStore = async (sessionId, sessionToken) => {
    if (!(await sessionStore.verify(sessionId, sessionToken)))
      throw authError();
    return createSessionStore(sessionId);
  };

  server.registerTool(
    "workspace_session_create",
    {
      description: "Create an authenticated workspace session.",
      inputSchema: z.object({}),
    },
    wrap(async () => {
      const result = await sessionStore.create();
      return {
        session_id: result.sessionId,
        session_token: result.sessionToken,
      };
    }),
  );
  server.registerTool(
    "workspace_sessions",
    {
      description:
        "List available workspace sessions without paths or credentials.",
      inputSchema: z.object({}),
    },
    wrap(async () =>
      (await sessionStore.list()).map((session) => ({
        session_id: session.sessionId,
        created_at: session.createdAt,
        workspace_count: session.workspaceCount,
      })),
    ),
  );
  server.registerTool(
    "workspace_create",
    {
      description:
        "Create a named temporary workspace inside an authenticated session. Names may contain only letters, numbers, dot, underscore, and hyphen.",
      inputSchema: z.object({
        session_id: z.string(),
        session_token: z.string(),
        name: z.string(),
        sourcePath: z.string().optional(),
      }),
    },
    wrap(async ({ session_id, session_token, name, sourcePath }) => {
      const sessionStoreForRequest = await authenticatedStore(
        session_id,
        session_token,
      );
      return sessionStoreForRequest.create({ sourcePath, name });
    }),
  );
  server.registerTool(
    "workspace_delete",
    {
      description:
        "Delete a named temporary workspace by opaque ID from an authenticated session; this permanently removes all workspace contents.",
      inputSchema: z.object({
        session_id: z.string(),
        session_token: z.string(),
        workspace_id: z.string(),
      }),
    },
    wrap(async ({ session_id, session_token, workspace_id }) => {
      const sessionStoreForRequest = await authenticatedStore(
        session_id,
        session_token,
      );
      return sessionStoreForRequest.delete(workspace_id);
    }),
  );
  return server;
}

export { WorktreeError };
