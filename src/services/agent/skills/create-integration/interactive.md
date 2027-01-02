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
2. **`callId` is that row's `id`.** For a call inside `nestedCalls`, use the nested call's `id`. Never reuse an ID for a different call in the session or its forks: a fork keeps the cards of the rows it copies, so a reused ID would put an old card on a new row. Use the provider's own tool-call ID, not a counter that restarts. Keep the same ID in live events, `snapshot()`, `history.inspect` and forks, or the card cannot find its row after a reload.
3. **Give `content` to the model.** It contains text and images in order. `value` is the same result as data.
4. **On failure, `call` rejects.** Return the message to the model as a tool error and mark the row `error` or, after a stop, `interrupted`.
5. **Calling again runs it again.** Cake does not remember finished calls. If your provider redelivers a tool call after a reconnect with the same `callId`, Cake asks the question again or repeats the change, such as creating a second session. Save results on your side and return the saved one. While the first call is still running, a second one with its ID is refused.

Cake saves which card belongs to which `callId`. You cannot add a card yourself: `artifactId`, `interview` and similar fields on your parts are ignored.

`execute(input, signal)` still works and returns data only. Without a `callId` Cake shows an open question above the composer but keeps no card in the conversation, saves HTML without showing it, and refuses to build widgets.

## Questions

`interview.open` resolves when the user answers or skips. It can take hours. Do not add a timeout, and turn off your SDK's own tool timeout for it. Abort `signal` when the turn stops. Cake also closes the question itself on Stop, and when every turn that was running when it was asked has settled, so that no answer is accepted with nobody to read it. The call then rejects. Other calls still running at that point finish normally.

## Widgets

Your agent writes the widget. Cake uses another model only when the user names one and your agent passes it as `model`, with a brief instead of source.

1. `widgets.present` with `widget: { id, title, brief, language, source, fallback }` compiles and renders the source, then returns a screenshot and a `candidate`. The user sees nothing yet.
2. The agent checks the screenshot, then calls `widgets.present` with `{ "accept": candidate }`. The widget appears on that second call's row. To fix something, it sends new source instead.
3. `artifacts.replace` with `source` revises a published widget the same way.

This needs a model that can see images: declare `"image"` in the model's `input`, and pass image content through to it. `widgets.present.help` gives the agent the full authoring rules.

A build with `model` can take longer than a tool call. After 4 minutes `call` resolves with `status: "building"`. When the widget is done, it appears on that same row, and your agent gets a message in a new turn. You have nothing to do for either.

## Build widgets for other chats

Users can also have your models build widgets for any chat. Declare `onlyHostTools: true` if you can obey `request.onlyHostTools` in `open`:

```ts
const agent = createAgent({
  systemPrompt: (await request.host.resources()).instructions,
  tools: request.host.tools.map(toAgentTool),
  // The brief comes from another chat, so nothing else on this computer may be in reach.
  ...(request.onlyHostTools
    ? { builtInTools: [], mcpServers: {}, skills: [], projectFiles: false }
    : ownSetup),
});
```

- **Only the given tools.** `host.tools` then has `read`, `write` and `edit` for the widget's files in memory, and no `cake` tool. Remove your agent's own tools, MCP servers, web access, hooks, plugins, skills and instruction files. Refusing them when they run is not enough.
- **Only the given prompt.** `host.resources()` has all of it.
- **Images.** Each build ends with a screenshot as an attachment, so you also need `attachments` and a model with `"image"` in its `input`.
- **If you can't guarantee it,** leave the capability out. Cake then says so and starts nothing. If it depends on this computer, such as an administrator's MCP servers, reject `open` and say why.

## Slash commands

Return the complete list as `commands` on every snapshot, and emit a new snapshot when it changes:

```ts
commands: [
  { name: "review", description: "Review the current changes", argumentHint: "[path]" },
  { name: "release-notes", description: "Write release notes", kind: "skill" },
],
```

Cake suggests them after `/` and submits `/review src` as ordinary input, so your agent must interpret it. Your command wins when Cake has one with the same name, such as `/compact`.

To suggest commands before the first message too, add `commands({ workingDirectory, skills })` to the integration. It returns the same list for a new session in that folder, without starting one or calling a model.

The user can run their own skills, the project's and Cake's by name. `host.commandSkills()` lists them, and `skills` above is the same list. Offer the ones your agent doesn't find by itself as `skill:name` with `kind: "skill"`, and give the model the text of the SKILL.md at `path` when one is typed. Don't tell the model about the others.

## Test it

With a fake host tool, check that the row is emitted before the call, that `callId` matches it, that images reach the model, that Stop aborts the call, and that a turn which fails while a question is open settles once. In Cake, check a question (answer, skip, stop), an HTML visual and a widget, then reload and restart: each card must still be on its row.
