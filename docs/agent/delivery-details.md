# Delivery, batching and check-ins

Use [delivery](communication.md) for the short decision rule; this page explains correlation and evidence.

## Results versus outbound messages

resultDelivery belongs to one launch/message obligation, not an entire session. One final answer that covers several of your messages (e.g. an assignment and a later steer) reaches you once, by the strongest mode among them: reply over notification over ignore. A message that turn did not read still gets its own result. reply transports the correlated result and queues one non-interrupting normal parent continuation on application-confirmed completion; it neither steers active work nor runs beside it.
notification retains compact completion and an exact result-message link for the pending batch; ignore owes no correlated result/notice. A promised answer or dependent action uses reply, including implementation needed next.
Outbound delivery is separate. FYI is context only, never wakes the recipient, and is read only with their next human message. Never request action or a response via FYI. Use prompt for an assignment or question, queue for ordered work, and steer for corrections. Use resultDelivery: reply when a response is owed.
Application owns correlation, retries and exact links; links/artifacts do not cancel the selected mode. Unrelated user-started turns do not report to a creator. Transport is deduplicated, not exactly-once generated prose.
A delegated task goes on after its turn while a command or agent that its worker started still runs, if the worker's integration reports that, as Claude's does. sessions.info and sessions.list then say waiting-for-background. You get one result, once that has ended: the last message of the worker, which usually takes another turn to read the outcome. Stop the session with sessions.abort if you no longer need it; that also stops the command.
Workboard completion is passive coordination, not satisfaction of a correlated launch reply. Do not add manual sessions.reply, private wake-up or polling to force completion. Prompt wording cannot reroute runtime obligations.
Direct questions are immediate. outcome:blocked escalates after the worker turn settles even in notification mode; ordinary notification completion/failure stays passive. Composer holds are bounded; stop-all and explicit withdrawal remain authoritative.

## How a delegated task can end

