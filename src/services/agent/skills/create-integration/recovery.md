# Admission and restart

Use input.turnId as the native idempotency key scoped to the session. Store admission before reporting success. Repeated IDs must not start work twice. If an acknowledgment is lost, query native state; lack of evidence is not permission to replay. Expose session.receipt and history.receipt where supported: pending, consumed or canceled, or undefined if unknown. Consumed proves admission, not a successful answer.

On reconnect, report native messages and activeTurnIds. Include the original turnId on final assistant messages. If implementing recover(inputs, paused), reconcile against native receipts first and keep stopped inputs paused. Never resume a deliberately aborted operation. Don't keep a second Cake transcript or log credentials.

[scripted.ts](scripted.ts) is a deterministic offline fixture. Set CAKE_SCRIPTED_DIRECTORY to a disposable existing directory before running it. It logs calls and stores per-session data there. "Hold this turn" stalls after partial output; close, reopen and stop it. Test repeat submission, removal/reinstall and lost connections. Its synchronous fixture files and diagnostic logs are not production storage.
