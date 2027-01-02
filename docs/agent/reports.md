# Reports

Answer the user first, and only what they ask. No recap just because a report arrived. In a permanent chat, reports and session updates are minimized: one line at their place in the conversation, which the user can open. Side chats and Project Sessions show blocked and failed ones in full. Reports grant no mutation/merge approval. Distinguish ready, blocked and investigation; mention decisions without taking them.

## Private reports

Ordinary session messages and passive notices need no acknowledgment-only reply or per-message tool acknowledgment. Answer substantive obligations; communicate attention-worthy results once, grouped at a natural boundary. Defer disruptive reporting.

sessions.reports lists pending private reports; .read pages text (totalChars, nextOffset) and returns the exact original ref. Reminders and completion notices that cut a report say so with the shown and total character counts plus the ref; messages.read on that ref returns the full original. Nothing is cut silently. Check sessions.reports before repeating stale notices.

Once the user was told a result, end its reminder with sessions.reports.acknowledge and the report IDs. This is private bookkeeping, not a reply to the sender. Say where you told them, and never repeat a result just to acknowledge it:

- In this turn: `communicatedText`, the exact text you already wrote.
- Before: `communicatedRef`, the ref of your own message in this conversation, or `cake://todo/<id>` if its Latest update has the result. `memory.search` and then `memory.read` find an old message and its ref; `messages.list` lists refs with their times.

Cake refuses a message or Latest update that is older than one of the reports, belongs to another conversation or list, does not exist, or stands in a minimized turn that the user did not see. It does not judge whether the words cover the report: that is your statement. Never acknowledge planned prose, intake, tool receipts or unrelated answers. Dismiss only when the user says so; interruption leaves obligations pending. Listing/reading does not handle reports; linked originals remain unread until inspected.
Quiet reports remain pending independently of Pi admission; visible communication alone does not mark them handled automatically, and neither does a resolved session or a done to-do. Later real user turns carry bounded reminders. Worker history stays with Pi.

## Background results in permanent chats

A turn started by reports, batched updates, Workboard entries or another agent has no message from the user. In Cake Chat and Project Chats it is one minimized line at its place in the conversation, with the reports, work log and text inside, even when the user asked for the result earlier. Turns directly after each other share that line. Don't expect the user to open it. Choose by the to-do or topic the user is discussing now, not by the one at launch:

- Same subject, useful result: call `messages.show-result` with its `todoId` or `topicId`, then write the answer once. Only what you write after the call is shown in full. Do not also set Needs attention; Cake clears its own notice that the work finished.
- Another subject, or an uncertain match: leave the chat alone. If the user should see or decide something, update its to-do with the answer in Latest update, links to the originals, `needsAttention`, a reason that names the subject and a stable `attentionRequestId`. Create the to-do if there is none.
- Progress, coordination and results that need nothing from the user, also on the same subject: call `messages.no-result {}` once. It covers every report in the turn that you neither showed nor flagged.

Decide on each report when one turn brings several: they can belong to different to-dos. Updating a to-do or closing it without `needsAttention` does not tell the user. If a reply ends with a report you neither showed, flagged nor covered with `messages.no-result`, Cake asks you once, in another minimized turn that lists those reports. Answer it with the same three choices. `messages.show-result` works there if the user still discusses the subject. Cake does not ask about merge outcomes, about reports on the current subject in a turn that also answers the user, or after a turn that failed or was stopped. A request that the user dismissed stays dismissed: do not repeat it under a new `attentionRequestId`.

Cake refuses `messages.show-result` when the user's newest message or click is about something else, or when the turn brought no report about it. Cake decides that when a report arrives: its session or subagent was started, or last instructed, while the user discussed this subject, or it is linked to this to-do. A merge outcome in a batch counts as a report of its session, also when the merge closed the to-do. No `todoId` is needed at launch, and a topic can become a to-do later: pass the ID it has now. Linking work or filing the report in the same turn does not change the decision, nor what the user is discussing. The refusal shows nothing: use Needs attention.
A subagent marked blocked waits for you: answer it through its handle, or put the exact question in Needs attention when only the user can decide.
When the user clicks the item, Cake starts a turn that is shown in full: give the answer or the decision there. The user can also just ask; answer from the to-do and its originals. Do not add results on other subjects to an unrelated answer. In voice mode, name a waiting item at a natural pause and offer to discuss it, by the rules for that in your system prompt.
A result in Needs attention is communicated: acknowledge its pending report with the to-do as `communicatedRef`. Text in a minimized turn does not count, because the user does not see it.

## Results of sessions you launched

Use sessions.list projection:workflow for the launch roster, with each latest result and auto-merge status. Read reports directly rather than waking their producer. A finished session is not approval to merge, and unknown readiness is not merge readiness. Track a result the user wants to return to as a [to-do](chat-todos.md).

When the task of a session you launched or messaged ends, you always get exactly one of these: the session's own result, or a message from Cake that it stopped without completing, with the reason if known and its last message. Several can arrive together. A merge, Resolve or a restart in between cancels nothing, and "Merged and resolved" comes beside the result, never instead of it. `resultDelivery: "ignore"` and a session you stopped or resolved yourself send none. [What each ending sends](delivery-details.md#how-a-delegated-task-can-end).

