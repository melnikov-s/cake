# Sessions that several people use

Read this only if people other than the user can write in a session, for example on your service's own web page. Without these fields Cake shows every user message as the user's own, and Stop ends the current run at once. All of them are optional and live in [integration-sdk.ts](integration-sdk.ts).

## Say who wrote each message

Set `sender` on user messages: on `messages`, and also on `text` parts if you supply `parts`.

```ts
const senderOf = (event: NativeMessage): IntegrationSender => ({
  isCurrentUser: event.author.id === signedInUser.id,
  name: event.author.displayName,
  id: event.author.email,
});
```

- **`isCurrentUser` is your decision.** Compare verified account IDs from your service. Cake never compares names. If you can't tell who wrote a message, leave out `sender` and the message looks as it does today.
- **`name` and `id` are optional.** Cake shows the name on other people's messages, the ID if there is no name, and "Someone else" if there is neither. It adds the ID when two people share a name.
- **Pass them on as plain text.** Cake removes line breaks and invisible characters and shortens long names. A malformed sender is dropped; its message stays.
- **Use one mapping everywhere:** `snapshot()`, `part-updated`, `history.inspect`, `history.page` and `session.history`. If you implement `history.listMessages` or `history.readMessage`, put the same `sender` on each message's metadata. Agents read it with `messages.list` and `messages.read`.

## Say whose run it is

While work is running, put `run` on every snapshot:

```ts
run: {
  id: current.id,
  startedBy: senderOf(current.firstMessage),
  participants: current.messages.map(senderOf),
},
```

- **Cake asks before it ends the run** if `startedBy` or any participant isn't the current user. A run with only the user in it still stops at once.
- **`id` names one run.** Give the next run another ID, even if the same person starts it. The ID of its first event works well.
- **Emit a snapshot as soon as the run changes,** such as when someone joins, and when it ends. Cake uses the last one you emitted, not a fresh `snapshot()` call. A snapshot without `run` means nobody else is involved.
- **You can't name someone?** Send `{ isCurrentUser: false }`. Cake then says "someone else".

## Stop only the run that was confirmed

`stop(reason, run)` and `queue.sendNow(turnId, run)` receive the ID of the run the user chose to end. Yours may have moved on by then, so check it in the same step that interrupts:

```ts
async stop(reason, run) {
  if (run && run.id !== current?.id) throw new Error("That run has already ended.");
  await service.interrupt(current.id);
}
```

If your service can interrupt a run by ID, pass the ID on. That also covers a run that changes on the server first.

Cake does the rest. Its question names the people. If someone joins while it is open, it asks again; if the run ends, the answer stops nothing. Agents get an error with the names and must repeat the command with `confirmSharedRun`.

## Test

Use two made-up people and a fake service. Check a colleague's message live, after reopening and on an older page; a stop of the user's own run, a colleague's run and one a colleague joined; and a stop with the ID of a run that has just ended.
