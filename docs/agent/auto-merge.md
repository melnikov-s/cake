# Auto-merge settings and landing

For how projects land ready work. [Reports](reports.md#auto-merge-readiness) covers declaring readiness.

Project settings choose Merge with Cake (`worktreeLanding: "merge"`) or Merge outside Cake (`"pull-request"`). Outside-Cake projects use external review/CI/merge queues: no Cake merge, merge-and-resolve or readiness declaration. Managed worktrees, diffs, history, Resolve and explicit Discard remain available. Resolve deletes a clean checkout as in every project and keeps an unmerged branch ([what happens to the folder](family-lifecycle.md#folders-of-resolved-sessions)); it is not permission to discard.

In a project without a [merge queue](#merge-queue), the selected project’s Delegated header in Sessions shows its user-owned Auto-merge toggle. A project with a queue has [one setting for when batches start](#when-batches-start) instead. When no work is delegated, the header is hidden and the toggle stays in its place. The same toggle appears in expanded Activity above a composer only when the conversation belongs to the selected project and has running work. The setting defaults off and persists per project. Outside-Cake projects do not show a toggle. There is no global override. With Cake merging enabled, manual Merge is available even when Auto-merge is off.

Switching off stops automatic landing. If Cake will not land a finished delegated task, its to-do moves to Needs attention unless Cake confirms the managed checkout is clean with no commits to land or Project Chat holds its landing, [for its own review](reports.md#auto-merge-readiness) or [with a reason](#landing-holds). Missing or unreadable status is not proof of a clean checkout. Cake withdraws that request by itself once it accepts later readiness and lands the work, and asks again if landing fails. Requests from you or the user stay. Expand the row for routine merge details. Valid ready work still supports manual merging or a later opt-in. Eligible automatic landing waits for successful task completion and an idle source session, not report delivery or acknowledgment. A task is not complete while a command or an agent that its worker started in the background, as Claude can, still runs, or while the worker reads the outcome. Readiness declared before or during that turn counts, and the merge follows without another prompt once the work has ended. If that turn fails or is interrupted, the session is stopped, or the work is lost because Claude Code or Cake ended, the readiness is withdrawn and nothing lands until the worker declares again. Reports remain available through the existing delivery and transcript paths. A prolonged wait for an available worktree, a failed landing or a confirmed merge without session resolution surfaces the specific decision in Needs attention. If a clean rebase brings in work that changed none of the branch's files, readiness carries over and Cake merges without another turn; the outcome says the checks were not repeated. If any file is shared, the session repeats the checks for those files on the rebased HEAD and declares readiness again. Conflicts/failures remain unresolved and require repair, validation and a fresh declaration; uncertain interrupted Git attempts are never blindly replayed. A durable successful landing with committed resolution intent can recover resolution only. Cake also retains one backend-authored system-reminder for the originating Project Chat with the session link, target branch, landed commit and resolution success or partial/failure outcome. It survives source-session resolution and rides the next real user input without a new wake. The merge column of `sessions.list projection:workflow` shows the latest auto-merge status and message of each unresolved launch; no Project Chat action or duplicate report is needed.

## Landing holds

Project Chat can hold the landing of a session that it delegated, for a reason that is not about the work: `landingHold: {reason: "Waiting for the full check of main"}` on `sessions.create`, or `sessions.set-landing-hold {sessionId, reason}` before or after the session finishes. Call it again to change the reason. Do not write such a hold into an assignment: Cake would not know about it and would put the finished to-do in Needs attention. If the user has to decide something, use Needs attention, not a hold.

- **While held:** the session and its to-do show "On hold" with the reason, and finished work is not flagged for attention. The worker declares readiness as usual. Failures, questions and other requests are still shown.
- **Release:** `sessions.set-landing-hold {sessionId, reason: null}`, as soon as the reason is over. Cake then lands the declared commit if it is unchanged and every usual landing check passes. A hold and its release never grant permission to merge. If the result says `freshReadinessRequired: true`, nothing lands by itself: ask the session for readiness with `sessions.send`. That is so if it never declared, if new input withdrew the readiness, or if Cake restarted, except for work in a [merge queue](#merge-queue).
- **Forgotten holds:** a hold counts as a next step only while something brings Project Chat back: a result or report it is owed, its own running command or subagent, or a message scheduled to it. Otherwise Cake reminds Project Chat once, then puts the to-do in Needs attention ([sessions without a next step](delivery-details.md#sessions-without-a-next-step)). If the hold waits for something else, schedule a message to yourself.
- **Limits:** of all agents, only the Project Chat that delegated the session can set or release it. It is refused while Cake is landing the work. The hold survives a restart.
- **The user decides:** the user can release the hold with Release in the merge queue, with the same effect. A passive notice tells Project Chat beside the next user message and wakes nobody. Do not hold the work again unless the user asks. The user can also still merge by hand.

A hold for Project Chat's own review is different: `landingHold: "agent-review"` accepts no readiness until it is released. [Reports](reports.md#auto-merge-readiness) covers it.

## Rebase and merge commits

Cake lands a branch by replaying its commits onto the target, which drops merge commits. If changes are only in a merge commit, such as conflict fixes from a manual `git merge main`, every landing and Rebase stops, leaves the branch and the target as they were, and says how to put the work into one ordinary commit first. Auto-merge and the merge queue send that to the session; worktrees.merge and the Merge and Rebase buttons report it as the error.

`worktrees.rebase {}` is the user's Rebase for the calling session's own managed worktree. Use it instead of `git merge` or `git rebase` when the branch needs newer work from its target. Commit first. On `conflicts` the rebase is paused in the worktree: resolve it in the same turn with `git rebase --continue`. It is not available for another session's worktree, for a side chat or for a child that shares its parent's directory. It is refused while a landing of the worktree is in progress. It approves no merge or resolution, and readiness declared earlier does not cover the new HEAD.

## Merge queue

A project with a check command (project setting `mergeCheckCommand`) merges its delegated work in batches. Without a command, each session merges on its own as described above. `project.settings.update` and `projects.settings.update` set the command, `mergeBatchMinutes` (default 30) and `mergeCheckTimeoutSeconds` (1 to 86400, default 3600).

- **Joining:** a finished session joins when it declares readiness. It does not have to claim `validationPassed`, because Cake runs the final checks. Work declared without that claim only ever merges through the queue, unless Project Chat lets it [merge directly](#merging-without-the-queue): if the project's check command is removed, it waits until there is one again or the session validates and declares readiness in a new turn. A worktree created from another worktree merges into that one directly and still needs the claim.
- **Batches:** if batches start [automatically](#when-batches-start), the first session that joins starts the timer, and everything that joins before it runs out is in the same batch. A new `mergeBatchMinutes` also applies to the batch that is collecting: its start moves, and it starts at once if the new time is already over. Projects on one repository share a queue, and it runs one batch at a time.
- **Check:** Cake replays all branches onto the target in a separate checkout and runs the command there once with `/bin/sh`, for each project that has work in the batch. Exit code 0 passes. The project's setup commands run once when Cake makes that checkout, so a command that needs the dependencies of the batch installs them itself. Only the exact commit that passed reaches the target, and then all its sessions resolve. If the target moved or the command changed meanwhile, Cake combines and checks again.
- **Manager-started batches:** a failed check stops immediately. The [merge manager](merge-manager.md) gets the evidence and decides what to return, repair, investigate or check again. The automatic diagnosis and return rules below apply to other batches.
- **Conflicts and failures:** a branch that conflicts, that has changes only in a merge commit, or without which the check passes, goes back to its session with the end of the output and the path of the whole output. It goes back as soon as Cake finds it, and the others go on without it. Of two branches that only fail together, the one that joined later goes back. The session rebases with worktrees.rebase, fixes, commits and declares readiness, which puts it into the queue again. If it ends without new readiness, Project Chat hears about it like about any failed landing.
- **Finding what fails:** Cake checks parts of the batch, in the order in which the sessions joined. If it can tell the steps of the command apart, these checks end with the step that failed. So put fast steps such as types before slow ones such as tests: everyone who breaks a fast step then hears about it before a slow one runs again. If the slow step itself fails, each part takes the whole time. A commit that passed is not checked again, also after a session went back. If a session leaves during a check, that check ends only if it includes the session.
- **Merging a part:** when the first sessions of a batch pass the whole command together, they merge at once and the rest goes on from there. This also applies to a batch with sessions that the user or Project Chat selected, but not to one that a merge manager started: it merges as a whole or not at all.
- **The target fails its own check:** nothing more merges, and no session gets its work back for that failure. The queue [stops](#when-the-queue-stops) until the target is repaired and somebody starts it again.
- **No verdict:** if the check runs out of time, crashes (a signal ends it, or its exit code is 129 to 192) or cannot start, the queue stops and neither a session nor the target is blamed. A test runner that turns a crash into another exit code, such as 1, counts as a failed check.
- **Leaving:** new input takes a session out, also during a check. So does a commit or an uncommitted file that somebody adds to its worktree by hand; Project Chat hears about that like about a failed landing. It joins again when it declares new readiness.
- **Holding:** the user, or whoever decides for the queue, can hold a session. It keeps its place, no batch takes it, and a running batch goes on without it. The hold stays when the session declares newer readiness, until somebody releases it. Nothing releases it by itself. Agents give a short reason with `worktrees.holdMergeWork {sessionIds, held: true, reason}`; the session and the queue then show "On hold" with it, as for a landing hold. Agents cannot release what the user holds. Work under a [landing hold](#landing-holds) also joins and keeps its place, and only the user or its Project Chat can release that. A batch cannot be started with held work, whoever holds it: release it first.
- **Sending back:** a session can be sent back with a note, also out of a running batch. It leaves the queue, gets the note with Cake’s finding if there is one, and joins again with new readiness.
- **Stopping:** Stop ends the running check, and nothing of that batch merges any more. If the batch is just moving the target, it finishes that first. The sessions keep their places.
- **Uncommitted files** in the target checkout stay as they are. If the batch changes the same files, it waits until they are committed or moved away.
- **Unfinished merge:** if Cake was interrupted while it moved the target and can neither finish nor take that back, for example because the checkout is on another branch or has staged changes in the same files, the queue says so and why. Nothing else merges from it, and Cake keeps trying.

- **History:** Cake keeps the last 50 batches of a repository: who started them, what merged, what went back and why, and each check with its steps, times and failed tests. A failed check keeps the path of its output, a passed one does not. Cake tells the steps apart if the command is a plain `a && b && c`. A group such as `{ a || b; }` counts as one step.
- **Merge manager:** the user can let one session of the project decide what merges and when, instead of the timer. [Merge manager](merge-manager.md) covers setup, its tools and a sample prompt.

### When batches start

A project with a queue has one setting for this, in the merge queue view and in Project settings. It replaces the Auto-merge toggle there. Finished work joins the queue either way.

- **Automatically:** a batch starts when its collection time is over, or when the merge manager decides.
- **When I start it:** work waits until the user starts a batch. No agent can start one, not even with `worktrees.startMergeBatch` or `worktrees.restartMergeQueue`. A merge manager can still review, hold and send back.

The setting affects new batches only. A running one goes on; Stop ends it. After a change to Automatically the timer counts from when the work joined, so a batch whose time is over starts at once. Projects that share a queue have their own setting.

It is the project’s saved Auto-merge preference: on means Automatically. So a project with Auto-merge off that gets a check command starts with When I start it.

`project.settings.get` returns it as `mergeBatchStart`. `worktrees.setMergeBatchStart {start: "manual"}` sets When I start it; only the user can choose Automatically, because that lets work merge without asking.

### When the queue stops

Cake wakes Project Chat once for each stop that needs somebody: a failed target, a check without a verdict, a batch that waits for files or a branch in the target checkout, an unfinished merge, a missing check command, or a merge manager that is gone. The notice gives the reason and the waiting sessions, and comes with Project Chat's next batch of updates. If the stop ends before that, the notice is dropped. A check that the user or an agent stopped is no such stop.

If the check fails both with the batch and on the target branch alone, the notice, the view and `worktrees.mergeQueue` name both checks with their output files. The causes can differ: Cake blames no session and sends nothing back, so compare both.

After a stop, the waiting sessions have no next step. If Project Chat does not get the queue going or link a working repair session to their to-dos, those move to Needs attention.

`worktrees.restartMergeQueue {}` lets the stopped work merge again, by the same rules and checks as before. Only Project Chat has it, for its own project. Remove the cause first. If the check failed by chance, crashed or ran out of time, it can be called at once. It is refused when only the user starts batches, in a project with a merge manager, and when no batch has stopped. If the queue then stops again, Cake wakes Project Chat again, also for the same reason.

If a check fails and the Mac slept while it ran, the failure says nothing about the work, because tests time out during a sleep. Cake runs the same check again, up to three times in all. If the Mac slept each time, the queue stops with "Mac slept during the check" and blames no session. A restart only helps once the Mac stays awake, so ask the user to open the lid. A check that passes counts, also after a sleep, and time asleep does not count toward the time limit.

A stopped batch also starts again when the user starts it in the merge queue, after a restart of Cake, or when the timer of a session that joined later runs out. So a repair that joins the queue is checked together with the work that waits for it.

### The merge queue view

Merge queue in Sessions opens the queue in place of Project Chat. The row counts down to the next batch, in seconds during the last minute, and says how many sessions wait and how many are held. If no batch starts by itself, a second line says why: the reason of the hold, that the user or the merge manager decides, or what stopped the queue. Under it are the sessions that work for the queue, each with its task. They are not listed again under Delegated.

The view shows the running batch with each step of its check, the time and the live output, the sessions that wait for the next batch, delegated sessions that are still at work, problems with the failed tests and the session that repairs them, and past batches. There the user can start a batch with everything or with selected sessions, hold, release or send back sessions, stop a check, and choose when batches start. Each session is a link to its conversation, and Merge queue in the path above that conversation leads back.

Merging with worktrees.merge or the Merge button does not go through the queue.

### Merging without the queue

Project Chat can let a session that it delegated merge directly: `mergeDirectly: true` on `sessions.create`, or `sessions.set-merge-directly {sessionId, enabled: true}` later. Use it only when the user asks for it or has a standing rule for that kind of work, such as repairs of the queue itself, repairs of a broken main, or urgent work. Such work merges without the full check, and nothing tests it together with other work first.

- **Merging:** the worker declares readiness as usual, also without `validationPassed`. Cake then merges and resolves the session at once, like in a project without a queue, with the same Git checks, conflict handling and outcome. It waits for no batch, also while the queue is stopped.
- **Work that is already in the queue** leaves it and merges. If it is in a running batch, it leaves that too, unless main is just moving: then that merge finishes first. The batch goes on without it.
- **A running batch** notices that main moved. It combines its work again on the new main and checks that before it merges.
- **Holds win:** under a [landing hold](#landing-holds) or a hold in the queue, the work keeps its place in the queue, and merges directly once it is released.
- **The user's settings win:** it is refused in a project with a merge manager, with batches that only the user starts, with Auto-merge off, or that merges outside Cake. If the user changes to one of these later, the choice has no effect until that ends. Until then the work waits in the queue, or in a project that merges outside Cake, merges there.
- **Limits:** of all agents, only the Project Chat that delegated the session can set or clear it, and not while Cake is landing the work. It survives a restart. `enabled: false` puts work that has not started to merge under the queue again.
- **Reading it:** the merge column of `sessions.list projection:workflow` says `merges-directly`. `worktrees.mergeQueue` and the result of `worktrees.reportReadiness` have `mergeDirectly`.

After such a repair merged, the stopped queue still waits for `worktrees.restartMergeQueue {}`.

### What agents can do with the queue

`worktrees.mergeQueue {}` returns the facts of the view. Project Chat can always read it. The commands beside it start, stop, hold and send back, under the same rules and checks as the view: `worktrees.startMergeBatch`, `worktrees.stopMergeBatch`, `worktrees.holdMergeWork`, `worktrees.requestCorrection`, `worktrees.setMergeBatchStart` and `worktrees.assignQueueRepair`. Project Chat can use them while the project has no [merge manager](merge-manager.md), and otherwise only the merge manager can.

After a stop, give a session the repair and name it with `worktrees.assignQueueRepair {sessionId}`. The user then sees who repairs what. Cake takes the task from the failed check. The repair joins the queue like other work, or [merges directly](#merging-without-the-queue) if the user wants that for repairs.