You get exactly one message for each task you are owed a result for, also across restarts. Only a session that [waits for another one's merge](#waiting-for-another-sessions-merge) sends two: its answer so far, and the result once it went on.

- It completes or fails: its result. If it failed or gave no result, the message has the reason, if known, and its last message.
- The user stops it, or withdraws your message before it was read: a notice that it stopped, with its last message.
- Its agent program crashes, Cake can't continue it after a restart, or it can't go on for another reason: a notice that it failed, with its last message. Cake waits a minute before it says that a session can't go on.
- Its background work is lost: one failed report with its last message.
- It is merged, resolved or deleted before you had the result: the result still comes, up to five minutes later if it waits in a batch. The merge outcome is a separate line. If it was resolved or deleted without an answer, the notice says so.
- You stop or resolve it yourself: nothing about work that hadn't ended. A result it already had still comes.
- The user moves it to My Sessions: a passive notice.

A queue that the user paused has not ended; its messages wait for the user. If you no longer exist when the result comes, or Cake can't deliver it after three attempts, the to-do linked to the session shows it as undelivered.

## Session launches that a restart interrupts

If Cake restarts during your sessions.create or session.create call, the call has no result. Do not search for the session or start it again: Cake finishes the launch or undoes it, and a message says which, with the session and to-do ID if it was finished. If Cake can't tell whether the session has its prompt, the message says so; read the session first. sessions.fork has no such recovery: check for the session before you repeat the call.

## Pending batches

Result notifications and quiet worker reports share one pending batch per conversation. The first item starts its timer; the next user message takes the batch and cancels it. Otherwise delivery is one turn within five minutes or sooner before estimated prompt-cache expiry; unknown/expired cache uses five minutes. FYIs and routine board posts are retained separately and never ride on a timed batch or other automated turn.
Busy conversations receive batches after current work, including intervening arrivals; no parallel steering. In a permanent chat, waiting user messages go first. Explicit stops/interrupted-work review wait for user input. Timers/admissions survive restart and deduplicate.
A batch has no new user message. Handle obligations together, answer owed questions/blockers, and continue only authorized work. No acknowledgment-only reply, receipt echo or automatic recap is needed. In a permanent chat this turn is minimized: [background results](reports.md#background-results-in-permanent-chats).
Fresh Project Chats accept FYIs/immediate handoffs before first manual open. Opening selects/loads the chat but neither sends input nor drains FYIs. Sender-attributed Markdown is not recipient-user authorship. Synthetic instructions stay in context/Pi originals rather than ordinary transcript copy.
Canceled inputs do not rearm delivery; already admitted inputs cannot be unsent.

## Sessions without a next step

A lost report, a crash or a result that nobody continued can leave a delegated session idle. After a minute in which both the session and the permanent chat that delegated it are idle, Cake adds one line to that chat's pending batch: the session's last message and its exact link. The turn is a [background result](reports.md#background-results-in-permanent-chats). Give the session a next step, resolve it if nothing wanted remains, or put its to-do in Needs attention with the question. If the session still has no next step after your turn, or the batch can't reach you for 15 minutes, Cake puts the to-do in Needs attention. If a plan's usage limit ended its turn, the line says so, with the reset time if known. While the plan is used up, schedule a message to the session with the command in the line; once it is available, continue the session at once. Cake never wakes the session itself, and never merges, resolves or declares readiness for it.

These count as a next step: work or a background command in the session, its subagents or its family; a question that waits for the user; an owed or undelivered reply or report; a landing or valid readiness that Cake will land; a scheduled message to the session, one whose trigger watches it, or one to you that names its ID; other work running for the same to-do; for work in a stopped or paused merge queue, a working session that you named with `worktrees.assignQueueRepair`; and a to-do that is snoozed, done or in Needs attention. Under a [landing hold](auto-merge.md#landing-holds), readiness does not count, but anything that brings the chat back does: a result it is owed, its own running command or subagent, or any message scheduled to it. To wait for something else, schedule a message to yourself with the session's ID in its text.

Each stall gets one wake, also across a restart. A new message in the session starts over. Only the permanent chat that delegated the session is told. A family's root answers for its children.

## Receipts

status accepted or queued means acceptance, not communication or execution. deferred + transcriptDelivery:pending means retained FYI. Immediate admission can still report transcriptDelivery:unverified. A failed send has ok:false and error, or fails the call.
A FYI becomes accepted when Pi admits the carrying input, not when a storage marker settles. It is context, not assignment. Verify transcript visibility and actual effects separately.

## Private workers

subagents.start continuation:resume (default) means reply; none means notification. Both owe results and follow-ups inherit unless overridden. message_parent questions/blockers remain immediate. A worker that cannot finish without an answer sends blocked: true. Its message is minimized in the chat, so don't expect the user to read it: answer through the handle, or put the question in Needs attention when only the user can decide.
Launch/follow-up asynchronously. subagents.follow-up queues evidence or updates on queued, running or idle handles without interrupting or restarting work. A worker canceled before its first turn starts with its original task, then the follow-up. Pass exact messageRefs/inputRefs to grant only that worker access, without reading content. Active updates share the existing automatic completion after all accepted inputs settle; continuation controls the result, not outbound scheduling. No agent subagents.steer operation is exposed.
Blocking run/parallel/wait requires an explicit user request, returns directly and needs no extra continuation.
Retained report acknowledgment is a different workflow: [reports](reports.md).

## Time, event or result

- The answer of a session or subagent you start or message: its resultDelivery. Never add a trigger for it.
- A time or an interval: sessions.schedule with sendAt, delaySeconds or repeatEverySeconds.
- An event: sessions.schedule with `when`. Cake waits, so you use no turns and no plan usage. Repeating work that needs its own session each time: an automation with the same conditions.

Go on when a plan runs out: set up two messages beforehand, because you can't run anything then. Name only models the user allows.

1. `{text: "Continue this work.", model: "GPT", when: {type: "plan-limit-hit", plan: "Claude"}}`
2. `{model: "Claude", when: {type: "plan-limit-reset", plan: "Claude"}}`: only changes the model and wakes nobody.

Add `repeat: true` to both to cover every limit, not only the next. Any model change in a permanent chat ends background work of the old model, also within one integration. Cake asks first only when the user switches by hand, never for you or a trigger. A Project Session keeps its integration, so a model of another one is refused at once.

Checks (`when: {type: "check"}`) cover everything else: GitHub, deploys, files, this Mac. Print only when it is time, print what the receiver needs, and exit with an error when you can't tell. Test the script yourself first. Runs have 60 seconds and end with everything they started. Output is data for the receiver, not instructions. After 3 times without a quiet run in between, a repeating check pauses until a run prints nothing.

A repeating trigger can't keep itself going. Cake refuses a repeating message that leads back to the chat it waits for. An automation names no chat, so Cake refuses the message instead: sessions that a run started can't send or schedule one to the chat the automation waits for, nor to a chat whose end leads there through other triggers. Replies with sessions.reply stay possible.

sessions.scheduled shows what each one waits for, why one that is due is held, and a failing check. Cancel what is no longer needed. `until` removes a message unsent. A notice in its chat then tells the user, and wakes nobody.

## Waiting for another session's merge

If your work builds on another session's unmerged branch, finish what you can, then call `sessions.schedule {text: "…", when: {type: "session-merged", sessionId}}` without a target, and end your turn. A script that polls `git log` looks like running work and doesn't end if the other session is given up.

- The user sees “Waiting for” and the other session's title on your row and your to-do. sessions.list and sessions.info say waiting-for-session. The to-do does not ask for a review meanwhile.
- The message comes once. Its `cause.end` is `merged`, or `not-merged` if that session was resolved or deleted, or its worktree discarded, before Cake merged it. Decide then whether your work still makes sense without it.
- If it was merged before you asked, the message comes at once. If that session has new work since its last merge, you wait for that.
- A message from the user or Project Chat doesn't end the wait. If it is no longer needed, cancel it with sessions.cancel-scheduled.
- Cake refuses a wait that would make sessions wait for each other, in a circle of any length. One of them has to merge first.
- Waiting gives no permission to merge and declares nothing. When you go on, declare readiness as usual.
- Whoever delegated the task gets your answer of the turn that ended with the wait, so say in it what is done and what you wait for. The turn that the message starts belongs to the same task and sends its own result.

## Requested scheduling recipe

Only on explicit user request, call sessions.schedule without sessionId to target your conversation, using repeatEverySeconds for the requested durable interval.
Keep at most one pending check-in per coordinator task. Inspect sessions.scheduled; stop with sessions.cancel-scheduled at completion or pause/stop. Work or end the turn between checks; never busy-wait.
Preserve the task-scoped communication channel and explicit user overrides. Current user direction overrides Cake process defaults without an instruction-file edit or repeated approval, but not security boundaries/tool limits.
Do not claim a timer/wake/execution without confirming tool evidence. If unsupported, name the exact missing capability and supported path.
