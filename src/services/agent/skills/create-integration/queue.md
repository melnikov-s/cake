# Queue and steering

[queued.ts](queued.ts) is an in-memory control fixture with a synthetic busy session, not a persistent agent. It demonstrates editing and promotion. Do not install it as a real provider.

Declare queue only when the integration owns pending inputs. Return queue.list() rows as original IntegrationInput values with stable turnId, text, delivery and attachments. Keep unconsumed rows out of transcript messages. Implement remove(turnId), emit an aborted settlement for withdrawal, and notify Cake with a snapshot after autonomous changes.

Declare steer for a new submit with delivery "steer"; follow-up uses delivery "follow-up". Cake sends input typed while your session is busy as "follow-up", but programmatic sends can still submit a busy "prompt": queue it in arrival order as a "follow-up" row rather than running it concurrently. A "prompt" with metadata.resumeQueue true while paused clears queuePaused and runs ahead of held inputs. Promoting an existing input is queue.steer(turnId), not another submit. Optional controls come from actual edit(turnId,text), move(turnId,beforeTurnId?), pause(boolean), steer and sendNow methods. Move within the same lane; an omitted destination appends. Return queuePaused in snapshots. Keep the same IDs across edits, pauses, reorders and reconnects. Test stop with queued work and explicit resume; never run a canceled input.