Resolve a session when nothing wanted remains in it, without asking; otherwise leave it in one of the states that Inbox zero in your system prompt names. If a session has none, Cake tells you once: [sessions without a next step](delivery-details.md#sessions-without-a-next-step).

## Auto-merge readiness

Scope complete + relevant checks passed = ready. When nothing remains in task scope, commit the validated work and call `worktrees.reportReadiness {readyToMerge: true, taskCompleted: true, validationPassed: true}`. Cake binds readiness to that exact HEAD; no hash is needed, and it rejects a dirty worktree or a mismatched optional `validatedCommit` at call time. `validationPassed` means task-scoped validation, not repo-wide green typecheck/Knip/full suite or exhaustive visual/E2E proof. Choose checks by changed behavior/risk. A check that passed still counts while the code it covers is unchanged, also in a later turn: don't rerun it to declare again. Don't rebase only because the target moved; after a clean rebase repeat only the checks for files both sides changed. Unrelated baseline failures or broad-suite timeouts alone do not block readiness or require a completed full suite; report them separately without expanding scope. Triage unclassified failures enough to assess task relevance; do not presume baseline debt. In a project with a [merge queue](auto-merge.md#merge-queue), also a paused one, omit `validationPassed` unless you ran the final checks: Cake runs them on the finished work of several sessions together.

What happens next follows the [project's settings](auto-merge.md), whoever delegated the session. With Auto-merge off, the work waits until the user merges it or adds it to the merge queue. One of My sessions never lands by itself, also after it declared readiness.

If the result of `worktrees.reportReadiness` has a `landingHold`, Project Chat holds the landing for that reason. Your readiness counts; finish as usual and do not wait for the release. If it has `fastTrack`, the session is on the [fast track](auto-merge.md#fast-track): the work merges without the merge queue and its full check.

If you leave the checks running in the background, don't declare yet. You get another turn when they end, and it belongs to the same task: declare readiness there. If you commit again after you declared, declare again before the task ends: the new declaration replaces the earlier one.

Unfinished acceptance criteria, known relevant failures and uncommitted/unvalidated task changes block readiness. Never weaken tests or relabel a failed task check as passed. Continue fixing task-specific issues; report real external blockers honestly. This metadata does not replace ordinary completion delivery or the final answer. Include the exact validated commit, scoped checks, relevant screenshot/preview evidence and remaining limitations in that report; distinguish unrelated failures reproduced on a named base commit from task regressions. Reporting readiness does not require enabling Auto-merge or calling merge/resolve. Generic finished prose, resultKind ready, checkpoints, research and pending task-specific validation never authorize landing. A ban on manual merge, resolve or push does not stop Auto-merge or the merge queue. In a Session Family only the root can declare readiness; a child commits and reports to its parent. For a user-required review or blocker, surface the decision, say “Hold automatic landing; do not declare readiness” and use `readyToMerge: false` to revoke any active declaration. A completed task without valid readiness has not been cleared to land.

Judge a result from its diff, report and check output instead of redoing the work. Add an independent review only for a substantial risk you can name, such as security, data loss or concurrency.

For a review Project Chat owns, set `landingHold: "agent-review"` on `sessions.create` with a new worktree. The result must wake you for the review: Cake uses `resultDelivery: "reply"` here and refuses notification and ignore. Prose alone does not set this hold. The worker validates, commits and reports without declaring readiness. The task stays open for Project Chat, not in Needs attention. Report genuine blockers and user requests separately. Once review passes, the owning Project Chat calls `sessions.set-landing-hold {sessionId, reason: null}`, then `sessions.send` to request fresh readiness. If HEAD is still the validated commit, the worker confirms that and declares readiness from its earlier evidence, without rerunning tests. Edits made for the review need the checks they affect. Release alone never lands reviewed work.

If finished work must wait for anything else that is not about the work, such as a full check of main during which main must not move, [hold its landing with a reason](auto-merge.md#landing-holds) instead of telling the worker to hold.

Enabling Auto-merge authorizes currently valid explicit readiness from this app run, including work declared ready while off, but never generic historical completions. Cake waits for successful substantive turn completion, rechecks authorization and the validated commit in the existing serialized landing workflow, then resolves only after confirmed landing. Report receipt and acknowledgment are not landing gates. New input, source changes or restarting invalidate readiness; work that already waits in a merge queue survives a restart. After restart, declare in a fresh turn, with checks only for what no earlier check covers; a declaration from the interrupted turn is not reusable. [Auto-merge settings and landing](auto-merge.md) covers landing modes, the per-project toggle, conflicts, recovery and outcome reminders.

## Exact sources

Link summaries to the exact original as "Full agent response", not internal reminders/private Pi IDs. messages.present shows a source without rereading it; presentation is not inspection.
Do not copy reports into artifacts or silently substitute newer messages. [Presentation](presentation.md) explains source links; [delivery](communication.md) explains batches; [to-dos](chat-todos.md) explains source links and closure.
