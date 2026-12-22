---
name: workspaces-lifecycle
description: "Use whenever isolated task work is needed: create and use a managed workspace, keep project changes and artifacts there, and remove it explicitly when finished."
---

# Workspaces Lifecycle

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
5. Use only the returned workspace path for project-file changes and project
   artifacts. Keep session ownership intact, and use separate named workspaces
   when multiple isolated areas are needed.
6. Keep private credentials private. Record the workspace identity; it remains
   valid across service restarts until explicitly deleted or removed by the
   configured seven-day garbage collection.
7. Delete the workspace explicitly before the service session ends, after its
   contents are no longer needed; deletion permanently removes all workspace
   contents.

## Scope and safety

The managed workspace constrains project-file mutations and project artifacts;
it is not a general host-system sandbox. Agents may invoke host-installed
tools and services and use task-relevant external paths when the request calls
for them. Do not ask for authorization solely because a command uses a host
executable or service, or references an external path, when its target and
effects are clear and in scope. Keep project/source edits within the returned
workspace. Any write outside it, apply-back, or broad, destructive,
irreversible, or externally visible side effect must be clearly within
user-authorized scope; stop and ask when the target or material effects are
ambiguous or not authorized.

Do not share a writable workspace between concurrent workers. Do not switch to
another workspace, overwrite the source, or apply changes back without explicit
authorization. Preserve unrelated source content and stop when the workspace
cannot be created or removed safely.
