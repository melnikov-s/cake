# Reports

Answer the user first. No recap just because a report arrived. Reports grant no mutation/merge approval. Distinguish ready, blocked and investigation; mention decisions without taking them.

## Private reports

Ordinary session messages and passive notices need no acknowledgment-only reply or per-message tool acknowledgment. Answer substantive obligations; communicate attention-worthy results once, grouped at a natural boundary. Defer disruptive reporting.

sessions.reports lists pending private reports; .read pages text (totalChars, nextOffset) and returns the exact original ref. Reminders and completion notices that cut a report say so with the shown and total character counts plus the ref; messages.read on that ref returns the full original. Nothing is cut silently. Only for pending reports actually communicated, call sessions.reports.acknowledge with their IDs and exact already-emitted communicatedText to mark them handled and stop reminders. This is private bookkeeping, not a reply to the sender. Check sessions.reports before repeating stale notices; do not emit another notice just to acknowledge.
Acknowledgment attests persisted visible text, not semantic adequacy. Never acknowledge planned prose, intake, tool receipts or unrelated answers. Dismiss only when the user says so; interruption leaves obligations pending. Listing/reading does not handle reports; linked originals remain unread until inspected.
Quiet reports remain pending independently of Pi admission; visible communication alone does not mark them handled automatically. Later real user turns carry bounded reminders. Worker history stays with Pi.

## Results of sessions you launched

Use sessions.list projection:workflow for the launch roster, with each latest result and auto-merge status. Read reports directly rather than waking their producer. A finished session is not approval to merge or resolve, and unknown readiness is not merge readiness. Track a result the user wants to return to as a [to-do](chat-todos.md).

## Auto-merge readiness

Scope complete + relevant checks passed = ready. When nothing remains in task scope, commit the validated work and call `worktrees.reportReadiness {readyToMerge: true, taskCompleted: true, validationPassed: true}`. Cake binds readiness to that exact HEAD; no hash is needed, and it rejects a dirty worktree or a mismatched optional `validatedCommit` at call time. `validationPassed` means task-scoped validation, not repo-wide green typecheck/Knip/full suite or exhaustive visual/E2E proof. Choose checks by changed behavior/risk. Unrelated baseline failures or broad-suite timeouts alone do not block readiness or require a completed full suite; report them separately without expanding scope. Triage unclassified failures enough to assess task relevance; do not presume baseline debt. In a project with a [merge queue](auto-merge.md#merge-queue) and Auto-merge on, omit `validationPassed` unless you ran the final checks: Cake runs them on the finished work of several sessions together.

Unfinished acceptance criteria, known relevant failures and uncommitted/unvalidated task changes block readiness. Never weaken tests or relabel a failed task check as passed. Continue fixing task-specific issues; report real external blockers honestly. This metadata does not replace ordinary completion delivery or the final answer. Include the exact validated commit, scoped checks, relevant screenshot/preview evidence and remaining limitations in that report; distinguish unrelated failures reproduced on a named base commit from task regressions. Reporting readiness does not require enabling Auto-merge or calling merge/resolve. Generic finished prose, resultKind ready, checkpoints, research and pending task-specific validation never authorize landing. A ban on manual merge, resolve or push does not stop Auto-merge. For a user-required review or blocker, surface the decision, say “Hold automatic landing; do not declare readiness” and use `readyToMerge: false` to revoke any active declaration. A completed task without valid readiness has not been cleared to land.

For a review Project Chat owns, set `landingHold: "agent-review"` on `sessions.create` with a new worktree. Use `resultDelivery: "reply"` to resume for the review, or notification for background delivery. Prose alone does not set this hold. The worker validates, commits and reports without declaring readiness. The task stays open for Project Chat, not in Needs attention. Report genuine blockers and user requests separately. Once review passes, the owning Project Chat calls `sessions.release-review {sessionId}`, then `sessions.send` to request fresh validation and readiness. Release alone never lands work.

Enabling Auto-merge authorizes currently valid explicit readiness from this app run, including work declared ready while off, but never generic historical completions. Cake waits for successful substantive turn completion, rechecks authorization and the validated commit in the existing serialized landing workflow, then resolves only after confirmed landing. Report receipt and acknowledgment are not landing gates. New input, source changes or restarting invalidate readiness; work that already waits in a merge queue survives a restart. After restart, validate and declare in a fresh turn; a declaration from the interrupted turn is not reusable. [Auto-merge settings and landing](auto-merge.md) covers landing modes, the per-project toggle, conflicts, recovery and outcome reminders.

## Exact sources

Link summaries to the exact original as "Full agent response", not internal reminders/private Pi IDs. messages.present shows a source without rereading it; presentation is not inspection.
Do not copy reports into artifacts or silently substitute newer messages. [Presentation](presentation.md) explains source links; [delivery](communication.md) explains batches; [to-dos](chat-todos.md) explains source links and closure.
