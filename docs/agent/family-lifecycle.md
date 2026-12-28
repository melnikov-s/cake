# Family lifecycle

## Files and landing

Omit worktreeName to share directory/files/index. Supply it for a managed worktree from committed HEAD; uncommitted edits stay behind.
Coordinate shared edits. Keep integration clean until owner commits land; begin integration edits afterward.
Commit in the owner worktree; worktrees.merge/discard takes child sessionId, or omit it for your own worktree. worktrees.rebase brings your own worktree up to date with its target ([details](auto-merge.md#rebase-and-merge-commits)). Never land manually. A failed managed landing does not authorize a Git fallback.

Cake/Project Chat can use worktrees.merge-and-resolve with the owning Project Session's sessionId when landing is authorized and nothing remains. It uses UI Merge & resolve's backend workflow: resolve intent survives owner turns and supported restart recovery, and resolution runs only after successful landing. Duplicate calls join; stalled landings retry; already-landed unchanged work resolves without remerging. Inspect structured landed/resolved, resolutionError and cleanupFailures; landed-and-resolved confirms completion, while resolution-failed retains intent for retry. Merge-only remains available through worktrees.merge.

## Stop and resolve

sessions.abort stops a turn, not resolves it. pending/cancel-queued/clear-queue inspect/remove work, not send instructions.
Do not use send-now/steer-queued as a back door around the task-scoped family channel.
Only the root resolves/restores the family; every member must be inactive. Child directories stay fixed. Honor stops.

### Folders of resolved sessions

Once no open session uses a managed worktree, Cake deletes its folder, merged or not. The branch goes only if its work is provably on the local target branch. Restoring a session recreates the folder from the branch first; if the branch is gone, it fails and names the missing branch.
The folder stays with uncommitted or untracked files, ignored files that Cake does not know as generated, a detached HEAD or another branch, an unfinished landing, a running terminal program, a child worktree, or a session that is open or still working. cleanupFailures and the project menu's Delete Resolved Worktrees say why. Cake tries again when it next starts. To keep something, commit it or move it out of the worktree.

[Sessions](sessions.md#fork-and-lifecycle) covers forks, PR-only landing and independent lifecycle; [board delivery](family-details.md#board-delivery-and-receipts) covers stop/cancel effects.
