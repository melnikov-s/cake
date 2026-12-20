# Native history and events

Return immutable snapshots with ordered messages (stable id, role, text, optional turnId), streaming, and activeTurnIds while executing. Preserve the same assistant message ID as text grows. Set the assistant turnId to its input. Publish via request.emit({ type: "snapshot", snapshot }) or implement observe("updates", signal) as an async iterable, not both for the same change. Subscribe before reading initial state to avoid gaps. Cancel subscriptions when closed. Report a lost feed with disconnected and a safe message, not a fake completion.

Cake renders standard messages and queue rows; no Pi transcript or presentation payload is required. Keep authoritative history in the native service. Reopen from nativeRef; never split IDs or interpret opaque references as filesystem paths. Fetch only requested pages. Implement integration.history.inspect for cold preview without opening a live client and session.history(cursor) for pagination when applicable. Avoid loading transcript bodies during metadata discovery. A true fork needs a new native reference and an exact source message; don't simulate branching by rewriting text.

Test with a delayed stream: two snapshots of one growing reply, then a final non-streaming snapshot, settlement, close and reopen. Check ordering, no duplicates and isolation between two sessions.
