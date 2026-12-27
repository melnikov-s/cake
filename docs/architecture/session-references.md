# Short IDs for agents

Agents read the last 8 characters of an ID instead of the full 36. That covers the IDs of
sessions, Project Chats, to-dos and subagents, also inside `cake://` links. Agents and links can
use either form wherever Cake takes one of these IDs.

Only what agents read and write is short. Stored data, internal APIs, JSON for programs, and the
IDs that Claude Code and Pi get stay full. Cake keeps no list of short IDs: a short ID is cut from
the full one, and Cake finds the item whose ID ends with it.

## Which IDs are short

`shortId` in `src/contracts/project-sessions/session-reference.ts` cuts the ID. For example,
`01957936-0000-7000-8000-000112345678` becomes `12345678`. It takes the end because UUIDv7 IDs
begin with a timestamp, so sessions created at about the same time begin the same.

- An ID that is not a UUID or a Project Chat hash, such as that of an attached or Antigravity
  session, is shown in full. Global Cake Chat is `cake-chat`.
- Memory message IDs such as `m812`, topics, artifacts, Pi entry IDs, message and thread IDs, and
  `nativeId` are not covered and stay as they are.
- Text that a person or agent wrote is never changed.

Output never checks for duplicates. That check would have to list every session for each result.
Two items can therefore show the same short ID, which the lookup reports.

## Looking up a short ID

A short ID is 8 or more characters from the end of the ID, without hyphens, in any case. The
lookup covers every item that an agent can have read about, including resolved and attached
sessions, done to-dos and released subagents.

- One match: the command gets the full ID.
- No match, or several: the command fails before it does anything. For several, the error lists
  the full IDs to choose from. In a batch, one such ID stops the whole batch.

A full ID needs no lookup. The command checks it as before. Permission checks also run on the full
ID, after the lookup. Older transcripts contain references of `s` and 7 characters, which Cake
once gave to IDs with the same ending. They still work.

A lookup among 3,000 sessions in 500 worktrees takes about 50 ms. A command reads the list of
sessions at most once, however many short IDs it has.

## Where it happens

`agentIdKind` in `src/contracts/agent/agent-ids.ts` is the one table of fields that hold these IDs.
It serves both directions, so a field that results shorten is also a field whose short form
commands accept. `tests/app/agent/agent-ids.test.ts` fails if a command takes an ID in a field that
is in neither the table nor the test's list of other IDs.

- **Command input:** `CakeOperationRegistry` replaces short IDs before it decodes the input, using
  `expand` in `src/domain/project-sessions/agentIds.ts`. Schemas, permission checks and commands
  therefore see only full IDs.
- **Command results:** the registry shortens the value that it turns into text. `structuredContent`,
  `details` and results for programs keep full IDs. For Claude, the interface reads the same text
  as the agent, so `subagent-runs.ts` and `subagent-work-log.ts` accept both forms.
- **Commands from widgets:** `artifactCommands.ts` uses the same `expand`. Results stay full.
- **`memory.query`:** the columns `id`, `subject_id`, `ref` and `agent_link` are shortened. A short
  ID that the query compares with `=`, `<>` or `IN` is replaced by the full one.
- **Prompts and notices:** text that Cake writes for agents uses `sessionReference`, `shortId` and
  `shortenLink`. The header of a message between sessions is stored with full IDs and shortened
  when an agent reads it.
- **Links that people click:** the interface asks the backend for the full link
  (`sessionChats.fullLink`), also if the window knows one match, because another item can end the
  same way. The saved association of a to-do gets the full link too.

To add a command that takes one of these IDs, name the field like the existing ones, such as
`sessionId`, `todoId` or `handleId`. For another name, add it to `agentIdKind`.

## In the interface

A session link that shows its own ID as a label shows the last 8 characters. Labels that someone
wrote stay. The link's address has the full ID if the window knows it.

## Exact message references

An exact message reference is also its user-openable link:
`cake://session/<session-id>?message=<Pi-entry-id>`, with the short or the full session ID.
It preserves Pi's entry ID, not a renderer part ID, a cross-session delivery ID, or a summarized
replacement. Forward this opaque string unchanged through `messageRefs`; resolving
or forwarding it does not require reading its body. No reference registry or
second transcript is persisted.

- `messages.list` returns bounded metadata only. Text uses compact role/active/images/
  timestamp/ref rows; attachment input rows belong to the preceding message. The
  exact opaque reference appears once rather than duplicating ref/link and embedded
  session/entry identities. Declared typed data retains full `ref`/`link`, session and
  entry identity, parent, role, timestamp, active-branch status, and attachment `inputRefs`
  (identity, name, MIME type, byte length). In a session that several people use, a
  `sender` row follows each user message; `isCurrentUser` says whether it was the user.
  It defaults to 25 chronological active
  branch messages; `branch: all` includes original inactive branches. `nextOffset`
  continues discovery, including pages shortened to keep metadata bounded.
- `messages.read` explicitly reads one exact original across Pi's full tree. It
  defaults to 4,000 characters, permits at most 20,000, and returns `nextOffset`
  for continuation. It never returns inline image bytes. Missing/non-message
  entries fail; no text search, current-context, or summary fallback is used.
