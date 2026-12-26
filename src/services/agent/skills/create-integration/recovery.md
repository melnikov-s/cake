# Admission and restart

Use input.turnId as the native idempotency key scoped to the session. Store admission before reporting success. Repeated IDs must not start work twice, except for an input that you settled with [`read: false`](queue.md): forget it, because Cake submits it again with the same ID. If an acknowledgment is lost, query native state; lack of evidence is not permission to replay. Expose session.receipt and history.receipt where supported: pending, consumed or canceled, or undefined if unknown. Consumed proves admission, not a successful answer.

## Project Session restart

After a Cake backend restart, Cake reconnects each ordinary Project Session that still owes work. It never needs `history` to do so. Private workers and automations are restored by their own workflows.

- **With `capabilities.recover: true` and a `recover` method**, Cake saves each input (text, turnId, delivery, attachments) in its local restart journal before calling submit. It removes the input when the turn settles, is withdrawn or is rejected. On restart Cake reopens the session and calls `recover(inputs, paused)` once with the inputs that never settled. `paused` is true when the user stopped the session before the restart. Cake has already skipped inputs whose receipt is canceled and accepted turns it settled from your snapshot on reopen. Check each remaining receipt: admit unknown IDs, resume consumed ones that are no longer running, start nothing twice, and emit one settlement for each input.
- **Without `recover`**, Cake keeps only the IDs of accepted turns. On restart it reopens sessions with unsettled accepted turns. It settles a turn when its receipt is canceled, or consumed with a final reply carrying its turnId, and keeps the session open until you settle the rest. It never resubmits. This suits cloud agents that keep working while Cake is down.

For example, Cake saves "Fix the build" as turn `t1` and your agent accepts it. Cake restarts while `t1` runs. With `recover`, your session receives `recover([t1], false)`: its receipt says consumed, so continue or report the existing run rather than starting a new one. Without `recover`, Cake reopens the session and waits for your `t1` settlement.

On reconnect, report native messages and activeTurnIds. Include the original turnId on final assistant messages. If implementing recover(inputs, paused), reconcile against native receipts first and keep stopped inputs paused. Never resume a deliberately aborted operation. Don't keep a second Cake transcript or log credentials.

[scripted.ts](scripted.ts) is a deterministic offline fixture. Set CAKE_SCRIPTED_DIRECTORY to a disposable existing directory before running it. It logs calls and stores per-session data there. "Hold this turn" stalls after partial output; close, reopen and stop it. Test repeat submission, removal/reinstall and lost connections. Its synchronous fixture files and diagnostic logs are not production storage.
