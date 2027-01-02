# Auto-merge settings and landing

For how projects land ready work. [Reports](reports.md#auto-merge-readiness) covers declaring readiness.

Project settings choose Merge with Cake (`worktreeLanding: "merge"`) or Merge outside Cake (`"pull-request"`). Outside-Cake projects use external review/CI/merge queues: no Cake merge, merge-and-resolve or readiness declaration. Managed worktrees, diffs, history, Resolve and explicit Discard remain available. Resolve deletes a clean checkout as in every project and keeps an unmerged branch ([what happens to the folder](family-lifecycle.md#folders-of-resolved-sessions)); it is not permission to discard.

Two project settings decide the rest, each on its own:

- **Auto-merge** decides whether finished delegated work lands without the user. Only the user can switch it. It is off by default.
- **The [merge queue](#merge-queue)** decides how work lands: checked together with other work, or each session on its own. It needs a check command.

| Auto-merge | Merge queue | Finished work of a delegated session                                                            |
| ---------- | ----------- | ----------------------------------------------------------------------------------------------- |
| On         | On          | Joins the queue once it is ready                                                                |
| On         | Off         | Merges directly once it is ready                                                                |
| Off        | On          | Stays out of the queue until the user [adds it](#work-that-the-user-adds) or merges it directly |
| Off        | Off         | The user merges it directly                                                                     |

Both are in Project settings and in the merge queue view. The Auto-merge switch is also beside the Delegated header of the selected project, and stays there when no work is delegated. It appears in the opened list of background activity of a message box too, when the conversation belongs to the selected project and has running work. Outside-Cake projects show neither. There is no global override. The user can always merge directly in the session.

**Which sessions this covers:** every delegated session with a Cake worktree of its own, whoever delegated it: Project Chat, Global Cake Chat, another session, or an automation, also after its run ended. Exceptions:

- My sessions never land by themselves. The user merges them or [adds them to the queue](#work-that-the-user-adds). Moving a session to My sessions takes work that it declared ready out again.
- A child of a Session Family merges into its parent's branch, and the parent decides about it. Cake takes the target from the worktree: a child's worktree was created from the parent's, so it lands there.
- A session cannot make itself delegated to get merged. A fork that it makes of itself in its own worktree, or a session that another ordinary session took over, names no delegator and does not count.

**Who hears about it:** the session or chat that delegated the work gets the outcome. If it is gone, such as an automation whose run ended, Project Chat gets it instead, and a routine success does not wake it.

Switching off stops automatic landing. If Cake will not land a finished delegated task, its to-do moves to Needs attention unless Cake confirms the managed checkout is clean with no commits to land or Project Chat holds its landing, [for its own review](reports.md#auto-merge-readiness) or [with a reason](#landing-holds). Missing or unreadable status is not proof of a clean checkout. Cake withdraws that request by itself once it accepts later readiness and lands the work, and asks again if landing fails. Requests from you or the user stay. Expand the row for routine merge details. Valid ready work still supports manual merging or a later opt-in. Eligible automatic landing waits for successful task completion and an idle source session, not report delivery or acknowledgment. A task is not complete while a command or an agent that its worker started in the background, as Claude can, still runs, or while the worker reads the outcome. Readiness declared before or during that turn counts, and the merge follows without another prompt once the work has ended. If that turn fails or is interrupted, the session is stopped, or the work is lost because Claude Code or Cake ended, the readiness is withdrawn and nothing lands until the worker declares again. Reports remain available through the existing delivery and transcript paths. A prolonged wait for an available worktree, a failed landing or a confirmed merge without session resolution surfaces the specific decision in Needs attention. If a clean rebase brings in work that changed none of the branch's files, readiness carries over and Cake merges without another turn; the outcome says the checks were not repeated. If any file is shared, the session repeats the checks for those files on the rebased HEAD and declares readiness again. Conflicts/failures remain unresolved and require repair, validation and a fresh declaration; uncertain interrupted Git attempts are never blindly replayed. A durable successful landing with committed resolution intent can recover resolution only. Cake also retains one backend-authored system-reminder for the originating Project Chat with the session link, target branch, landed commit and resolution success or partial/failure outcome. It survives source-session resolution and rides the next real user input without a new wake. The merge column of `sessions.list projection:workflow` shows the latest auto-merge status and message of each unresolved launch; no Project Chat action or duplicate report is needed.

## Landing holds

Project Chat can hold the landing of a session that it delegated, for a reason that is not about the work: `landingHold: {reason: "Waiting for the full check of main"}` on `sessions.create`, or `sessions.set-landing-hold {sessionId, reason}` before or after the session finishes. Call it again to change the reason. Do not write such a hold into an assignment: Cake would not know about it and would put the finished to-do in Needs attention. If the user has to decide something, use Needs attention, not a hold.

- **While held:** the session and its to-do show "On hold" with the reason, and finished work is not flagged for attention. The worker declares readiness as usual. Failures, questions and other requests are still shown.
- **Release:** `sessions.set-landing-hold {sessionId, reason: null}`, as soon as the reason is over. Cake then lands the declared commit if it is unchanged and every usual landing check passes. A hold and its release never grant permission to merge. If the result says `freshReadinessRequired: true`, nothing lands by itself: ask the session for readiness with `sessions.send`. That is so if it never declared, if new input withdrew the readiness, or if Cake restarted, except for work in a [merge queue](#merge-queue).
- **Forgotten holds:** a hold counts as a next step only while something brings Project Chat back: a result or report it is owed, its own running command or subagent, or a message scheduled to it. Otherwise Cake reminds Project Chat once, then puts the to-do in Needs attention ([sessions without a next step](delivery-details.md#sessions-without-a-next-step)). If the hold waits for something else, schedule a message to yourself.
- **Limits:** of all agents, only the Project Chat that delegated the session can set or release it. It cannot hold work that another chat or session delegated. It is refused while Cake is landing the work. The hold survives a restart.
- **The user decides:** the user can release the hold with Release in the merge queue, with the same effect. A passive notice tells Project Chat beside the next user message and wakes nobody. Do not hold the work again unless the user asks. The user can also still merge by hand.

A hold for Project Chat's own review is different: `landingHold: "agent-review"` accepts no readiness until it is released. [Reports](reports.md#auto-merge-readiness) covers it.

## Rebase and merge commits

Cake lands a branch by replaying its commits onto the target, which drops merge commits. If changes are only in a merge commit, such as conflict fixes from a manual `git merge main`, every landing and Rebase stops, leaves the branch and the target as they were, and says how to put the work into one ordinary commit first. Auto-merge and the merge queue send that to the session; worktrees.merge and the Merge and Rebase buttons report it as the error.

`worktrees.rebase {}` is the user's Rebase for the calling session's own managed worktree. Use it instead of `git merge` or `git rebase` when the branch needs newer work from its target. Commit first. On `conflicts` the rebase is paused in the worktree: resolve it in the same turn with `git rebase --continue`. While Git has the rebase in progress, no merge of the worktree starts; once it is finished or aborted, merging works again without another command. It is not available for another session's worktree, for a side chat or for a child that shares its parent's directory. It is refused while a landing of the worktree is in progress. It approves no merge or resolution, and readiness declared earlier does not cover the new HEAD.

## Command after merging

A project can have one shell command that runs each time Cake has merged work into its checkout, with or without a merge queue: `afterMergeCommand` in `project.settings.update` and `projects.settings.update`, or Project settings → Merge queue → Command after merging. An example is installing packages that the merged work changed, for a checkout whose packages its worktrees share.

- **When:** after a batch, a [fast track](#fast-track) merge, any other automatic merge, `worktrees.merge` and the Merge button. Work that merges into a parent worktree does not count, and neither do commits or pulls that somebody makes without Cake. It never runs for work that has not merged: if the project folder is on another branch by then, it does not run and counts as failed.
- **Beside the merge:** it runs in the background in the project folder. The merge and the next batches do not wait for it, and a failure undoes nothing.
- **Once at a time:** one run covers everything that has merged by then. Merges during a run lead to one more run after it. If Cake closes meanwhile, it runs again after the restart.
- **What the command has to do itself:** find out whether there is anything to do, because it runs after every merge, and wait for whatever must not run beside it. It has two hours, including such waits.
- **If it fails:** Cake tells Project Chat with the output, and the activity history has it too. It runs again only after the next merge. Find the cause; nothing has to be merged or resolved again.

## Merge queue

A project whose merge queue is on merges work in batches, each checked with the project's check command (project setting `mergeCheckCommand`). Without a command there is no queue, and each session merges on its own as described above. `mergeQueueEnabled: false` switches the queue off and keeps the command. Work that still waits in it then stays there and merges only once the queue is on again or somebody merges it directly. `project.settings.update` and `projects.settings.update` set the command, the switch (only when the user asks for it), [when a batch starts](#when-batches-start), `mergeCheckTimeoutSeconds` (1 to 86400, default 3600) and [the model of its agents](#the-model-of-these-sessions).

- **Joining:** with Auto-merge on, a finished delegated session joins when it declares readiness. With Auto-merge off it joins only when the user [adds it](#work-that-the-user-adds). It does not have to claim `validationPassed`, because Cake runs the final checks. Work declared without that claim only ever merges through the queue, unless it is on the [fast track](#fast-track): if the check command is removed or the queue switched off, it waits until the queue is back or the session validates and declares readiness in a new turn. A worktree created from another worktree merges into that one directly and still needs the claim.
- **Batches:** if batches start [automatically](#when-batches-start), Cake waits only while other sessions could join, and takes everything ready when the batch starts. No number limits a batch. While one runs, new work collects for the next, unless it can [join after a repair, or somebody adds it](#work-that-joins-a-running-batch). Projects on one repository share a queue, and it runs one batch at a time.
- **Check:** Cake replays all branches onto the target in a separate checkout and runs the command there once with `/bin/sh`, for each project that has work in the batch. Exit code 0 passes. The project's setup commands run once when Cake makes that checkout, so a command that needs the dependencies of the batch installs them itself. `CAKE_MERGE_CHECK` holds the process ID of the running command, or of the step if several run at the same time, so a project's scripts can tell this check from a session's own run. Only the exact commit that passed reaches the target. If the target moved or the command changed meanwhile, Cake combines and checks again.
- **Merged and closing:** all sessions of a batch merge in one step, and the queue, their rows and the history show all of them as merged at the same time. Then Cake resolves them one after the other, shown as "Merged · closing", except [My sessions](#work-that-the-user-adds), which stay open. That takes seconds per session, mostly to delete its worktree, and the next batch does not wait for it. If Cake quits meanwhile, it closes the rest after the restart. A session that cannot be resolved stays merged, does not hold up the others, and Project Chat hears about it.
- **Failures:** only the failed tests run once more, and then an agent decides how the batch goes on. See [when a check fails](#when-a-check-fails). In a batch that a merge manager started, the [merge manager](merge-manager.md) decides instead.
- **Conflicts:** a branch that conflicts with the target, or that has changes only in a merge commit, goes back to its session as soon as Cake finds it, and the others go on without it. The session rebases with worktrees.rebase, fixes, commits and declares readiness, which puts it into the queue again. If it ends without new readiness, Project Chat hears about it like about any failed landing. A branch that conflicts only with branches that joined earlier waits until those have merged.
- **Order of steps:** steps run one after the other, and the command ends at the first one that fails. So put fast steps such as types before slow ones such as tests, or let them run [at the same time](#steps-that-run-at-the-same-time).
- **No verdict:** if the check runs out of time, crashes (a signal ends it, or its exit code is 129 to 192) or cannot start, the queue stops and nothing is blamed. A test runner that turns a crash into another exit code, such as 1, counts as a failed check.
- **Leaving:** new input takes a session out, also during a check. So does a commit or an uncommitted file that somebody adds to its worktree by hand; Project Chat hears about that like about a failed landing. It joins again when it declares new readiness.
- **Holding:** the user, or whoever decides for the queue, can hold a session. It keeps its place, no batch takes it, and a running batch goes on without it. The hold stays when the session declares newer readiness, until somebody releases it. Nothing releases it by itself. Agents give a short reason with `worktrees.holdMergeWork {sessionIds, held: true, reason}`; the session and the queue then show "On hold" with it, as for a landing hold. An agent releases what the user holds only when the user asks for it; `heldBy` in `worktrees.mergeQueue` says who holds it. Work under a [landing hold](#landing-holds) also joins and keeps its place, and only the user or its Project Chat can release that. A batch cannot be started with held work, whoever holds it: release it first. Only [Merge now](#merging-now-without-the-complete-check) can override a hold, after the user saw it.
- **Sending back:** the user, or whoever decides for the queue or the batch, can send a session back with a note, also out of a running batch. It leaves the queue, gets the note with Cake’s finding if there is one, and joins again with new readiness.
- **Work that the user added** goes back to the user in all of these cases, [not to its session](#work-that-the-user-adds).
- **Stopping:** Stop ends the running check, and nothing of that batch merges any more. If the batch is just moving the target, it finishes that first. The sessions keep their places, and [repairs that were handed over](#repairs-of-a-batch-that-did-not-merge) come along with their next batch.
- **Uncommitted files** in the target checkout stay as they are. If the batch changes the same files, it waits until they are committed or moved away.
- **Unfinished merge:** if Cake was interrupted while it moved the target and can neither finish nor take that back, for example because the checkout is on another branch or has staged changes in the same files, the queue says so and why. Nothing else merges from it, and Cake keeps trying.

- **History:** Cake keeps the last 50 batches of a repository: who started them, what merged, what went back or was rejected and why, each agent that took over the failed batch with its failure and its repair, unreliable tests, and each check with its commit, steps, times, failed tests and what did not run again. Each step has a log with only its own output, whether it passed or failed; `worktrees.mergeQueue` gives its path as `logPath`. Logs are deleted when their batch leaves the history, and the oldest earlier if all of them together take more than 1 GB. Cake tells the steps apart if the command is a plain `a && b && c`, or has each on a line of its own. A group such as `{ a || b; }` counts as one step. If Cake cannot tell them apart, the whole command is one step with one log.
- **Merge manager:** the user can let one session of the project decide what merges and when, instead of automatic batching. [Merge manager](merge-manager.md) covers setup, its tools and a sample prompt.

### Steps that run at the same time

Cake never guesses that two steps are independent. The project says so with a line `# parallel` in its check command:

```sh
pnpm install --frozen-lockfile
# parallel
pnpm lint
pnpm typecheck
pnpm test
```

The steps before that line run first and in order. If they pass, every line after it starts at once, each as a step of its own. Without the line, everything runs in order.

- **What may stand after it:** only steps that do not need each other's results and do not write the same files, because all of them run in the same checkout. If one needs another, put both on one line: `pnpm build && pnpm test:e2e`. Such a line is one step.
- **Each line is a complete command** in a shell of its own. What the steps before the mark change in the shell, such as `cd` or `export`, holds for each line. If a line is not complete, for example an `if` over several lines or a command that ends with `&`, or if there are two marks, Cake runs the whole command in order as one step.
- **A failure stops no other step.** Cake waits for all of them, also for a long test run after a failed lint, and then hands over every failure at once. The tests are worth their time even then: a fix of the format or of a lint error changes no behavior, so the agent may keep their result (`keep`) instead of running them again.
- **Failed tests** run once more after all steps have ended, one step after the other, because they often fail only while the computer is busy.
- **Time limit, sleep and output:** each step has its own. `mergeCheckTimeoutSeconds` counts for the steps before the mark together, and for each step after it.
- **While Cake is closed,** steps that run go on, as [every check](#when-the-queue-stops) does. If the steps before the mark end meanwhile, the ones after it start when Cake opens again.
- **No verdict:** if one step crashes or runs out of time and another one fails, the failure decides, and the step without a result has to run again.

### Status and link of a check

A check command can say how far it is and give a link, for example to a preview or to the same run on another service. Cake shows both under the step in the merge queue and does not need to know the service. The command writes one JSON object to the file named by `CAKE_MERGE_CHECK_STATUS`, again whenever something changes:

```sh
echo '{"status": "12 of 40 pages built", "name": "Open preview", "url": "https://example.com/builds/7"}' > "$CAKE_MERGE_CHECK_STATUS"
```

- **`status`** is one line, up to 160 characters. **`name`**, up to 40 characters, is the text of the button that opens **`url`**, an `http` or `https` address without a user name or password. The status works without a link. A link needs both `name` and `url`.
- **Each write replaces everything before it,** so write the link every time. `{}` takes back what was shown.
- **Each step has a file of its own,** also when several run at the same time, and what it says stands under that step. If Cake [cannot tell the steps apart](#merge-queue), the whole command has one.
- **It stays with the check** after it passed, failed or was stopped, in the failure view, in the history and after a restart. A second run of failed tests and every new check start without one.
- **It never changes the result.** Cake looks once a second. It ignores a file that is no JSON object or is larger than 8 KB and keeps what it had read before. A value that it cannot show is left out.
- **Agents** find it in `worktrees.mergeQueue` as `report` of the step, `{status, link: {name, url}}`, or of the check if that has no steps.

### When a check fails

1. **Only the failed tests, once more.** This needs a check command that says which tests failed and can run only those (below). Cake runs them on the same commit. If they pass, only the steps that had not run yet follow. If those pass too, the batch merges, and its history names the tests as unreliable.
2. **An agent takes over.** If they fail again, if another step failed, or if Cake cannot tell which tests failed, Cake starts a session and gives it the batch: the failed step and tests, the log of that step, the combined commit, and the changes of each session with its context size and prompt cache. The view, the history and `worktrees.mergeQueue` (`activity: repairing`) name that session. Cake checks nothing by itself meanwhile, neither the target alone nor parts of the batch. If the failure is already on the target branch, the batch [pauses](#when-the-target-branch-already-fails).
3. **A new failure gets a new session.** If the check of the repaired batch fails with another failure, Cake starts a new session. It is told briefly what the earlier ones repaired and why, and builds on the combined commit that has their repairs. If the same failure comes back, the same session goes on, because it knows what it tried. A failure is the same if it is in the same step and shares a failed test. If the output does not name all failed tests, the same step is enough. A run without a verdict, such as a crash or a timeout, also stays with the session. Several failures at once go to one session. If any of them comes back, that session goes on.

Only the newest session decides about the batch. Cake refuses the calls of an earlier one and closes it after its last turn, also while the batch runs. Its repair stays in the batch as a commit of its own, also if the target moves or other work leaves. If work that it [needs](#what-a-repair-needs) leaves, the repair does too. If a part of that work is still there, or if the repair does not fit any more, Cake tells the current session, which repairs again what is still needed. Results that a session asked for itself, such as from `worktrees.runMergeCommand`, go to that session.

The agent decides what is best for the batch. It can combine:

- `worktrees.runMergeCommand {sessions, command}` runs one command on the target alone (`[]`) or with some sessions of the batch. The result comes as a message and counts for no merge. Meanwhile the session has ended its turn and waits. The queue view, the session itself and `run` of that worker in `worktrees.mergeQueue` say what runs and since when. If nothing runs and nothing is due to wake the session, the view says that the repair agent is idle, and the worker has `idleSince`.
- **Fix it itself:** it commits the fix in its own worktree and passes that commit as `repair` to `worktrees.startMergeBatch`. Cake puts it on top of the batch, and of the repairs of earlier sessions, as a commit of its own.
- **Send it back:** `worktrees.requestCorrection` gives work back to its session with what failed. A session with a warm prompt cache is cheap to continue. The agent may make a session of its batch smaller first with `sessions.tool-prune`. That is the one use of it without a user's request; Cake refuses it for every other session, and once the batch has ended.
- **Reject it:** `worktrees.rejectMergeWork {sessionId, commit, reason}` takes work out of the batch for good. It shows as failed with the reason, and Project Chat gets that too. Branch, worktree and session are kept, and the session is not prompted. No batch takes it until its session declares readiness again.
- `worktrees.startMergeBatch {sessions, recheck, repair?}` goes on with everything that is still in the batch.
- `worktrees.stopMergeBatch {reason}` gives up, and with `targetRun` it [pauses the batch](#when-the-target-branch-already-fails).

**What runs again:** a result counts only for the exact commit it was made on. After a fix or without some work the commit is another one, so `recheck` lists every step of the check, also those that run at the same time: run it completely (`all`), run a command in its place (`part`), or rely on the result for an earlier commit of this batch on the same target (`keep`). `part` and `keep` need a reason, and only a step that passed can be kept. Steps that never ran run completely. After a repair, the agent runs all tests again by default, not only the ones that failed. It may keep a check that its repair cannot affect. The history shows each of these decisions. If the target moves, nothing counts any more: the complete check runs, or, if there was a repair, the agent decides again.

**Authority:** the start of the batch covers the agent's fix and the merge of that batch, whoever started it. The agent decides about nothing else, and its worktree merges only with that batch. Cake still checks, merges and resolves.

**If it fails:** when the agent gives up, ends with an error, is stopped or closed, or ends its turn without a decision, nothing more merges. The queue [stops](#when-the-queue-stops) with that reason. The user can stop the batch at any time, which also stops the agent.

**Its session closes with the batch:** Cake resolves it once the batch has ended, whether it merged, failed, was stopped or was cut off by a restart, and after the agent's last turn. A message that still waits in its paused queue, as after a usage limit, does not keep it open. While the batch runs, also while Cake checks the fix, the newest session stays open. An unmerged branch and a folder with uncommitted work [are kept](family-lifecycle.md#folders-of-resolved-sessions). The history and the notice of the stop still link the closed session. If the user reopens it, it stays open.

**What the check command can do:** Cake sets `CAKE_MERGE_CHECK_FAILURE` to the path of a file. A command that fails in tests writes to it what it needs to find them again, in any form. If it did, Cake runs the failed step again with `CAKE_MERGE_CHECK_RETRY=1` and the same file, and the step then has to run only those tests. If they pass, the next step follows, so tests of the step that had not run yet never do: a step has to run all its tests before it fails, or each suite is a step of its own. A command that writes no file gets no such retry, and every failure goes to the agent.

#### What a repair needs

A repair is only right together with the work that it was made for. For example, a test that follows a new required field fails without the session that adds the field. So the agent names those sessions in `repair.sessionIds`; without that, the repair needs every session that it was made with. If a later agent of the same batch then takes work out itself and goes on, such a repair stays, because that agent knows of it. Before each check, Cake looks at what is combined:

- **All of it is there, or has merged:** the repair applies, also if other work left.
- **Some of it left,** for example with a conflict, or is held: Cake leaves the repair out before anything runs, and nobody has to undo it.
- **It comes back:** the repair does too, in this batch if [somebody adds the work](#adding-work-to-the-running-batch), and otherwise in the next one.

If a session leaves after the current agent handed over its repair, Cake does not use that repair. The agent decides again on what is combined now.

#### The model of these sessions

The project's own choice counts first, then the one for all projects. With neither, they start on the default preset like any new session.

- **For all projects:** Settings → Models → Merge queue model, or `settings.update` with key `models.mergeQueue`. `{source: "default"}` clears it.
- **For one project:** Project settings → Merge queue → Agent model, or `mergeQueueModel` in `project.settings.update` and `projects.settings.update`. `null` returns to the setting for all projects. `project.settings.get` shows `null` while the project has no choice of its own.
- **Values:** `{source: "default"}`, `{source: "utility"}`, `{source: "preset", presetId}` or `{source: "model", model}`, on Pi or an [integration](models.md#use-an-integration).
- **From the next session on:** a session that already runs keeps its model, also when it gets the same failure again. In a batch with several projects, the project whose check failed decides.
- **Unavailable:** if the model, its integration or its preset is gone or off, Cake starts nothing and never takes another model. The queue [stops](#when-the-queue-stops) with "No agent could start", the reason and the setting to change. Restart it after that.

It does not apply to the sessions whose work merges, to a [merge manager](merge-manager.md), or to a session that somebody else starts to repair a stopped queue.

### Repairs of a batch that did not merge

A repair that an agent handed over is kept if its batch ends before it merges, for example because somebody stopped it, a later agent gave up, or Cake restarted. The next batch of that work takes it along by itself, whoever starts that batch, also with more work in it. The repair is a commit of its own on top of the combined work, and the complete check runs on all of it. A batch can take along the repairs of several earlier batches. A merge manager's batch takes none along; the manager [passes its own](merge-manager.md).

- **What has to be there:** all the work that the repair [needs](#what-a-repair-needs), except what has merged since. Work that joined the batch later does not count. Cake looks again before each check, so it also counts if work leaves after the batch began.
- **A newer commit** of that work is no obstacle. It is mostly the same work after a rebase or with a small fix. If the repair is not needed any more, it usually does not fit, and otherwise the complete check decides.
- **Other work of it is held, went back or was rejected:** the batch goes on without the repair. A part of the repair can be about the missing work, and a check that passes does not show that a change is still needed. The repair is kept, so it comes along once that work is back.
- **If it does not fit** on what is combined, the batch goes on without it.
- **If the check then fails,** the agent of the batch reads which earlier repairs are in the combined commit. For each one that is left out it gets the reason and the `git diff` command that shows it, so it can take what is still needed.
- **Where to see it:** the running batch and the history show each earlier repair and whether it is in the batch. `worktrees.mergeQueue` has `openRepair` on the batch that made it and `carriedRepairs` on the later one.

### Work that joins a running batch

After a failed check, the batch has to check again anyway. So before that check starts, Cake adds the work that is ready and waits. This is a calculation; no agent decides it. It happens only after the agent of the batch decided how the batch goes on. Cake never stops a running check for new work by itself.

- **When it pays:** if the complete check runs anyway, waiting work always joins, because nobody waits longer for that. If the agent kept steps or runs only parts of them, joining means that everything has to run, because a result counts only for its exact commit. Then work joins only if that shortens the average wait: sessions that wait × time that the check still needs > sessions in the batch × time that the agent's choice saves. Cake takes the times from the last checks that passed. If it does not know them, or if steps already passed on that exact commit, nothing joins.
- **At most twice for each batch,** because new work can bring a new failure, which delays everything in the batch.
- **What stays out:** held work, sessions that still work, work chosen for another batch or for Merge now, work of a project that has no other work in the batch, work of a project where no batch starts by itself, and work with [a repair from an earlier batch](#repairs-of-a-batch-that-did-not-merge), which only a new batch takes along. Nothing joins a merge manager's batch, or one that was started with chosen sessions.
- **Conflicts:** the work goes behind the sessions of the batch and under its repairs. If it conflicts with either, it waits for the next batch, and the running one goes on as before.
- **If it leaves again,** the rest goes on without a new decision of the agent.
- **In the view:** "Joined after a repair" stands beside the session, in the running batch and in the history. `worktrees.mergeQueue` has `joinedAt`.

#### Adding work to the running batch

The user can add waiting work to the batch that runs, all of it or a selection, with "Add all to current batch" or "Add 2 to current batch" under Next batch. If batches start automatically, this button comes first: without a selection it replaces "Check and merge all next", and with one that button stays beside it. If no batch starts by itself, or a merge manager starts them, the button is there in addition. A confirmation says how much checking time is lost, or that Cake does not know it.

- **What happens:** the batch goes on with its sessions, its agent and its repairs, and takes the work before it checks or merges again. A running check starts again. No result from before the work was added merges anything. It is one step, so no other batch can start in between.
- **During a repair:** the agent is not interrupted. The work joins once the agent has decided, and then the complete check runs. If the agent [pauses the batch](#when-the-target-branch-already-fails) instead, the work joins when the batch goes on.
- **What it may add to:** also a batch that was started with chosen sessions, and a merge manager's. It does not count as one of the two times that work joins by itself, and Cake does not compare what it costs. Not a merge manager's own repair of a batch, and nothing that already merges or stops.
- **What stays out:** held work, sessions that still work, and work for another branch. Work that conflicts with the batch or its repair stays out too. Cake tries that beside the running check, which goes on if nothing fits. All of it keeps its place for the next batch, and the queue says why.
- **Repairs of earlier batches:** what was [repaired for the added work](#repairs-of-a-batch-that-did-not-merge) comes along.
- **If something changed:** if the batch ended, stops or merges, or if a session declared another commit, nothing is added and the user sees why. If Cake quits before the batch took the work, the work waits in the queue and has to be added again.
- **In the view:** "Joins the current batch" until the batch has it, then "Added while the batch ran". `worktrees.mergeQueue` has `addedBy`.
- **Agents:** `worktrees.addToMergeBatch {batchId, sessions: [{sessionId, commit}]}`, for whoever [decides about the queue](#what-agents-can-do-with-the-queue). Do not stop a batch and start another one for this. It is refused if the batch has work of another project, and for work that the user chose for the next batch. The agent of a batch cannot use it.

### When the target branch already fails

A failure can come from the target branch itself, for example from work that merged on the [fast track](#fast-track). The agent of the batch gets a list of what merged since the last full check without one, and looks there first. It does not repair such a failure in the batch:

1. **It confirms the failure.** It runs what failed with `worktrees.runMergeCommand {sessions: [], command}`, on the target alone. Cake compares the result with the failed check and says whether it is the same failure: a failed test with the same name, or the same error if the check names no tests.
2. **It pauses the batch** with `worktrees.stopMergeBatch {targetRun, reason}`. Cake refuses that if the run passed, gave no result, ran on another commit of the target or failed in another way. So a failure of the batch does not wait for a repair that nobody can make.
3. **Cake wakes Project Chat** with the failed test, the error, what the agent found and the work that recently merged without a full check.
4. **Project Chat gets it repaired.** It sends the problem back to the session that caused it, or starts a new one, puts that session on the fast track, and names it with `worktrees.assignQueueRepair {sessionId}`. The user then sees who repairs it.
5. **The batch goes on by itself** once the target has a new commit and no named session still works on it. It is combined with the new target and checked completely. Do not restart it.

While a batch is paused, no batch takes work for that branch, also not work that joins later. Work for other branches goes on, and so does the fast track. The queue view and the session rows say Paused. The pause survives a restart of Cake.

- **While a named session is at it,** the waiting work has its next step, and its to-dos stay out of Needs attention. Link nothing to them. With nobody named, they move there once Project Chat was told and is idle.
- **If a named session ends without a repair,** because it does nothing for a minute or was closed, Cake wakes Project Chat again and says so. A session that waits for an answer of the user, or whose finished work is held or being merged, still counts as being at it.
- **If the repair waits in the queue** instead of being on the fast track, and its session is named, the next batch takes it along with the paused work.
- **If the failure was a fluke,** `worktrees.restartMergeQueue {}` or Start again in the view checks the work again at once.
- **If no batch starts by itself,** there is no fast track. The user merges the repair with Merge now, or asks Project Chat to. The paused batch then goes on if the user or Project Chat had started it. Nothing else starts.
- **Merge now** works on paused work as on any other.

### Merging now, without the complete check

By itself, Cake merges only what passed the full check. The user can choose Merge now instead, at any moment and whatever the state of the queue, in the merge queue view or by asking Project Chat.

- **The running batch:** during a check, while an agent repairs, or while Cake waits for its decision. The check and the agent stop. The batch merges as it was combined, with every repair that was handed over for it, also those of earlier repair sessions. A repair that the current session has not handed over is not included. If waiting work [joined](#work-that-joins-a-running-batch) that the confirmation did not show, nothing merges and Cake asks again, except for work that the user added.
- **Work that waits:** the selected sessions, or everything if none is selected. If a batch is running, they merge beside it, and that batch then combines and checks again on the new main.
- **One session of the running batch:** "Merge only this now…" in the menu of the session, or `sessions` in `worktrees.mergeNow`. It leaves the batch at once and merges beside it. Nobody has to hold it or stop the batch first; if it is held, the hold has to be confirmed as always. The batch stops its check, waits for that merge, and then combines and checks the rest on the new main. It keeps its repairs, and its agent does not have to decide again if they still fit. The merged session does not get them, and the confirmation says so. If Cake is just merging the batch, that merge ends first. If the session cannot merge, it waits for the next batch.
- **A stopped queue:** the same. What was [repaired in an earlier batch](#repairs-of-a-batch-that-did-not-merge) of that work and never merged comes along as one commit, also after a restart of Cake. That needs all sessions that it was made with and that still wait; otherwise the confirmation says that it is left out. If it does not fit any more, nothing merges, and choosing Merge now again merges without any repair. What was not chosen stays stopped.
- **Held work:** the confirmation shows each hold with its reason, and confirming overrides it. A hold that was not in the confirmation still counts. If the merge does not happen, the hold stays.

The user confirms once and sees which steps failed, with their failed tests, and which have not finished. After the merge the sessions resolve as after any batch. The history says that the user merged without the complete check, what had failed or not finished, and which holds were overridden.

Only the check and the confirmed holds are skipped. The rest stops the merge, and Cake says what is in the way:

| In the way                                                           | What helps                                                                                                                                                         |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A session is still working                                           | Wait until it is done, or stop it                                                                                                                                  |
| A session's worktree has uncommitted changes or a newer commit       | Commit or discard them, then the session declares readiness again                                                                                                  |
| A conflict with the target                                           | It goes back to its session, and the rest merges                                                                                                                   |
| Uncommitted files in the target checkout that the merge would change | Commit them or move them away. A batch waits for that. Work that merges beside a running batch goes back to waiting, and the view says why; choose Merge now again |
| An interrupted merge                                                 | Resolve what the queue names. Nothing else merges before                                                                                                           |

If the target moved since the batch was combined, nothing merges yet. The confirmation names the old and the new commit, and the user decides again. If it moves after that, the batch waits until the user confirms again or stops it. If Cake closes before the merge, the work waits in the queue again.

`worktrees.mergeNow {batchId, joinedSessionIds?}` or `{sessions, heldSessionIds?}` is the same for the session that [decides about the queue](#what-agents-can-do-with-the-queue), and only for a user who asks it for exactly that. It is refused if the batch also has work of another project, and for a merge manager's own work. Batch agents and workers cannot use it.

### Work that the user adds

"Add to merge queue" is beside Merge in a session with a Cake worktree. My sessions always have it while the project's queue is on, delegated sessions only while Auto-merge is off. Agents have no command for it.

- **What it needs:** committed work, no uncommitted files and an idle session. The agent does not have to declare readiness, because the queue checks the work like any other.
- **While it waits:** the session shows its place in the queue and "Take out of queue". It follows the same start setting, holds and order as other work. New input to the session, or a change in its worktree, takes it out too. Merging it directly is still possible and takes it out.
- **When it cannot merge:** a conflict, a failed check or a note from whoever decides for the queue ends the attempt. The session shows the reason to the user. Its agent is not prompted, unless the user himself sends the work back with a note. After a fix, the user adds it again.
- **After the merge:** one of My sessions stays open with its worktree, and later commits can be added again. A delegated session is resolved as usual, and its delegator gets the outcome.

### When batches start

This is a setting of the queue, in the merge queue view and in Project settings. Auto-merge does not change it, and it does not change Auto-merge. It applies to all work in the queue, also to what the user added.

- **Automatically:** a free queue starts a checked batch as soon as it has ready work and no other session is working toward it. If there is a merge manager, that session decides instead.
- **When I start it:** no batch starts by itself. Work waits until the user starts one, or asks Project Chat or the merge manager to. An agent starts a batch, adds to one or sets Automatically then only when the user asks for it, once or as a standing rule. Cake does not enforce that. Reviewing, holding and sending back need no request.

If other sessions could still join this queue, Cake waits only until the first of these happens:

- The last such session stops working, even if it has nothing to merge.
- `mergeBatchTriggerSessions` sessions are ready (default 5, 0 turns this trigger off). The batch takes **all** ready work, even if more than that joined during a running batch.
- `mergeBatchMinutes` have passed since the oldest ready session joined (default 15). Later arrivals never reset the wait.

Cake counts working delegated sessions in their own managed worktrees whose work would join by itself, across projects sharing this repository and automatic queue. It excludes sessions already ready, idle or waiting for input, research and side chats, holds, work on the fast track and work for another queue. Work from a stopped batch can go along with a new batch but cannot start one or count toward the trigger.

When a batch ends, Cake checks these conditions again immediately. Changes to the two settings apply to work already waiting. Projects sharing a queue use the earliest applicable limit. The user's start, [Merge now](#merging-now-without-the-complete-check), `worktrees.startMergeBatch` and `worktrees.restartMergeQueue` do not wait for these conditions.

`nextBatch` in `worktrees.mergeQueue` and the queue view say what the queue waits for, how much work is ready and when it will start at the latest.

When batches start affects new batches only. A running one goes on; Stop ends it. After a change to Automatically the timer counts from when the work joined, so a batch whose time is over starts at once. Projects that share a queue have their own setting.

With Auto-merge off, a batch starts by itself only for work that the user added. Other work can still be in the queue because it joined before Auto-merge was switched off. It keeps its place until the user starts it or takes it out.

`project.settings.get` returns it as `mergeBatchStart`. `worktrees.setMergeBatchStart {start}` sets it: `manual` is When I start it, which pauses the queue, and `automatic` lets it go on. Use it when the user asks for it. `worktrees.mergeQueue` has `autoMergeEnabled`, which only the user can change.

### When the queue stops

A stop is not a [pause](#when-the-target-branch-already-fails), after which the batch goes on by itself. Cake wakes Project Chat once for each stop that needs somebody: a batch whose agent failed or gave up, a check without a verdict, a batch that waits for files or a branch in the target checkout, an unfinished merge, a missing check command, or a merge manager that is gone. The user reads the notice too, so it says in plain words why the queue stopped, how that happened, what it means for the work and what happens next. `instructions` has the session IDs, also the one of the batch's closed agent, and what you can do, `output` the end of the raw output with the log path. The view and `worktrees.mergeQueue` give the same facts. The notice comes with Project Chat's next batch of updates. If the stop ends before that, the notice is dropped. A check that the user or an agent stopped is no such stop.

After a stop, the waiting sessions have no next step until Project Chat gets the queue going or names a working session with `worktrees.assignQueueRepair {sessionId}`. Without either, their to-dos move to Needs attention. The command accepts a session if a check or its batch failed, not if the queue waits for something else, such as files in the target checkout. Do not link the repair to the to-dos of the waiting work: a session belongs to one to-do.

`worktrees.restartMergeQueue {}` starts the stopped work again at once, with the same checks as before. Only Project Chat has it, for its own project. Remove the cause first. If the check failed by chance, crashed or ran out of time, it can be called at once. With When I start it, call it when the user asks to go on; it then starts only the stopped work. It is refused in a project with a merge manager, and when no batch has stopped. If the queue then stops again, Cake wakes Project Chat again, also for the same reason.

If a check fails and the Mac slept while it ran, the failure says nothing about the work, because tests time out during a sleep. The batch keeps its place and runs the same check again once the Mac is awake, as often as that happens. It blames no session, and nobody has to start it again. No check starts while the Mac sleeps, also after a restart of Cake: with the lid closed the Mac wakes for seconds at a time, which does not count as awake. Meanwhile `worktrees.mergeQueue` has `activity: "asleep"`, and the view says "Waiting for the Mac to wake up". A Mac that only turned its display off is awake. A check that passes counts, also after a sleep, and time asleep does not count toward the time limit. Setting the clock forward during a check looks like a sleep.

A running check goes on when Cake quits, crashes, restarts or updates, and its time limit still ends it. When Cake opens again, the batch continues: it waits for the check or takes the result that came meanwhile, and repeats no finished check. A check without a certain result runs again, for example after the computer restarted. If the failed tests were running for the second time, that goes on too. A batch that already had [an agent](#when-a-check-fails) does not go on: its check ends, the history shows it as Interrupted, and its work is checked again from the start, [with the repairs that were handed over](#repairs-of-a-batch-that-did-not-merge). Stopping the batch also stops a check from before the restart. If the queue says "An earlier check may still run", Cake cannot tell whether processes belong to that check. It leaves them alone and goes on once they have ended. The problem text has the command that shows them. While Cake is closed, nothing keeps the Mac awake.

A stopped batch also starts again when the user starts it in the merge queue, or when [work that joined later](#when-batches-start) starts a batch. After a restart of Cake it is waiting work like any other. So a repair that joins the queue is checked together with the work that waits for it.

### The merge queue view

Merge queue in Sessions opens the queue in place of Project Chat. The row shows how many sessions are ready, held or still working. If no batch starts by itself, a second line says why: the reason for a hold, that it waits for the user to start one or for the merge manager, or what stopped or paused the queue. Under it are the sessions that the queue started or that repair it, and work that somebody sent back with a correction, for example after a failed check. Each shows its task and is not listed again under Delegated. A session that only has to rebase, because of a conflict or changes in a merge commit, stays under Delegated and shows that task there.

The view shows the running batch with each step of its check and its time, also of several steps that run at the same time, the agents that repair it and what each repaired, the sessions that wait for the next batch, delegated sessions that are still at work, problems with the failed tests and the session that repairs them. History has past batches and what merged on the fast track. There the user can start a batch with everything or with selected sessions, [add them to the running one](#adding-work-to-the-running-batch), hold, release or send back sessions, stop a check, [merge now](#merging-now-without-the-complete-check) without waiting for it, and choose when batches start. A click on a step, in the running batch or a past one, opens its log: how it ended and how long it took, on which commit, its error, the path of the log, and all of its output, live while it runs. A step that has not started, did not run or kept an earlier result says so there. Each session is a link to its conversation, and Merge queue in the path above that conversation leads back.

Merging with worktrees.merge or the Merge button does not go through the queue. The next agent of a batch sees such merges in its list of unchecked work.

### Fast track

Each delegated session merges either through the queue, which is the default, or on the fast track. On the fast track it merges as soon as it is ready, also while the queue is stopped or paused. It still runs the checks for its own change. Only the full check together with everyone else's work is skipped.

A lightning icon marks such a session in every session list and in the merge queue view. The merge history marks what merged that way.

**Who can choose it:**

- **The user:** Fast Track in the session's menu, on or off at any time until it merges. If the work is finished and nothing holds it, Cake asks first, because it then merges at once.
- **Project Chat:** `fastTrack: true` on `sessions.create`, or `sessions.set-fast-track {sessionId, enabled}` later. Only when the user asks for it, when the user has a standing rule for that kind of work, such as repairs of the queue or of the target branch, or for the repair that a [paused batch](#when-the-target-branch-already-fails) waits for.
- **Nobody else:** a session cannot choose it for itself or for another one.

**What it does:**

- **Merging:** the worker declares readiness as usual, also without `validationPassed`. Cake then merges and resolves the session at once, like in a project without a queue, with the same Git checks, conflict handling and outcome.
- **Work that is already in the queue** leaves it and merges. If it is in a running batch, it leaves that too, unless the target is just moving: then that merge finishes first. The batch goes on without it.
- **A running batch** notices that the target moved. It combines its work again on the new target and checks that before it merges.
- **Holds win:** under a [landing hold](#landing-holds) or a hold in the queue, the work keeps its place in the queue, and merges on the fast track once it is released.
- **The user's settings win:** it does not apply to work that the user added to the queue, and is not available in a project with a merge manager, with [When I start it](#when-batches-start), with Auto-merge off, or that merges outside Cake. With When I start it, `sessions.set-fast-track` is refused, as the menu does not offer it. When the user asks for such work, start it with `worktrees.startMergeBatch`, or merge it with `worktrees.mergeNow`. If the user changes to one of these later, the choice has no effect until that ends. Until then the work waits in the queue, or in a project that merges outside Cake, merges there.
- **Limits:** it cannot change while Cake is landing the work. It survives a restart. Taking it off puts work that has not started to merge under the queue again.
- **Reading it:** the merge column of `sessions.list projection:workflow` says `fast-track`. `worktrees.mergeQueue` has `fastTrack` on such work, and `fastTracked` lists what merged that way lately. The result of `worktrees.reportReadiness` has `fastTrack`.

After such a repair merged, a stopped queue still waits for `worktrees.restartMergeQueue {}`. A paused batch goes on by itself.

[Merge now](#merging-now-without-the-complete-check) is something else: the user merges a whole batch or waiting work without waiting for the rest of its check.

### What agents can do with the queue

`worktrees.mergeQueue {}` returns what the queue does now, all of its work with full commit IDs, and the running batch, or else the last one, with its last check. `{history: true}` lists the last 10 batches in short, and `{batchId}` returns all of one batch, with every check. Project Chat can always read it. The commands beside it do what the user can do in the view, with the same checks. Project Chat can use them while the project has no [merge manager](merge-manager.md), and otherwise only the merge manager can.

| In the view or Project settings                                                                              | Command                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Start batches: Automatically or When I start it                                                              | `worktrees.setMergeBatchStart`                                                                                                        |
| Merge queue on or off, maximum wait, sessions to start early, time limit, agent model, command after merging | `project.settings.update`                                                                                                             |
| Check and merge all or the selection                                                                         | `worktrees.startMergeBatch` with the sessions. While a batch runs, it chooses the next one, and calling it again replaces that choice |
| Start again after a stop                                                                                     | `worktrees.restartMergeQueue` for Project Chat, `worktrees.startMergeBatch` for a merge manager                                       |
| Add to current batch                                                                                         | `worktrees.addToMergeBatch`                                                                                                           |
| Hold and Release                                                                                             | `worktrees.holdMergeWork`; Project Chat releases its own landing hold with `sessions.set-landing-hold`                                |
| Request changes                                                                                              | `worktrees.requestCorrection`                                                                                                         |
| Stop                                                                                                         | `worktrees.stopMergeBatch`                                                                                                            |
| Merge now                                                                                                    | [`worktrees.mergeNow`](#merging-now-without-the-complete-check), only when the user asks for it                                       |
| Fast Track in a session's menu                                                                               | `sessions.set-fast-track`, Project Chat only                                                                                          |

Only the user can do the rest:

- Switch Auto-merge, [add a session's work to the queue](#work-that-the-user-adds) and take it out again.
- Choose the merge manager, and change the check command while there is one.
- Add to, stop or merge now a batch that also has work of another project on the same repository.
- Replace what the user chose for the next batch.
- Send the same commit back a second time. Project Chat is refused, so that it does not send work around in circles; `sessions.send` still reaches the session.
- Release a landing hold of Project Chat in a project with a merge manager. The merge manager asks Project Chat to do it.

After a stop, give a session the repair and name it with `worktrees.assignQueueRepair {sessionId}`. The user then sees who repairs what, and while that session works, the waiting work has its next step. Cake takes the task from the failed check. The repair joins the queue like other work, or merges on the [fast track](#fast-track) if the user wants that for repairs. For a paused batch, always put the repair on the fast track.
