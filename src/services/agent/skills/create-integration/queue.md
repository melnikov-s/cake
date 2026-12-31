# Queue and steering

**Host-managed queue (recommended for single-turn agents).** Declare `capabilities: { queue: true }` (and optionally `steer: true` / `recover: true`) and **omit `session.queue`**. Cake automatically wraps your session with its standard queue: single-turn serialization, edit, move, remove, pause/resume, `sendNow`, mid-turn `steer`, cross-session immediate failure, queued `/toolprune` (if `pruneTools` is present), and queued-turn restart recovery. Your `submit()` only handles one active turn at a time (plus `{ delivery: "steer" }` while active if `capabilities.steer` is true).

**Report whether steering was read.** A turn can end before the agent reads a steering message: after a stop or crash, or because the message came during its last words. Settle each input, also a `complete` one, of that turn with `read`, so that Cake neither loses the message nor sends it twice:

```ts
emit({ type: "settled", turnId, outcome: "aborted", read: agentRead.has(turnId) });
```

- `read: false`: after `complete`, Cake sends the message right away as the next turn, ahead of the queue. After `aborted` or `failed`, it waits in the queue and goes out ahead of the user's next one. Cake submits it again with the same `turnId`, so forget it: leave it out of snapshots, and return `undefined` from `receipt`.
- `read: true`: it stays in the conversation and is never sent again.
- Without `read`, a `complete` input counts as read, so a message that came too late is lost. After `aborted` or `failed`, Cake can't tell. It keeps the message waiting, tells the user that the agent may have read it, and submits it again with a new `turnId`. Guess neither value; leave it out if you don't know.

Returned messages arrive one at a time, as turns with the delivery "follow-up".

**Stop after the current step (optional).** Implement `stopAfterStep(stop)` only if your agent can end a turn after all tool calls of a step have finished and before it asks the model again. Report `stopsAfterStep` (`false`, or `true` once asked for) in snapshots while such a run is active, and settle its turn with `stoppedAfterStep: true`: `aborted` if the request ended it, `complete` if it finished first. Never end a tool for it, and forget the request when the run ends. Cake offers the choice only while the snapshot has the field.

**Agent-owned queue (only when your backend holds pending inputs itself).** [queued.ts](queued.ts) is an in-memory control fixture with a synthetic busy session, not a persistent agent. It demonstrates editing and promotion. Do not install it as a real provider.

When returning `session.queue`, return `queue.list()` rows as original `IntegrationInput` values with stable `turnId`, `text`, `delivery` and `attachments`. Keep unconsumed rows out of transcript messages. Implement `remove(turnId)`, emit an aborted settlement for withdrawal, and notify Cake with a snapshot after autonomous changes.

Declare steer for a new submit with delivery "steer"; follow-up uses delivery "follow-up". Cake sends input typed while your session is busy as "follow-up", but programmatic sends can still submit a busy "prompt": queue it in arrival order as a "follow-up" row rather than running it concurrently. A "prompt" with metadata.skipPausedQueue true comes from the user and is not held by a paused queue: steer with it if you can, or run it ahead of the held inputs. Leave queuePaused and the held inputs as they are. End the pause when the last held input is gone. Promoting an existing input is queue.steer(turnId), not another submit. Optional controls come from actual edit(turnId,text), move(turnId,beforeTurnId?), pause(boolean), steer and sendNow methods. Move within the same lane; an omitted destination appends. Return queuePaused in snapshots. Keep the same IDs across edits, pauses, reorders and reconnects. Keep steering that the agent hadn't read when it stopped in `list()` with delivery "steer", and run it ahead of the user's next prompt; Cake ignores `read` when you own the queue. Test stop with queued work, stop with unread steering, and explicit resume; never run a canceled input.