- `sessions.read` reads a session's items in order from its integration's saved history, with tool
  calls and reasoning on request. It never opens a runtime. Only permanent chats can read the
  sessions behind permanent chats.
- `messages.present({ ref })` checks the existing message-read access boundary and returns
  only exact source metadata. Its successful Pi tool-result original projects a collapsed
  **Full agent response** disclosure, including after reload in permanent Project/global
  Chat. The shared transcript also presents exact message refs in assistant text,
  correlated replies, notification digests and subagent reports automatically, regardless
  of the authored link label; repeated refs within one part produce one disclosure.
  No assistant tool relay or additional completion notice/turn is required. Ordinary
  session-only and unrelated links remain navigation links. Source title, canonical link, entry identity, role and timestamp
  retain provenance. Expansion pages at most 20,000 characters through the existing
  reader; pages stay transient and do not enter model context. Formatting uses shared
  Markdown, with image loading disabled and attachment metadata explicitly uninspected.
  Missing/inaccessible originals show an explicit error and retry, never latest/summary
  substitution. Deleting the source removes evidence; this is not an archival copy.
  Presentation never changes source history, ownership, artifacts or resultDelivery.
  Regular producer originals are read directly through the stateless Pi disk adapter,
  not by assembling an agent or restoring a resolved worktree.
- `messages.open` delegates to `sessions.open` and its user-only, invoking-window
  navigation permission. The identical link remains manually usable when agents
  cannot navigate. Markdown preserves the `message` query through sanitization.
- Message links are agent- and Markdown-facing; the transcript has no per-message copy
  action. Navigation marks the exact visible message. If the source is on an inactive or Tool Prune
  branch, a bounded read-only original preview opens without changing the Pi
  branch or model context. Preview pages are transient, never Conversation entries
  or window snapshot data.

Pi remains the authority through restart, ordinary compaction and Tool Prune.
Deleting the source transcript removes its evidence; references do not promise
an independent retained copy. These operations address Project Sessions and permanent
Cake Chat originals, not private side-chat transcripts. Subagent navigation uses
`cake://subagent/<encoded-parent>/<public-handle>?message=<original-entry-or-part>`:
it opens the retained worker conversation under its parent and marks that exact
response, never a private Pi session or the recipient's serialized reminder. `messages.read` accepts the same
public ref with `?message=<Pi-entry-id>` and pages the worker's original from its retained
Pi session. Completion notices (`subagentCompletionMessage` in
`src/contracts/subagents/subagent-report.ts`) inline at most 4,000 characters of the final
answer, then an explicit marker with shown/total characters and this exact ref, plus a
"Full agent response" link; without a retrievable original they inline up to 16,000
characters and say the rest was not recorded. Truncation is never a bare ellipsis.
A follow-up to a queued or running worker joins its current run. The run sends one
report under one completion ID when its queued turns end, with the final answer of each
turn, oldest first, under the same limit and with its own ref. If the last turn fails or
is stopped, the answers before it are still sent, with how it ended. A steered message
shares the answer of the turn that read it. The worker record keeps only the run's input
IDs; `src/domain/subagents/subagentAnswers.ts` reads the answers from the transcript, so
a restart rebuilds the same report. Deferred
report list/read results expose this canonical `ref`; older reports without an exact
message identity link only the retained public conversation. Reminder wrappers remain
inspectable originals, but must not be selected as Full agent response sources.
A worker report cannot resume a stopped Project Session. A rejected continuation
becomes a pending report, including failures and aborts. A worker follow-up can
retain a stranded prior handoff this way without sending another continuation.
Human Resolve can retire an undelivered handoff from a settled worker once no
delivery is committing; the public worker handle still opens its read-only history.
Resolve does not enqueue a replacement report or replay that handoff on restart.
If Cake exits after saving a worker abort but before stopping its runtime, startup
retires those saved inputs and retains any owed abort report without running the
worker or resuming its parent.
Bounded investigators receive only explicitly selected exact references and expose
`messages.read` behind that allowlist, never broad discovery or navigation.

Attachments use `cake://session/<authorized-session-id>?attachment=<input-id>`.
This is the existing vault input identity, not a new attachment record. Markdown
preserves the attachment query; clicking opens a transient image or bounded text
preview through `sessionChats.readAttachment`, authorized for the named session.
No storage paths or contents are exposed by copying/opening a link into agent context.
File/input chips and previews expose **Copy attachment link**; message metadata retains
pinned `inputReference` identities from Project attachment envelopes. Message reads
strip those envelopes so reading a message does not implicitly read its attachments.
Message replies are the exception in the transcript UI: a mounted reply reads the
start of its authorized text attachment to summarize the quote and link to the exact
message in the vault owner's chat. Its copy-attachment action and agent-visible quote
are unchanged. Without a readable reply header the regular attachment link remains.

The contract and link codec live in
`src/contracts/conversations/message-reference.ts`; Pi entry projection lives in
`src/services/pi/runtime/message-references.ts`; domain controls and operation
help live in `src/domain/conversations/messageReferences.ts` and
`cake-message-operations.ts`.
