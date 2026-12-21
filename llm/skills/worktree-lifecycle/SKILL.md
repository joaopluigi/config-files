---
name: temporary-workspace
description: "Use whenever isolated task work is needed: create a temporary workspace, work only there, and remove it explicitly when finished."
---

# Temporary Workspace

Use this skill whenever a task needs an isolated working area.

## Sessions and workspaces

- One owned session can contain many named workspaces.
- Keep the session's private ownership credential secret, and use it only with that session.
- A listing is for discovery only; it does not establish ownership.
- Use only the returned path for the workspace you own.
- Clean up each workspace when it is no longer needed.

## Procedure

1. Choose an existing source directory outside the managed workspace area when
   you want to start from a copy. Ordinary directories are copied recursively,
   including dotfiles. Symlinks in those copies remain symlinks and are not
   followed.
2. For a Git project, open a separate Git-aware workspace with detached
   isolation from the current baseline.
3. Omit a source directory when starting with an empty workspace.
4. Keep the source directory and managed workspace boundaries separate. Never
   use a source inside the workspace area or an ancestor that would include the
   managed workspace root.
5. Use only the returned workspace path for task work. Keep session ownership
   intact, and use separate named workspaces when multiple isolated areas are
   needed.
6. Keep private credentials private. Record the workspace identity; it remains
   valid across service restarts until explicitly deleted or removed by the
   configured seven-day garbage collection.
7. Delete the workspace explicitly before the service session ends, after its
   contents are no longer needed; deletion permanently removes all workspace
   contents.

## Safety

Do not share a writable workspace between concurrent workers. Do not switch to
another workspace, overwrite the source, or apply changes back without explicit
authorization. Preserve unrelated source content and stop when the workspace
cannot be created or removed safely.
