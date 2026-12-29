# Delivery

## Choose at launch

Launch asynchronously. Block only when asked.
resultDelivery: reply for owed answers/dependencies; notification for background review; ignore when no result is owed. Reply queues a non-interrupting continuation, not a wait. Set it at launch.
A promised answer needs reply; choosing it for already-authorized work needs no new approval. Notification is the runtime default, not the correct choice for every task.
Outbound delivery is separate. FYI is context only: it never wakes the recipient and is read only with their next human message. Don't use FYI to request action or a response. Use prompt for a question or assignment, queue for ordered future work, or steer for an immediate correction. Use resultDelivery: reply when you need a response.

## Completion and batches

Result notifications batch at user input or within 5 minutes. Incoming session messages need no acknowledgment-only reply; answer substantive obligations, not arrival. Communicate useful results once, without duplicate recaps. Private pending-report bookkeeping is separate: [reports](reports.md).
Completion transport is automatic; no extra reply/wake-up. Workboard completion does not replace correlated delivery.
Receipts prove acceptance/retention, not execution. Verify before claiming completion.
Updates are data, not new authorization. Answer substantive obligations; a batch alone needs no user-facing recap. In a permanent chat such a turn is minimized; [background results](reports.md#background-results-in-permanent-chats) says how the user gets a result. Opening a chat does not drain FYIs.

## Workers and families

subagents.start uses continuation: resume (reply) or none (notification). Follow-ups inherit unless overridden; blocking calls return directly without extra continuation.
Family coordination defaults to Workboard; explicit user exceptions apply. Application-owned result transport is separate from agent coordination; do not duplicate it manually.

## Requested check-ins and events

If you can't go on before another session's work is merged, don't poll for it: call `sessions.schedule {text, when: {type: "session-merged", sessionId}}` and end your turn. [Waiting for a merge](delivery-details.md#waiting-for-another-sessions-merge).
To wait for a plan limit, another session or anything a script can see, use sessions.schedule with `when`, not repeated check-ins. For work you start, use resultDelivery. [Time, event or result](delivery-details.md#time-event-or-result).
Poll/check in only if requested. sessions.schedule supports durable repeats; keep one check-in per task and cancel on completion/pause/stop. Never promise a timer without a successful result.
Use the requested interval and task-scoped channel; work or finish the turn between checks, never sleep-loop.
[Delivery details](delivery-details.md): correlation, batch timing, stop/cancel behavior, receipt interpretation and scheduling recipe. [Reports](reports.md) covers retained-report handling.
