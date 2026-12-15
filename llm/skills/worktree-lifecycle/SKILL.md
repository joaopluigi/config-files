---
name: worktree-lifecycle
description: "Use whenever a Git task involves modifying, building, testing, or reviewing: create or use a managed isolated worktree rather than the original checkout; also use it for concurrent writers and integration."
---

# Worktree Lifecycle

Use this skill **before making any changes in any Git repository directory**. This includes editing source files, running builds or repairs and preparing commits. The purpose is to keep the user's existing checkout separate from task work. Read-only inspection that does not operate on a local checkout, such as reading a pinned remote API response, may happen before a local worktree exists. Target resolution, an explicitly authorized fetch, and recording the original checkout state are also setup exceptions; they must not switch branches or modify checkout files. Once a local checkout is used for task work, follow this procedure.

This skill documents a procedure only. It does not provide scripts or worktree command specifics.

## Procedure

1. Resolve the existing checkout, target commit, status, HEAD, and worktree list.
2. Create a unique detached worktree outside the checkout at the exact target commit.
3. Register cleanup immediately. Run all task commands in that worktree.
4. If baseline comparison is needed, create a second detached worktree at the same commit and keep it unchanged.
5. Environments live under `/tmp` (for example `/tmp/<repo>-<task>-<id>`).
6. For concurrent writers, create one detached environment per writer from the same base commit. Each writer commits locally in its own environment and never pushes.
7. To combine results, create an integration environment at the base, apply each writer's commits in the planned order, resolve conflicts, and run the full verification there.
8. Remove only the environments this task created. Recheck the original checkout, HEAD, status, and worktree list.

## Agent handoff boundary

For delegated repository work, the orchestrator must create or receive a sanitized descriptor containing only the managed worktree path, repository identity, exact commit, task, agent, owner, role, lease, and lifecycle instructions. The sub-agent may use only the supplied worktree, except for the same narrow, current, task-scoped final application to the exact original checkout and merge/integration operation explicitly authorized by the user. Before and after that application, preserve and verify original content; abort on conflict, drift, or uncertainty, and do not reset, clean, overwrite, discard, or destructively roll back. No other original-checkout access is allowed. All other worktree ownership, retention, quarantine, checkpoint, integration, and WORKTREE_STATE_DIR rules remain unchanged.

## Non-Git sources and snapshots

For non-Git sources, create a managed full-tree snapshot or copy outside the source tree and outside the system temporary directory. At creation, inventory hidden and untracked-equivalent paths, path types, byte sizes, binary content, symlink targets, permissions, and relevant metadata. Verify source stability at capture and immediately before apply-back. Use copy-on-write or native VCS mechanisms only when equivalent full-tree snapshot behavior is proved; otherwise use a safe read-only workflow and ask for a copy when source state cannot be verified. A patch or delta is the default handoff.

Apply-back is separately authorized and must name the exact source, exact target, and exact operation. Preflight must confirm identity, baseline, stability, and no conflict; use no destructive operation. Postflight must verify the exact authorized delta and preservation of all other content.

A non-Git descriptor has no Git commit. It includes snapshot and source identity/path, baseline digest, task, agent, owner, role, lease, checkpoint, recovery reference, lifecycle state, and task-manifest registration. Snapshot lifecycle states are created, verified, handed off, applied, quarantined, released, or failed. Checkpoints bind current and baseline digests. Retain or quarantine failures and drift. Release is owner-only after verified result and artifact/checkpoint, or explicit authorized discard; never silently delete. Configure `WORKTREE_STATE_DIR` under a durable root outside the system temporary directory and fail closed rather than falling back to `/tmp`.

## Non-Git sources and snapshots

For non-Git sources, create a managed full-tree snapshot or copy outside the source tree and outside the system temporary directory. At creation, inventory hidden and untracked-equivalent paths, path types, byte sizes, binary content, symlink targets, permissions, and relevant metadata. Verify source stability at capture and immediately before apply-back. Use copy-on-write or native VCS mechanisms only when equivalent full-tree snapshot behavior is proved; otherwise use a safe read-only workflow and ask for a copy when source state cannot be verified. A patch or delta is the default handoff.

Apply-back is separately authorized and must name the exact source, exact target, and exact operation. Preflight must confirm identity, baseline, stability, and no conflict; use no destructive operation. Postflight must verify the exact authorized delta and preservation of all other content.

A non-Git descriptor has no Git commit. It includes snapshot and source identity/path, baseline digest, task, agent, owner, role, lease, checkpoint, recovery reference, lifecycle state, and task-manifest registration. Snapshot lifecycle states are created, verified, handed off, applied, quarantined, released, or failed. Checkpoints bind current and baseline digests. Retain or quarantine failures and drift. Release is owner-only after verified result and artifact/checkpoint, or explicit authorized discard; never silently delete. Configure `WORKTREE_STATE_DIR` under a durable root outside the system temporary directory and fail closed rather than falling back to `/tmp`.
