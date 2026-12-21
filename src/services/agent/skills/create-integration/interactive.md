# Questions, visuals, widgets and slash commands

With `tools: true` your agent can ask the user a question, show HTML and build an interactive widget, as a Pi session can. All of it goes through the `cake` tool in `request.host.tools`.

## Make a call that can show a card

Use `call`, and give it the ID of the row that shows the call in your transcript:

```ts
const row = { kind: "tool", id: action.id, name: "cake", command: args.command } as const;
const input = JSON.stringify(args);
emit({ type: "part-updated", part: { ...row, input, state: "running" } });
const { content, value } = await cake.call(args, { callId: action.id, signal: turn.signal });
emit({ type: "part-updated", part: { ...row, input, state: "success", outputContent: content } });
```

1. **Show the running row first.** Use `name: "cake"` and set `command`, whatever your agent calls the tool, so that Cake labels it correctly.
2. **`callId` is that row's `id`.** For a call inside `nestedCalls`, use the nested call's `id`. Never reuse an ID for a different call. Keep the same ID in live events, `snapshot()`, `history.inspect` and forks, or the card cannot find its row after a reload.
3. **Give `content` to the model.** It contains text and images in order. `value` is the same result as data.
4. **On failure, `call` rejects.** Return the message to the model as a tool error and mark the row `error` or, after a stop, `interrupted`.

Cake saves which card belongs to which `callId`. You cannot add a card yourself: `artifactId`, `interview` and similar fields on your parts are ignored.

`execute(input, signal)` still works and returns data only. Without a `callId` Cake shows an open question above the composer but keeps no card in the conversation, saves HTML without showing it, and refuses to build widgets.

## Questions

`interview.open` resolves when the user answers or skips. It can take hours. Do not add a timeout, and turn off your SDK's own tool timeout for it. Abort `signal` when the turn stops; Cake also closes open questions on Stop.

## Widgets

Your agent writes the widget. Cake never uses another model for it.

1. `widgets.present` with `widget: { id, title, brief, language, source, fallback }` compiles and renders the source, then returns a screenshot and a `candidate`. The user sees nothing yet.
2. The agent checks the screenshot, then calls `widgets.present` with `{ "accept": candidate }`. The widget appears on that second call's row. To fix something, it sends new source instead.
3. `artifacts.replace` with `source` revises a published widget the same way.

This needs a model that can see images: declare `"image"` in the model's `input`, and pass image content through to it. `widgets.present.help` gives the agent the full authoring rules.

## Slash commands

Return the complete list as `commands` on every snapshot, and emit a new snapshot when it changes:

```ts
commands: [
  { name: "review", description: "Review the current changes", argumentHint: "[path]" },
  { name: "release-notes", description: "Write release notes", kind: "skill" },
],
```

Cake suggests them after `/` and submits `/review src` as ordinary input, so your agent must interpret it. Your command wins when Cake has one with the same name, such as `/compact`. Suggestions start once the session exists, not in an unsent draft.

## Test it

With a fake host tool, check that the row is emitted before the call, that `callId` matches it, that images reach the model, and that Stop aborts the call. In Cake, check a question (answer, skip, stop), an HTML visual and a widget, then reload and restart: each card must still be on its row.
