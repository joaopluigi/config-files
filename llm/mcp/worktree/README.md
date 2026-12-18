# Temporary workspace MCP server

The MCP server stores workspaces under the configured root (default:
`$HOME/.local/share/eca/workspaces`) and keeps restart-safe records in its
`registry` directory. New workspaces are direct children of the configured
root, with records at `root/registry/<id>.json`. The collector also accepts
legacy workspace paths under `root/workspaces/<id>-...`; `root/workspaces` is
not created for new workspaces.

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
