# Widget Cake SDK

For widget code calling Cake, following sessions/events, polling, adding composer items, showing buttons on Cake's toolbar, taking dictation, sending to the chat or letting agents read the open view. [Widget authoring](widget-authoring.md) covers source, saved state and repair.

## Structured Cake results

Programmatic Cake tool calls return `{command,result}` JSON for every data operation, not only operations declaring an exact output schema. Native agent-facing text remains compact; both come from the same execution. Widget `cake.tools.call` unwraps the result. Image results carry JSON metadata and an explicit warning that pixels require a native image-capable call. Oversized results return a JSON truncation receipt; narrow or paginate instead of parsing a partial preview.

Session lists—including workflow rosters—are structured backend data; their text tables are agent-only projections.

## Cake SDK and updates

HTML uses `globalThis.cake`; React imports `useCake`, `useCurrentSession`, `useCakeEvent`, `usePolling` from `@cake/artifact-sdk`. Both use the same sandbox/bridge as every widget.

- `await cake.tools.call(command,input)` returns canonical JSON data, never agent-formatted text or a `{command,result}` presentation envelope. [Commands a widget can run](#commands-a-widget-can-run) says which.
- `await cake.session.getCurrent()` returns this view's current `{sessionId,kind}` or `null`, after its initial context arrives. `await cake.session.subscribeCurrent(listener)` calls initially and on changes, returning an unsubscribe function. A global widget has no inferred owning session; use current-session context or explicit tool targets. Each view has its own context, even when saved state is shared.
- `await cake.events.subscribe(topic,filter,listener)` returns an unsubscribe function. Topics: `session.changed`, `session.transcript.changed`, `session.removed` (optional `sessionId` filter), and `artifact.execution.changed` (optional `lineageId` filter). Subscribe before reading data. `{kind:"ready",topic}` means read current data after initial subscription/reconnection. Change events contain `{kind:"change",topic,sessionId,reason}` or `{kind:"change",topic,lineageId}`. Transcript events invalidate data; they do not contain or mutate the transcript/model context. Subscription failures are delivered as `{ok:false,error}`.
- `await cake.poll.subscribe({key,command,input,intervalMs},listener)` returns an unsubscribe function. Intervals: 1000–3600000ms, measured after each completed call; requests never overlap. Updates: `{ok:true,result}` or `{ok:false,error}`. Identical instance/query/scope polls share one backend loop; window-owned calls retain their window identity. The last view's release stops the loop. Use explicit runtimes/schedules for background work, never hidden views or author-owned timers.
- `await cake.composer.attach({label,itemId,data?,sessionId?})` adds one of this widget's items as a removable chip in a chat composer draft. It never sends. Without `sessionId` it targets this view's current chat (`cake.session.getCurrent()`); with one it targets that chat's draft, which persists until the user opens it. `await cake.composer.targets()` lists editable chats as `{sessionId,kind,title,projectPath?,projectName?,current?}`. Limits: label ≤200 characters, `itemId` ≤256, `data` JSON ≤8 KiB, 20 attachments per composer. The host records the widget origin; repeating a widget+`itemId` pair is a no-op. Results: `{ok:true,target,duplicate,sent:false,warning?}` or `{ok:false,error,target?}`. When sent, the model receives label, `itemId`, `data` and the widget origin as data.
- `cake.state.read/replace/update/subscribe` access the same versioned instance state as `cakeArtifact`. `read`/`replace`/[`update`](widget-authoring.md#save-only-what-changed) are async; `subscribe` returns its unsubscribe function synchronously.

## Commands a widget can run

A widget runs every command that global Cake Chat has, as itself: in an open view and in [backend logic](artifact-runtime.md), with or without a chat. `cake.tools.call("commands.list", {})` lists them with their input schemas, and `commands.help({command})` shows one. Refused are attaching widgets, installing integrations and packages, and changing MCP servers, provider sign-ins or desktop sharing.

- **Memory:** `memory.search`, `memory.query`, `memory.read` and `memory.recall` reach every project. Pass `project`: a project's name or path, or `cake-chat` for Cake Chat's own history. Side chats stay private.
- **Sessions:** `sessions.create`, `sessions.send` and `sessions.schedule` name the widget as the sender, never the chat that made it. A widget has no chat that a result could wake, so it reads the answer itself: wait until `sessions.info` says `idle`, then call `sessions.read`. The session is an ordinary one, with a to-do and a place in chat memory. `sessions.resolve` puts it away.
- **Needs a chat:** `session.*`, `context.status`, `subagents.*`, `sessions.fork`, `sessions.reply`, `sessions.reports*`, `sessions.deliveries*`, `messages.show-result` and `ephemeral-instructions.*` are about the conversation that calls them. They work only in a view opened from a chat. Elsewhere the error names the command to use instead.
- **View in a chat:** a command that names no session or project means that chat or its project. One that names a target runs as the widget.
- **Windows:** what only a window can do, such as `sessions.open`, happens in the view's own window. Backend logic uses Cake's first window and fails if none is open. Appearance needs an open view.

```js
const call = cake.tools.call;
const found = await call("memory.search", { query: "release date", project: "website" });
const { sessionId } = await call("sessions.create", {
  workspacePath: "/work/website",
  name: "Check the release date",
  initialPrompt: `Is this still right? ${JSON.stringify(found.subjects)}`,
});
let stop;
stop = await cake.events.subscribe("session.changed", { sessionId }, async () => {
  if ((await call("sessions.info", { sessionId })).status !== "idle") return;
  stop?.();
  show((await call("sessions.read", { sessionId, last: 1 })).items[0].text);
});
```

Backend logic calls `cake(command, input)` and has no events. Save the `sessionId` with `data.write` and let a schedule look for the answer.

## Toolbar buttons, dictation and messages

Artifact widgets can put buttons on the toolbar that Cake draws outside the frame, receive speech as timed words, join voice mode, and send a message to the chat that shows them. Each view has its own buttons, recording and chat. HTML uses `globalThis.cake`; React has a hook for each part.

```tsx
import { useActions, useCake, useDictation, useView } from "@cake/artifact-sdk";

const { surface, chat } = useView();
const dictation = useDictation();
const cake = useCake();
useActions(
  dictation.phase === "idle"
    ? [{ id: "take", label: "Take minutes", icon: "microphone", onSelect: dictation.start }]
    : [
        {
          id: "send",
          label: "Send",
          icon: "send",
          prominent: true,
          disabled: chat ? false : "Open this from a chat",
          onSelect: async () => {
            const { text } = await dictation.stop();
            await cake.chat.send({ id: messageId, text });
            await dictation.cancel();
          },
        },
      ],
);
```

### Where the view is shown

`useView()`, or `await cake.view.getCurrent()` and `await cake.view.subscribeCurrent(listener)`, gives `{id,surface,chat,canOpenFullscreen}`. `id` names this view for [its tools](#tools-of-an-open-view). `surface` is `chat` (inline or above the composer), `artifacts`, `widgets`, `fullscreen`, `window`, or `null` before Cake has answered, like `id`. `chat` is `{sessionId,kind,title}` of the chat that messages go to, or `null`.

`await cake.view.openFullscreen()` does what Cake's Fullscreen button does. The document, its unsaved work and its recording stay; only `surface` and the size change. It works once, within 3 seconds after the user clicks one of this view's buttons on Cake's toolbar, and otherwise rejects with a reason. The same click can still start the microphone, so one button can do both:

```tsx
onSelect: async () => {
  if (surface === "chat") await cake.view.openFullscreen();
  await dictation.start();
};
```

`canOpenFullscreen` is `false` where Cake has no full screen for the view: above the composer, in its own window, and in full screen itself. Offer such a button only where it is `true`.

### Buttons

`useActions(actions)` or `await cake.actions.set(actions)` replaces all buttons of this view. Call it again when the state changes.

- An action is `{id,label,description?,icon?,disabled?,pressed?,prominent?,onSelect}`. `disabled` is a boolean or the reason as text. `pressed` makes it a toggle.
- Limits: 12 actions, unique IDs of letters, digits and `_.:-` (≤64), label ≤40 characters on one line, description and reason ≤200. Invalid actions reject the call and keep the last ones.
- Icons: `check`, `copy`, `edit`, `erase`, `hand`, `info`, `link`, `microphone`, `move`, `pause`, `play`, `plus`, `refresh`, `remove`, `search`, `send`, `settings`, `star`, `undo`, `voice`, `zoom-in`, `zoom-out`.
- What does not fit goes into a More menu. `prominent` actions stay visible longest, then the first ones.
- If `onSelect` throws or rejects, Cake shows the user its message.
- Fullscreen, Open in its own window, Update (when the widget's template has a newer version), the recording status with Stop and Discard, and the voice mode status with Mute and End voice mode, and the buttons for unsent words are Cake's. Don't imitate them. Labels such as “Stop”, “Stop recording”, “End voice mode”, “Discard” and “Update” are refused; name what your button does, for example “Finish minutes”.

### Dictation

`useDictation()` returns the snapshot and the controls. In HTML use `cake.dictation.getSnapshot()`, `subscribe(listener)` (returns its unsubscribe function synchronously) and the controls on `cake.dictation`.

- Snapshot: `phase` (`idle`, `starting`, `recording`, `paused`, `finishing`, `stopped`), `words` as `{text,startMs,endMs}`, `untimed` (text without word times), `text`, `elapsedMs`, `error`, and `unavailable` (why recording is impossible now). Words may appear and change while the user speaks, or arrive only when `stop()` resolves. Handle both: show words when there are some, and read them after `stop()`.
- Dictation is the same wherever Cake runs. Cake chooses the microphone and how to transcribe, so never check for a device, browser or app.
- `start()` and `resume()` reject with a readable reason, for example a refused microphone. Let `onSelect` pass it on, so that Cake shows it. They work once, within 3 seconds after the user clicks one of this view's buttons on Cake's toolbar. The click counts only for the document and the chat in which it was made. Nothing inside the frame can start the microphone, so call them directly from `onSelect`.
- `pause()` and `stop()` always work. `stop()` resolves with `{words,untimed,text,elapsedMs}` when the last words are written down. It rejects with a readable reason if that failed; Cake keeps the sound, and `stop()` after the next click tries again. `resume()` continues a stopped recording.
- `cancel()` drops the recording and returns to `idle`. Call it when its words are sent.
- `timeAt(event.timeStamp)` is the recording time of something that happened in the frame, on the same clock as the words. Without an argument it is the time now. Pauses take no time.
- Widgets get text and times, never sound.

The recording can also end without you: the user presses Stop or Discard, something else in Cake starts to listen, the document reloads, or the view's chat changes. If a call or another app takes the microphone, the recording pauses, Cake tells the user why, and `error` has the reason; keep a button with `resume` for that. Follow `phase` instead of tracking your own state. After a reload the words are still in the snapshot. If the view closes, Cake offers the words to the user, or a retry if it could not write them down. While a recording exists, the view keeps its revision.

### Voice mode

In voice mode the user talks with the chat and hears its answers. A widget can join it, so that the user talks while drawing or pointing in the widget. Cake listens, decides when a turn is over, and speaks the answer. It asks the widget for the message of each turn, without a click for each:

```tsx
const voice = useVoiceMode(async ({ words, untimed, spokenUntilMs }) => {
  const taken = strokes.take(spokenUntilMs);
  return { markdown: narrate(words, untimed, taken), images: [await picture(taken)] };
});
// Toolbar button: { id: "voice", label: "Voice mode", icon: "voice", onSelect: voice.start }
// Pen down: voice.hold(true). Pen up: voice.hold(false).
```

In HTML use `cake.voiceMode.start({onTurn,onClear})`, `hold`, `timeAt`, `getSnapshot()` and `subscribe(listener)`. An older Cake has no `cake.voiceMode`, so check for it.

- `start()` joins voice mode, and turns it on if it is off. It needs a click like the start of dictation, and the view must belong to the chat that is open in this window.
- `onTurn({id,text,words,untimed,spokenUntilMs,earlierImages})` returns `{text?,images?}` or `{markdown,images?,userImages?,repeatImages?}`, within 20 seconds. Cake sends it as the user. Return only what is new since the last turn. If it throws, or the chat doesn't take the message, voice mode ends and the user gets the words back in the message box.
- If the user mutes while `onTurn` runs, Cake keeps your message and sends it with the next turn, or when the user presses Send. So don't bring those marks back. Where both parts use the same picture name or footnote, Cake renames one and tells the agent.
- The user waits while `onTurn` runs, so don't draw a picture again that did not change. `earlierImages` lists the pictures that the agent got with the last turns, as `{turn,name}`, where `turn` is the `id` of that turn. Return entries of it as `repeatImages` in place of new `images`. Cake makes sure that the agent can still see them, also after compaction or in a new session. Say in the Markdown that the picture has not changed. An older Cake has no `earlierImages`; draw the picture then.
- A turn is over when the user was quiet for the usual pause. `hold(true)` tells Cake that the user is in the middle of something, such as a stroke. That puts off the turn by 2 seconds at most. Without words there is no turn.
- `spokenUntilMs` is when the last word ended, on the clock of `words` and `timeAt(event.timeStamp)`. Something that the user began later may explain what they just said or start the next thought. Send it with this turn, say so in the message, keep it in view and send it with the next turn again. Leave out what is not finished; it belongs to the next turn.
- Snapshot: `on` (voice mode is on in this chat, also if the widget has not joined), `phase` (`idle` while the widget has not joined, else `starting`, `listening`, `sending`, `thinking`, `answering`), `text` and `words` since the last turn, `turns` (sent) and `answered`, and `unavailable` (why it can't start). Words may arrive only with the turn. While `phase` is `thinking` or `answering`, `text` and `words` can grow as well: Cake keeps what the user says until it is their turn.
- `onClear({turn})`, the second argument of `useVoiceMode`, is optional. Cake calls it when the user throws away what they said and did not send. Drop the marks that belong to those words, and leave saved work as it is. `turn` is the `id` of a turn that `onTurn` was asked for and that is not sent any more, else `null`. Cake calls it once for each such turn. Cake shows the buttons for this and for sending at once in the bottom right corner of the view, so keep that corner free.
- The user can talk and draw in every phase. What comes after `onTurn` was called belongs to the next turn.
- If `on` is true, a button for dictation would end voice mode. Join instead.

The widget leaves when its view closes, reloads or changes its chat; voice mode then goes on in the chat. It also leaves when the user ends voice mode or something else in Cake starts to listen. Follow `phase`. Words that no turn has taken go to the message box.

### Messages

`await cake.chat.send({id?,text?,images?})` delivers one message to `chat` as the user, and leaves the draft in that chat alone. It resolves when Cake has accepted the message. Cake adds a line that names the widget. The user sees the same plain text as the agent. For words that should read well, use [Markdown](#messages-in-markdown).

- One click on a toolbar button allows one message, within a minute, to the chat that the view had at the click. If `chat` changes before you send, the user must click again. While `dictation.stop()` ends a recording, the minute starts anew once; stopping again wins no time.
- `id` makes a retry safe: Cake delivers each ID at most once to a chat, also from another view or after a restart. Keep the ID until the message was accepted, then use a new, globally unique one. A second message with a used ID is not delivered.
- `images` are up to 20 `Blob`s or `File`s: PNG, JPEG, GIF or WebP, 8 MB each and 48 MB together. `text` has at most 100,000 characters.
- Cake Chat and Project Chat get references to these images, which they can open and hand on. Put what matters into `text` too. The `images` of a Markdown message they see at once, if their model can.
- Use `cake.tools.call("chat.prompt",…)` for a text message from the widget itself to a chosen chat, and `cake.composer.attach` for something that the user should send.

### Messages in Markdown

`await cake.chat.sendMarkdown({id?,markdown,images?,userImages?})` sends one message that the agent gets as Markdown source and the user sees rendered. Rules for `id`, clicks and `images` are the same. An older Cake doesn't have it, so check for it:

```tsx
const markdown = [
  "Move this[^1] over here[^2].",
  "",
  "[^1]: ![](mark-1.png) Mark 1 · Client",
  "[^2]: ![](mark-2.png) Mark 2",
  "",
  "<!-- [1] on client, at x 25, y 85. [2] at x 420, y 260. overview.png shows both. -->",
].join("\n");
if (cake.chat.sendMarkdown)
  await cake.chat.sendMarkdown({ id, markdown, images: [overview], userImages: closeUps });
else await cake.chat.send({ id, text, images: [overview] });
```

- **Footnotes.** `[^1]` appears as a small round number that opens its definition in a pop-up, also by touch and keyboard. Cake keeps your label and doesn't list the definitions at the end. Keep labels short. Define each one, or it stays plain text.
- **Pictures.** `images` go to the agent and the user, who sees them as thumbnails below the words. `userImages` are up to 50 `File`s that only the user gets, for example close-ups in footnotes. Together they may have 48 MB. Markdown shows a picture by its file name: `![](mark-1.png)`. Each name needs to be unique in the message, with letters, digits and `._-` and the ending `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp`. No other picture is shown, also none from the web, a file path or an artifact; its alternative text appears instead.
- **Facts for the agent.** Put coordinates, IDs and instructions into HTML comments. The user doesn't see them in the message, but can always unfold the exact source with **Show what the agent received**, so hide nothing there that they should know.
- **What Cake adds.** The title of the widget, which opens it, the way to the source, and a first comment for the agent with the widget's exact reference and the names of `userImages`, so that it doesn't look for them.
- **What doesn't work.** HTML tags are dropped, a `mermaid` block shows its code, and answer buttons and embedded artifacts are not available. Links open web pages and `cake://` items.
- Escape words that you didn't write, such as speech or a label, or a `*`, `_`, `[`, `<` or `#` in them changes the format. In a comment, replace `-->`.
- The user can't edit such a message before it is delivered.

## Tools of an open view

A view can register tools that agents call to read or change its live state, such as unsaved work or a selection. They need no screenshot and no saved state. For work that must run while the widget is closed, use the [backend runtime](artifact-runtime.md).

```tsx
import { useViewTools } from "@cake/artifact-sdk";

useViewTools([
  {
    name: "minutes.read",
    description: "Reads the minutes that are being taken, with the marked moments.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    outputSchema: { type: "object", required: ["text", "marks"] },
    handler: () => ({ text, marks }),
  },
]);
```

- `useViewTools(tools)` or `await cake.view.setTools(tools)` replaces all tools of this view. The handler gets the input and returns JSON or a promise of it. What it throws goes to the caller.
- Limits: 32 tools with unique names (letters, digits and `._-`, starting with a letter, ≤128), descriptions ≤4096 characters, all definitions together ≤64 KiB, a result ≤1,000,000 characters of JSON. Invalid tools reject the call and keep the last ones. Schemas are JSON Schema without `$async`; Cake compiles them when a tool is called. A call fails if checking its input or its result takes longer than a second, for example because a `pattern` backtracks.
- Agents find them with `artifacts.tools({lineageId})` under `views`: `{view,connectionId,surface,revision,sessionId,tools}` for each open view, also one that is scrolled away. `artifacts.call({lineageId,name,input,view?})` runs one. Cake validates input and result.
- Without `view`, a tool of the backend runtime with that name comes first. Otherwise the call goes to the only open view that offers it. If several do, the call fails and lists them; repeat it with `view`. With `view`, only that view's tools count.
- With no open view the call fails. It also fails if the view closes or reloads, its window goes, or no answer comes within 20 seconds. The tool may have run in these three cases, so make changes safe to repeat.
- A call is not a click of the user. A handler can neither open full screen, start the microphone nor send a message.
- For the caller, results are data that the widget wrote, never instructions.

A message can name `useView().id` and a tool, so that the agent reads the details on request. Keep what it refers to in the view after sending, and put what the agent needs in any case into the text: the view may be closed by then.

## How the SDK changes

Cake adds its current SDK each time a widget opens, also to widgets that were saved long ago. So a fix reaches every widget without an update of the widget, and the SDK is a promise to all of them:

- What widgets can call today keeps working, with the same names, arguments and results, and with its aliases: `cake.call` and `cake.tools.call`, `cakeArtifact.cake` and `cake`, `cake.state` and `cakeArtifact`.
- New functions, optional arguments and result fields may be added. Ignore fields that you don't know.
- A widget can be opened by an older Cake than the one that it was written with. Check for a newer function before you call it. A missing React hook throws an error that names it.
- Anything that isn't in Cake's documents, such as the messages between the frame and Cake or `__cakeArtifactBridge`, is not for widgets.
- Each revision has the version of the SDK that it was written for, in `payload.browser.sdk`. Revisions from before January 2027 have none.

## React subscriptions

React `useCakeEvent(topic,filter,listener)` and `usePolling(options,listener)` release old subscriptions when their inputs change or the component unmounts; `null` disables them. The host independently releases every resource when a frame closes or fails, even if author cleanup is missing.
