# Workspaces MCP server

The public MCP server name is `workspaces` and the package name is
`config-files-workspaces-mcp`.

## Sessions and workspaces

Create a session with `workspace_session_create`. It returns a `session_id`
and a one-time `session_token`; keep the token private. Use
`workspace_sessions` to list sanitized session IDs, creation times, and
workspace counts. Listings never include paths or tokens.

`workspace_create` and `workspace_delete` require the matching
`session_id` and `session_token`. A named workspace uses a safe `name`
containing only letters, numbers, `.`, `_`, or `-` (not `.` or `..`, and no
path separators). It is created exactly at
`<workspace-root>/<session_id>/<name>`, preserving the session-root/named-
workspace layout. A named workspace may be created empty when no `sourcePath`
is supplied.

When `sourcePath` is supplied, it must resolve to an existing directory
outside the managed workspace root. The source is rejected both when it is
inside the managed root and when it is an ancestor of that root, so the source
and managed workspace boundaries cannot overlap. An ordinary directory is
recursively copied, including dotfiles; symlinks are preserved as symlinks and
are not followed. A Git repository keeps the existing Git-aware behavior: the
workspace is created as a detached Git worktree at the current baseline.

A session token cannot access a different session.

The MCP server stores workspaces under the configured root (default:
`$HOME/.local/share/eca/workspaces`) and keeps restart-safe records in its
`registry` directory. Legacy flat records remain available to safe garbage
collection but are not exposed through the session-aware create/delete tools.

## In-process cleanup

When the MCP server starts on stdio, it runs best-effort garbage collection
once and then hourly while the server is running. Sweeps do not overlap, and
the timer does not keep the process alive. Cleanup failures are isolated from
the MCP server.

A workspace is eligible only when its registry record is valid and contained
under the configured root, it contains no symlinks, its creation time is at
least seven days old, and its newest file modification is at least seven days
old. The collector rechecks modification times immediately before an applied
deletion. Git workspaces are removed with `git worktree remove --force`;
ordinary workspaces are removed with the filesystem.

`gc.mjs` remains available for manual collection. It is **dry-run by default**;
pass `--apply` to delete eligible workspaces. `--workspace-root` must be an
absolute path when supplied.
