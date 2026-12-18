---
name: temporary-workspace
description: "Use whenever isolated task work is needed: create a temporary workspace, work only there, and remove it explicitly when finished."
---

# Temporary Workspace

Use this skill whenever a task needs an isolated working area.

## Procedure

1. Create one temporary workspace from the supplied source path.
2. Ordinary source contents are not copied into the workspace.
3. Use only the returned workspace path for task work.
4. Keep the source unchanged unless an explicitly authorized apply-back is part of the task.
5. Record the workspace ID; it remains valid across service restarts until explicitly deleted or removed by the configured seven-day garbage collection.
6. Delete the workspace explicitly before the service session ends, after its contents are no longer needed; deletion permanently removes all workspace contents.

## Safety

Do not share a writable workspace between concurrent workers. Do not switch to another workspace, overwrite the source, or apply changes back without explicit authorization. Preserve unrelated source content and stop when the workspace cannot be created or removed safely.
