# Map native activity to Cake

Use [rich.ts](rich.ts) with [integration-sdk.ts](integration-sdk.ts) for live activity and history. It simulates a report task offline. It writes fixture data under `.cake-rich-fixture` in the working directory; run `node check.mjs` for a temporary workspace. No network, credentials or real file edit is needed. `Show activity` produces a report; `Show error` simulates failure. The fixture uses synthetic usage and a local test gate (`CAKE_RICH_GATE`), not a resumable provider.

## Choose one display for each snapshot

For text alone, return `messages` and `streaming` as in [minimal.ts](minimal.ts). When `parts` is present it replaces the **entire** message display, even if empty. Include user prompts, activity and final answers in order, not just the new tool. Return `messages` for originals and recovery with the same `turnId` on corresponding messages. If you use `messages: []`, provide `entryId` on text parts for native message identity. Set `responseToTurnIds` on assistant text parts to all the turn IDs they answer, including steering that joined the turn, and settle each one; a session that sent several of them then gets the reply once. Keep `activeTurnIds` current.

Give each part a stable nonempty `id` (at most 256 characters). Use the native message or action ID plus a segment key, scoped to the session. Repeated calls to the same tool need distinct IDs. Never generate new IDs on each update or read. Project native history through the same mapping in `snapshot()`, `history.inspect(binding, workingDirectory)` and reopen; don't store a second transcript or replay live events to reconstruct old rows.

## Stream a call

1. Emit `streaming: true` with a snapshot containing the user input. For each new or changed part, emit `{ type: "part-updated", part }`. Send a fresh, complete value with the same ID, not a text delta. Remove a transient row with `{ type: "part-removed", partId }`.
2. Use `kind: "tool"`, `state: "running"`, a tool `name` and serialized `input` string. Redact secrets **before** mapping arguments and results. Mark partial argument text with `inputStreaming: true`. Put child operations in `nestedCalls.calls`, not also at top level. Set `outputAvailability: "unavailable"` when native history doesn't retain a child's output.
3. Replace the running part with its final state and output. Use `output` for text or `outputContent` for mixed text and images, such as a photo or a Cake tool's `content`. For a patch, include `filePath` and `diff` with `-` and `+` lines on the tool. Showing a diff doesn't edit a file. For a shell command use `kind: "command"`. Rendering an approval state doesn't authorize execution.
4. Finish assistant `text` with `status: "complete"`, set `streaming: false`, publish the final snapshot, then emit one `settled` event with the original `turnId` and result. A failed tool can still lead to a successful answer. If the turn itself fails, show a safe error `notice` and settle `failed`; on cancellation, interrupt running tools and settle `aborted`. Fence late callbacks.

For example, replace a running action with a completed file change, using the same IDs as the native history mapper:

```ts
const call = {
  kind: "tool",
  id: action.id,
  name: "edit",
  input: JSON.stringify({ path: action.path }),
  filePath: action.path,
} as const;
emit({ type: "part-updated", part: { ...call, state: "running" } });
// After native completion:
emit({
  type: "part-updated",
  part: { ...call, state: "success", output: "Updated", diff: action.unifiedDiff },
});
```

## Include only data the provider exposes

- Map public progress summaries to `reasoning` with status `streaming` or `complete`. Never request or expose private chain of thought.
- For an `attachment` image use `attachmentKind: "image"`, `name`, `mediaType` and base64 `data` without a data URL prefix. Tool image content uses `type: "image"` and `mimeType`. Showing output images is distinct from supporting attachment inputs.
- Send `usage-updated` with cumulative `usage`, not token deltas. Include input, output, cache read/write and total tokens plus cumulative USD cost. Preserve usage in snapshots. Omit unavailable optional measurements rather than inventing them. If the provider reports how long its prompt cache lasts, set `cache: { expiresAt, lifetimeMs }` after each model request; Cake counts down to it beside the context gauge. Drop it after a compaction or a model change.
- Use `extension-ui` events for a title or keyed status, e.g. `{ type: "extension-ui", event: { kind: "status", key: "build", text: "Checking" } }`. Retain current values in `extensionUi` on snapshots. Don't depend on executable UI, internal commands or privileged Cake actions. For questions, HTML and widgets, call Cake's tool as in [interactive](interactive.md).

To let the user see what fills the context, implement `contextOutline(signal)` on the session: the instructions, tools, skills and messages the agent has now, each with its text and, if the agent reports it, its size in `tokens`. Cake calls it only when the user opens the Context dialog. Never start a turn or call a model for it.

Test a running call, its result, a stop and a reconnect. Compare IDs, contents, usage and event counts across live display, cold inspection and reopen. Check that there is only one row per call and no duplicate answer.
