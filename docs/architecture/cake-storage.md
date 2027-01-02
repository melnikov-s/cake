# Cake storage ownership

Cake stores Cake-owned facts in versioned documents through focused Effect
Services. The integration owns its session files and credentials. Storage format,
location, and migration never change authority. Cake keeps its own copy of only one kind
of transcript content: [dialogue memory](#permanent-chat-memory) of permanent chats, project sessions and their workers.

## Storage roots

Cake resolves its persistent home once. The default is `~/.cake`; `CAKE_HOME`
replaces Cake-owned metadata and sidecar roots for tests and alternate installations.
Pi independently resolves its agent home through `getAgentDir()` (normally
`~/.pi/agent`, honoring `PI_CODING_AGENT_DIR`). Cake does not set that variable.
Primary Project Sessions use Pi's normal encoded-cwd session directory, or the
`PI_CODING_AGENT_SESSION_DIR` / startup `sessionDir` setting, with native cwd
filtering for shared custom directories. Tests must explicitly isolate both homes.

```text
~/.cake/
├── state/
│   ├── owner.sqlite               # Empty; locked by the backend that uses this directory
│   ├── application.json
│   ├── application.<id>.journal    # Changes since application.json was written; see Large documents
│   ├── appearance.json            # AppearanceStorage; Cake's appearance, which other devices follow
│   ├── builtin-integrations.json   # IDs of built-in integrations the user turned on
│   ├── todo-archive.sqlite         # ApplicationStorage; completed to-dos
│   ├── delivered-messages.sqlite   # DeliveredMessages; IDs of messages Cake took in, no text
│   ├── scheduled-messages.json
│   ├── plan-limits.json           # PlanLimitStorage; limits reached, with their reset times
│   ├── desktop-chats.json         # DesktopChatStorage; chats that this computer's window controls
│   ├── worktrees.json
│   ├── session-metadata/
│   ├── session-families.json
│   ├── session-families.<id>.journal
│   ├── disk-writes.json           # Counts per file for the last day; no contents
│   ├── recovery-intents/
│   ├── session-launches/          # Sessions that an agent is starting, until its call has a result
│   ├── session-bindings/          # Which integration owns each custom session, and its title
│   ├── integration-data/<id>/     # Private to one integration; Cake never reads it
│   ├── limited-shells/            # Programs that stop slow commands in permanent chats; made again when missing
│   ├── saved-images/              # Images that messages link to, from deleted checkouts
│   ├── session-cards/             # Cards Cake published in those sessions
│   ├── private-workers/
│   ├── session-coordination.json
│   ├── resolved-project-metadata/
│   │   └── resolution.json
│   ├── artifacts/
│   └── reviews/
├── prompts/                       # Model preset Markdown prompt files
├── widget-templates/              # WidgetTemplates; one folder per template, usable from every chat
│   ├── <name>/                    # SKILL.md, widget.json, the source and sample.json
│   └── .versions/<name>/<n>/      # Replaced and removed versions, the newest 20 per name
├── pi/
│   ├── review-sessions/
│   ├── widget-sessions/
│   ├── subagent-sessions/
│   └── global-chat/
│       ├── coordinator.sqlite     # Old Pi Durable history; imported once, never written
│       └── scratch/               # Neutral working directory for Cake Chat read/bash
├── source-builds/<checkout>/      # Builds that Cake made of its checkout; see docs/development/source-updates.md
├── logs/
│   └── worktrees/                 # <worktree name>.log: output of configured lifecycle commands
│       └── merge-batches/<batch>/ # One log per step of a merge check; deleted when the batch leaves the history
└── cache/
    └── artifact-projections/
```

This is an ownership-oriented root map, not an exhaustive file inventory. See
[Permanent chat memory](#permanent-chat-memory).

`cache/artifact-projections` contains disposable, read-only, digest-verified
exact-revision files derived from the authoritative artifact repository. Cache
files can be deleted or rematerialized at any time and never participate in
publication, lineage reachability, or garbage collection.

Cake-owned durable domain data and configuration—including registered Projects,
each Project's managed-worktree commands, and Project-scoped custom session workflow
columns and assignments—live beneath `state/` and follow `CAKE_HOME`.
Primary Pi transcripts and Pi configuration do not follow `CAKE_HOME`. Workflow status is independent from the Pi transcript and
Cake's resolution metadata. Electron's
`app.getPath("userData")`, with `CAKE_ELECTRON_USER_DATA` as its test override,
contains only window/renderer presentation state and machine-local Electron,
embedded-editor or browser-sharing data. That includes `remote-access-sign-ins.json`, the
[history of browser sign-ins](../development/headless-backend.md#signed-in-browsers), and
`remote-access-passkeys.json`, the public keys of the [passkeys](../development/headless-backend.md#passkeys). `CakePaths` resolves durable Cake locations and disposable
cache roots in main;
renderer code never constructs storage paths.

## Appearance

`state/appearance.json` is Cake's own appearance: what the Mac app shows, with the themes imported
there. It has only the values that were changed. Every other device follows it, setting by setting,
and keeps what was chosen there itself: a browser in its `localStorage`, a desktop connected to
another computer's Cake in its window state. A value that a device doesn't have follows Cake; a
value that it has is its own, also when both are the same.

Earlier builds kept the Mac's appearance in `window-state.json` and the to-do list layout in
`application.json`. The first start takes both over. Until the launcher has accepted the new build,
the old values stay in place for the previous one, and `imported` tells whether that build changed
them since. If `appearance.json` can't be read, Cake uses the defaults and refuses changes instead
of overwriting the file.

## Widget templates

`WidgetTemplates` owns `CakePaths.widgetTemplates` (`$CAKE_HOME/widget-templates`, default
`~/.cake/widget-templates`). The files are the only copy: nothing about them is in
`application.json`, no list is cached, and each call reads the folder. The commands that use them are in the
[artifact protocol](s4-artifact-protocol.md#cakes-own-widget-templates). Cake ships no template.

A template is a folder with the format of a skill that has a widget template: `SKILL.md` with
`name` (equal to the folder's), a one-line `description` and the instructions; `widget.json` with
language and source file; and the source. `sample.json` is the data of the example call; a folder
copied here by hand can lack it. An incomplete folder and hidden folders are not listed.

- **Names** are lowercase letters, digits and hyphens, up to 64. They are checked before a path is
  built. Files are read only if they resolve inside the template's folder, and previous versions
  are written only inside the root, also when something there is a symbolic link.
- **Saving** writes the new version to a hidden folder beside the current one. Then the current
  folder moves to `.versions/<name>/<n>`, with the next number, and the new one takes its place. If
  that fails, the current one moves back. If Cake stops between the two moves, the template is
  missing and `widgets.templates.restore` brings it back.
- **Version numbers** need no file: the current version has the number that it will get in
  `.versions`. A change names the version it is based on, which is compared in the same step.
- **Removing** is the first of these moves, so it can be undone too. **Restoring** copies a version
  back with all its files, and keeps what it replaces.
- Reads and writes run one at a time in the backend that owns this home folder.

Widgets hold their own copy of the program, so no change here reaches an existing widget.

## Model preset prompts

Application state stores model preset configuration and an optional absolute
`promptFile` reference. `ModelPresetPrompts` owns exact UTF-8 Markdown reads and
atomic writes under `CakePaths.prompts` (`$CAKE_HOME/prompts`, default
`~/.cake/prompts`). Prompt text is never saved in `application.json`.

Settings reads a file when opening the preset editor; saves and
`settings.presets.create` / `settings.presets.update` use the same domain operations
and files. `settings.presets.prompt` reads the current exact contents. Omit `prompt`
on update to preserve the file, or provide any string (including empty) to write
it. `promptFile` can select an existing Markdown file beneath the prompts root.
Each new prompt and duplicated preset gets its own file, independently of model
identity. Removing a preset leaves its file intact.

Sessions and bounded completions reread referenced files
when composing guidance; externally edited contents therefore apply to the next
prompt. Existing sessions resolve their selected preset identity against current
configuration, so old inline context in Pi history does not override a configured
file. Deleted presets retain their session context.

Application document migration 10 → 11 writes existing inline strings exactly,
including empty text, whitespace and line endings, before saving references. A
file-write failure leaves the inline application document intact and reports the
path. If migration stops after some files were written, those unreferenced files
may remain; retrying is safe and never overwrites them. References are absolute;
moving Cake home does not rewrite existing references.

## Pi configuration

Cake never copies or merges Pi credentials, models, settings, packages, or
resource directories. Extension switches in **Execution & resources → Automatic
extensions** use native global Pi `+`/`-` overrides and package extension
filters. They discover resources without installing packages or executing
extensions, affect terminal Pi too, and reload idle Cake runtimes (active
runtimes reload after their turn).

## Permanent chat memory

`ChatMemoryStorage` owns `state/chat-memory.sqlite`, the only Cake store for durable dialogue.
Permanent chats run on replaceable sessions. Project sessions and their workers contribute
public user and assistant text and intentional agent messages, not tool calls or results,
private reasoning, system prompts or copied context. The integration still owns the native history.
Memory is local, not a transport. Project session dialogue is available on demand, not added to
another session's baseline.

| Table                                                | Holds                                                                                        |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `messages`                                           | User and assistant text, and user comments. Never tool calls or automatic inputs             |
| `agent_messages`                                     | What the chat's agent and other agents said to each other, with a link to the original       |
| `subjects`                                           | Topics with their titles, and the IDs of to-dos. To-dos stay in their own storage            |
| `shown_turns`                                        | Background turns that showed a result with `messages.show-result`, and since when            |
| `started_work`                                       | The user's turn that a session or subagent works for, in the main chat only                  |
| `current_reports`                                    | Reports that were about what the user discussed when they arrived, with the user's turn      |
| `captured_reports`                                   | Turns about a report whose text is already saved, by its worker or an earlier turn           |
| `turn_subjects`                                      | Where a turn was filed before it had messages, and what the user opened to start it          |
| `sources`                                            | The ordinary sessions each chat or side chat ran on, their integration, and why started      |
| `notes`                                              | What happened outside the main chat, for its agent and its transcript                        |
| `chosen_configurations`                              | The model each chat or side chat was last set to                                             |
| `ephemeral_instructions`                             | The skills and temporary instructions of each chat or side chat, with the text of each       |
| `told_open`                                          | The chats and side chats whose agent was last told that the user has a subject open          |
| `side_chat_todos`                                    | To-dos created in a side chat, until a note reports them                                     |
| `project_sources`                                    | Session owner, originating subject, title, reconciliation checkpoint, fingerprint and status |
| `record_links`                                       | Additional subject memberships by stable message ID, without copying dialogue                |
| `retired_todos`, `retired_sources`, `erased_records` | Replacement topic or deletion markers and erased identities, without the erased text         |

Links to to-dos without messages open nothing. `discussedTodos.ts` keeps the IDs of the to-dos that have some
in memory: one indexed existence query when the first window subscribes, then a query only for a to-do that got its
first message or can have lost its last. Temporary triggers report every write, so a new write path needs no
code for this. Each window has one subscription (`projectTodos.observeDiscussed`), whatever it draws.

A project contains topics and to-dos. Each message has a primary subject; additional links
share the same record. Dates and titles are labels, never keys. Each My Session starts on its
own topic. Delegations and family children inherit the originating subject. The native entry
ID within the source, not its text, identifies an utterance; two identical requests can be distinct.

- A completed capture batch and its checkpoint commit in one SQLite transaction. Reconciliation
  resumes at committed boundaries. A gap or lost source does not discard earlier dialogue.
- Deleting a to-do normally keeps the subject as a topic. Explicit erasure removes exclusive
  dialogue, retains independent links, and prevents replay from resurrecting erased records.
  Neither choice edits the integration's files. Application storage commits the decision and
  removal together. Recovery applies pending decisions before importing sessions and only
  clears them after SQLite succeeds. Repeating the same deletion keeps its original cutoff.
- When a delivered report supersedes an assistant entry, SQLite keeps the original `m` ID as
  an alias for the `a` record, preserving its native reference and subject links. Both IDs
  check the same visibility and stop resolving when the last membership is erased.

### Recovery and resource bounds

`sessionMemoryRecovery.ts` subscribes before discovery. Startup, registration changes and
catalog resyncs enumerate sources, including resolved sessions. A session event reconciles
that source; there is no idle timer. `verified` refers to the observed source revision,
`unknown` to incomplete verification and `gap` to missing or incomplete evidence.

Pi reads 64 KiB chunks. A page closes at a safe record boundary after 128 records or
256 KiB; a single record above 16 MiB stops the scan with a gap. Equal file identity,
change time and size skip verified files. Same-file growth checks at most 8 KiB from the
start and end of the committed prefix before reading appended records. This cannot detect
an interior edit outside both samples made together with growth. Replacement, truncation,
same-size changes or mismatched samples trigger idempotent replay by native ID. Live Pi
capture awaits each committed entry before accepting another from that session.

An ordinary Pi fork has a hidden, session-specific boundary following inherited history.
Only subsequent speech belongs to the fork. A parented history with neither a verified
boundary nor an explicit through-entry reports a gap rather than exposing inherited text.

The built-in cold readers check file metadata before loading a changed snapshot. They
return all original messages at once, so the 128-entry commit limit bounds writes, not the
adapter's own memory. External readers without cheap revision evidence need to compare
saved pages. Recovery never starts an agent to read history.

### Permanent chat details

- A message's `key` makes saving repeatable. A user message is saved when the session accepts it,
  under its turn ID; the ID it gets in the session is added later. A repeated save never undoes a
  move to another subject.
- A user message also keeps what was attached: every comment with up to 300 characters of the text
  it was made on, and the names of files, images, quoted replies, widget items and selections from
  the editor or browser. `ChatMessage.attached` holds it for agents; the interface shows only `text`.
  Both are in the `text` column, with a divider that `ChatMemoryStorage` adds and removes, so one
  index finds either. Isolated attachments also name their `attachments.read` reference.
- A message that Cake cleaned up before sending also keeps what the user said, in
  `ChatMessage.original`. It is the last part of the same column, behind its own divider, so search
  finds the cleaned and the original words, and rows from before this need no migration.
- A session keeps the system prompt it started with, so that it stays cached. `sources.setup` also
  has the instructions and settings text the session was told. When that text changes, the next
  message carries the new version of the changed part.
- Everything the agent says is saved as soon as the message is finished, also before a tool call.
  `interim` marks what did not end a reply, including what a stopped reply had said. A fork never
  starts after an interim message.
- A turn moves as a whole. A reply goes wherever its user message is by then.
- The answer to a worker's report goes under the to-do of that session or subagent, else under the
  current subject. The agent can file it elsewhere with `memory.set-subject`. Only the user's
  messages, and to-dos the user opens, change the current subject.
- `agent_messages` is a table of its own, so that nothing that reads `messages` (the current
  subject, dates, headings, To-do Focus) can take an agent's words for the user's. `chatAgentMessages.ts`
  saves what a turn brought, as a turn of its own or in a batch, and what an accepted operation
  sent: assignments, corrections and replies. Lifecycle notices, receipts, reminders and scheduled
  messages are not saved.
- One communication has one `key`: its message ID, which a report has both alone and in a digest.
  A record goes under the to-do of the other session or subagent (`follows_turn = 0`), else it
  stays with its turn.
- `messages.show-result` accepts a turn only if `current_reports` has it and the user still
  discusses the subject of that `user_turn_id`. Cake decides when the report arrives, before the
  agent can file or link anything. Both tables name turns, so work follows when its turn is filed
  elsewhere or its topic becomes a to-do. An auto-merge outcome in a batch counts as a report of
  its session here, although it is not saved as a message.
- When a reply left a report undecided, Cake asks about it in a turn of its own, an `UpdateBatch`
  with `unseenAgents`. That turn gets rows in `captured_reports` and, judged anew,
  `current_reports`, but no `agent_messages`. What the agent showed or flagged is kept in memory
  only, until its reply ends.
- A report is saved in full, also when its session has files the user attached. `missing: withheld`
  marks older rows, from when Cake left that text out. Sender, time and link are kept, and `ref`
  still opens the original.
  `missing: summary` is a digest line from before Cake kept the report with it.
- A digest line carries the whole report (`CoordinatorDigestItem.report`) until the chat has it.
  `withoutSessionReports` removes it before the session gets the message.
- Side chat messages carry `side_chat_id` until they are merged. Until then only the side chat
  reads them. Closing a side chat leaves them that way.
- Merging a side chat and writing its note happen in one step. The note lists subjects and new
  to-dos, never the dialogue. Closing writes a note only if the side chat created to-dos. A note
  goes to the agent with the next user message, and `turn_id` then names that message. A message
  that waited in vain for its event leaves a note too, under the key `given-up:<id>`.
- A to-do's dialogue is shared: its project's chat also sees what Cake Chat filed under it.

### Running a permanent chat on ordinary sessions

`PermanentChatsLive` wraps the ordinary `CakeSessionRuntimes`. It answers for permanent chat IDs and
`<chat>:side-chat:<uuid>` addresses, and passes every other session through.

`permanentChat.ts` runs one chat on a chain of Pi or Claude sessions, its sources. The last one is
current. A source is opened like any session, with the profile `ChatSourceSession`. Its tools know
the chat's ID, never the source's.

- The chat keeps the queue. A source gets one turn at a time, plus steering. So a waiting message
  goes to whichever session is current when its turn comes, and is saved with that one. The chat's
  own recovery record holds unfinished inputs; startup skips the records of sources.
- `sources.setup` keeps the exact text Cake added to the system prompt, including the baseline.
  Every open sends that text again. Nothing is composed twice, so nothing before the newest message
  changes. To-do changes and notes travel with a message, inside `<cake-chat-context>`, which the
  transcript hides.
- Compaction is a new session with a fresh baseline and the user's message as it is, without a model
  call. `sessionEnd` decides it when a message is about to run: another model or integration, an
  expired prompt cache, the Active context limit, or [voice mode](../development/conversation-mode.md#project-chat-in-voice-mode)
  that was turned on or off in Project Chat. Another reasoning level keeps the session.
  This is the only place where the configured limit counts. A reply that crosses it ends in its
  session, and the next turn starts a new one, whoever starts that turn.
- The baseline ends with the latest messages of the chat, about 2,000 tokens at four characters each,
  or 6,000 in voice mode.
  `latestMessages.ts` takes whole messages from chat memory, newest first, and shortens the one that
  no longer fits: its start, its end and its ID for `memory.read`. The user's last message always
  comes along, with up to half of that more. Messages between agents, unmerged and merged side chats,
  and turns that the new session is about to get are left out. A side chat gets only its own.
- Memory saves a quoted reply as a reference to its attachment. The baseline reads the quote through
  the chat's own `attachments.read` and shortens it. `latest-messages-text.ts` indents what was said,
  as `memory-result-text.ts` does.
- The old session ends with its background work. `workStoppedBy` says what a switch would stop.
  `sessionChats.applyConfiguration` and `setModel`, which only the user's own choice calls, return
  that and change nothing until they are repeated with `stopWork`. `switchModel`, for triggers and
  agents, never asks.
- Only what the model holds and the start of voice mode end a reply early. If one of them happens between two steps, the source
  stops there. A new session gets the same request with what the agent wrote and its latest tool calls
  and results, and finishes the same turn. On Claude the same happens when a request is refused as too
  long. A source never compacts by itself: Cake turns that off in Pi and in Claude Code.
- While the new session starts, the transcript keeps the rows of the old one, and it never shows the
  repeated request.
- `modelContextLimit` is the model's window minus 50,000 tokens. The free part holds one more step:
  Claude Code refuses a request within 23,000 tokens of the window, and one large tool result adds up
  to 25,000. A window under 200,000 tokens gives up a quarter instead. `activeContextLimit` is the
  configured limit, or this one if it is less. The chat, the Context dialog and the settings use it
  for the next message.
- The transcript is read from the sources, newest first, page by page. If a source's file is gone,
  its saved dialogue is shown.

`chatMemory.ts` in the domain layer joins subjects with the to-do lists and chooses the subject a
new message continues. `chat-memory-prompt.ts` writes the baseline of a new session and the note
on each user message. The baseline is written once per session, so the cached prefix stays the same.

The agent works with memory through the operations in `cake-chat-memory-operations.ts`. They exist
only when a chat's runtime options carry a `chatMemory` control, made by `makeChatMemoryControl`
from the caller's scope and its executing turn IDs. Project sessions may only consult their own project,
including direct ID reads and SQL. They can refile only their own turns. `memory.outline` lists subjects
and sources, `memory.related` lists a message's memberships, `memory.link` adds a membership and
`memory.health` reports source coverage. Unmerged side chats remain private.

A Project Chat's read-only subagents get `memory.search`, `memory.query`, `memory.discussed` and
`memory.read` from `makeProjectMemoryReads`, with the scope of a session in that project. They
cannot file anything, and side chats stay hidden even if a side chat started the subagent.

- `memory.set-subject` files the executing user message. `todos.create`, `todos.promote-topic` and
  starting work on a to-do file it too. `sessions.create` names its to-do with `todoId` or makes one
  with `newTodo: true`. If it says neither and the current to-do could take the session, Cake asks
  instead of choosing.
- `memory.search`, `memory.query`, `memory.discussed` and `memory.read` default to the Project
  Chat's own project. Global Cake Chat must name one. Days are local to the user's time zone, so a
  day can last 23 or 25 hours.
- `textSearch` turns a search into an FTS5 expression: words, `"phrases"`, `+required`,
  `-excluded` and `begin*`. Everything else is text, so no search is a syntax error.
- `memory.search` lists at most 5 messages between agents, unless `roles` asks only for them, so that
  long reports never push out the user's words. A match is one line with a short message ID.
  `memory.read {messageId}` has the whole message, also after the original is gone.
- Reading a subject preserves intentional repeats. Withheld texts are empty, so all
  notices about one agent's withheld reports count as the same.
- `memory-result-text.ts` writes these results as lines instead of JSON. What someone said is
  indented or escaped, so that no message can pretend to be another one.

`memory.query` runs an agent's own SELECT. The database holds every chat, so the SQL never
runs on it:

1. `chatMemorySql.ts` starts `chat-memory-sql-program.ts` in a process of its own, with Electron as
   Node and an empty environment.
2. SQLite prepares the SELECT on a locked, empty schema. The authorizer records which tables it
   reads. The program builds a separate in-memory database for execution, loading subjects and
   chronological message keys only for referenced tables.
3. A read-only transaction on a separate connection serves the keys and point reads from the same
   snapshot. Only fixed Cake SQL runs there. Both reads use `inMemory` and exclude current turns.
   Virtual columns fetch public fields on demand, one message at a time, with withheld text removed.
   Only FTS queries build a scoped external-content index, which must tokenize every visible body:
   sharing the global index would disclose private terms and statistics.
4. On both in-memory databases, before compiling agent SQL, `limits.attach = 0` blocks attachments,
   `query_only` blocks writes and the authorizer allows only reads, not direct calls to the point
   reader. The process has one SQLite hard heap limit across all three connections.

Tables and columns come from `memoryTables`, which also writes the operation's help. A
result ends at 200 rows or `maxChars`, and says so. Cake kills the process after 10 seconds or when
the call is cancelled; if Cake is gone, the process ends itself. Two queries run at once. A query
needs Node 24.10 or later for the authorizer, and is refused on an older one.

`memory.recall` (`memoryRecallAgent.ts`) runs a temporary agent on the memory recall
model from Settings, or on the utility model if none is chosen:

- `temporary-agent.ts` runs it in memory through `runIsolatedSession`, with only the tools and
  instructions it is given. It creates no session or to-do, and its searches are not saved. The
  question and the answer are saved as messages between agents, like those of a subagent.
- With `background: true` the lookup is a subagent handle (`memoryLookups.ts`) without a session, so
  a subagent's delivery, stop and restart recovery apply. Its record holds the question and the turns
  that asked it, but not the answer: an answer that was not delivered before a restart is looked up
  again. The handle is released as soon as the chat has the answer.
- A widget that a named model builds is such a handle too (`widgetBuilds.ts`), but with a private session.
  Its record's `widgetBuild.report` appears once the widget is published, so a restart can still
  deliver it. Without a report, the restart says that nothing was built. Its history row has
  `builtWidget`, which keeps the session out of chat memory.
- Its tools are the four read operations above, on the `chatMemory` control of the chat that asks.
  So it sees what that chat can see.
- After each search, Cake adds up to 5 matches that are newer than all those listed, because the best
  matches are often old and decisions change.
- Its fifth tool, `answer`, ends the work. Cake looks for each quote in the message it names, ignoring
  spacing, emphasis and typographic marks, and returns the passage as the message has it. Wrong
  quotes go back to the agent twice, then they are left out and counted.
- After 16 lookups, 150,000 characters or 60 seconds, the tools only say to answer now. After 120
  seconds the call fails. Cancelling the call stops the agent.

The order in which the composer recommends a project's to-dos comes from the agent of its Project
Chat, with `todos.recommend`. No other agent or background run ranks them.

- The project saves that order, the to-dos put off and the skips. What the composer shows is derived
  from them and the to-dos by `recommendedNext`, in the backend and in every window. It is nothing
  while a to-do needs attention.
- A to-do that the user opened is left out while its message is in the chat's queue or being
  answered. That is read from the open chat (`LiveSession.openedTodoIds`) and not saved. The to-do
  is put off only when that turn ends, so removing the message from the queue leaves the order as it was.
- The chat's current subject is left out too. It is read from chat memory (`currentSubjects` in
  `projectActivity.ts`), so it is known before the chat is open. It is not saved with the order.
- Each entry has the revision of the to-do that the agent judged. If the to-do has another one now,
  or the entry has none, the entry keeps its place but shows the text of the rule in
  `todo-recommendations.ts`. That rule also orders the to-dos that the agent did not rank.
- Each to-do has `describedAt`, when its Latest update was last written. The agent gets it with the
  linked sessions that were active since then or are resolved, because that changes no revision.

- `sessions.read` with a message ref reads the session behind it through its integration, with tool
  calls and reasoning on request. If that session is gone or was imported, it returns the saved
  dialogue and says so. `sessionTranscripts.ts` serves it for every session, not only for chats.

The interface reads the same memory and saves nothing of its own.

- `chatTranscript.ts` labels the rows of a source with their subjects, on the current page and on
  older ones. `ChatMemoryStorage.changes` announces every write, so a heading changes at once when
  a message is moved, a topic is renamed or a side chat is merged.
- `sessionChats.chatSections` indexes the messages of all sources for the section navigator, with
  the page each one is on. `projectTodos.focus` reads the dialogue of a to-do or topic from every
  chat and session it was discussed in.
- A message sent with a to-do or topic open carries `openSubjectId`. It is an ordinary message of
  the chat, filed under that subject. The `<cake-subject>` note with it tells the agent what is
  open, and the first message after that says that the user is back in the full chat. Opening and
  leaving send nothing. The note is in neither the transcript nor chat memory.
- `usage.chatContext` in a snapshot holds the limit and whether another model waits for the next
  message. The meter adds the tokens and cache of the current source, and asks `sessionEnd` what
  the next message will do. The inspector lists subjects with `sessionChats.chatSubjects`.
- A side chat that could not fork gets the message it was opened on in its system prompt.

### Importing dialogue from Pi Durable

Permanent chats used to run on Pi Durable, with a `coordinator.sqlite` per chat.
`importDurableChats.ts` moves their dialogue into chat memory, once per chat, in the background
when the backend starts. It only reads the old files and leaves them on disk.

- `DurableChatImports` runs one import per chat and process. `PermanentChatsLive` waits for a chat's
  own import before it opens or reads the chat, and starts it if its turn has not come yet.
- The imported messages and their source, marked `pi-durable`, are written in one transaction. The
  source is how the next start knows that the chat is done.
- A failed import is logged. The chat opens without its old dialogue, and the next start tries again.
- An imported message keeps its old ID, so existing links to it work. Labelled messages go under
  their to-do or topic, and older ones under one topic per day. Tool calls, reasoning, images and
  side chats that were never merged are not imported.
- The model and reasoning level the chat used move with it, and its next session starts with them. A
  choice the user made since is kept. Without a usable old model, the chat uses the default, and the
  reason is logged.
- Those side chats stay in the list and can be closed, but opening or merging one fails with an
  explanation. Their IDs end in a number instead of a UUID.

## Images from deleted checkouts

Agents show screenshots by their path in a checkout, which cleanup deletes. `SavedImages` keeps
copies in `state/saved-images/`. A copy's file name is the SHA-256 of the absolute path that the
link names, so messages keep their text and there is no index. Image reads try the original file
first, then the copy.

- Only images inside the checkout that a message shows or links to are copied. The messages come from
  the sessions that worked in the checkout, their side chats and subagents, the other members of
  their families, those families' Workboards and all permanent chats. Sessions are read
  through their integration's history, a page at a time, and nothing of their text is stored.
- A link to a missing file, and a session that its integration no longer has, are skipped. A session
  that cannot be read, or a copy that fails, keeps the checkout.
- The copies take at most 1 GB. Saving more deletes the ones saved longest ago. A checkout whose
  linked images alone exceed the limit stays.

## Focused storage Services

Cake does not expose a generic `get(key): unknown` persistence service. It uses
focused Services such as:

```text
ApplicationStorage
WindowStateStorage
WorktreeStorage
ReviewStorage
ArtifactStorage
SessionArchiveStorage
```

Each Service owns:

- the data it is permitted to store;
- current Effect Schemas;
- version envelope and sequential migrations;
- file or repository layout;
- atomic-write and concurrency behavior;
- typed read, migration, and write failures.

They may share internal `FileSystem`, path, JSON, content-addressing, locking,
and atomic-write helpers. Domain operations use focused storage Services rather
than those helpers.

## Versioning and migration

Every standalone Cake-owned stored document has an explicit envelope. This does
not redefine Pi's JSONL format:

```ts
interface StoredDocument {
  readonly version: number;
  readonly data: unknown;
}
```

Loading is:

```text
read file
→ parse envelope
→ migrate one version at a time
→ decode the current Effect Schema
→ return the current typed value
```

Saving is:

```text
current typed value
→ encode through Effect Schema
→ add current version
→ write a temporary file
→ atomically rename
```

A storage Service owns migration policy between stored versions. Domain code
and renderer Stores receive only the current type. Unknown future versions and
unmigratable documents produce typed failures and use the owning feature's
explicit recovery policy; they are never silently reinterpreted.

Versioned files are the default. Introduce a database only when a concrete
capability needs cross-record queries, multi-entity transactions, indexing,
high write concurrency, or scale that files cannot support.

### Large documents

`application.json` and `session-families.json` hold the records of every project and session and
change thousands of times a day. Above 32 KB, `internal/journaledDocument.ts` stores such a document
as a snapshot and a journal:

```text
session-families.json            {"version": 14, "journal": "<id>", "data": …}
session-families.<id>.journal    <checksum> <patch>     one line for each update
```

Loading applies the journal to the snapshot. A save compares the new data with what is stored,
appends the difference and syncs it. A save without a difference writes nothing. Once the journal is
as large as its snapshot (at least 1 MB), the next save replaces both. A smaller document has no
journal and is replaced as a whole, which costs the drive about as much as a synced append.

| Situation                                              | Result                                                                                |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Crash during an append                                 | The unfinished last line is dropped and logged. Everything before it is kept          |
| Failed append                                          | The save fails. Its bytes are removed and the removal is synced                       |
| Failed removal of those bytes                          | Every later save and sync tries it again first, and fails until it succeeds           |
| Crash while the snapshot is replaced                   | The old snapshot still names the old journal. A new one starts with an unused journal |
| Directory sync fails after a snapshot was replaced     | The old journal is kept, in case the rename is lost                                   |
| The filesystem cannot sync directories, or Windows     | The document is saved as a whole each time                                            |
| Damage before the last line, or a missing journal      | Loading fails. Cake never continues with older data                                   |
| Another program replaced a file while Cake was running | Session records are read again. Application state is saved as a whole                 |

A checksum covers the snapshot and all earlier lines, so a line fits only its own history. Each
patch is applied to the stored data and compared with the new data before it is appended. If they
differ, the document is saved as a whole instead.

If both an append and the removal of its bytes fail, Cake continues with the older data. Exiting
before the removal succeeds can leave the failed change in place. For a completed to-do that is safe:
the archive deletes the generation which that change names only after a successful sync, and a sync
removes the change first.

Only a snapshot with a journal has application version 13 or session family version 14. The data is
that of versions 12 and 13. An older build refuses the higher number, because it would ignore the
journal. Until [an update is accepted and used for the next
start](../development/source-updates.md#restarting), the new build starts no journal, so that the
previous build can still read what the new one saved. It goes on with a journal that already exists.

To read a document outside Cake, apply its journal; tests use `tests/helpers/state-document.ts`. Do
not edit a snapshot that names a journal: remove `journal` as well, and with it every change saved
since.

### One backend for each state directory

A second backend with the same `CAKE_HOME`, such as another desktop profile or a standalone backend,
would overwrite records and delete journals in use. `StateOwnership` therefore holds a lock on
`state/owner.sqlite` for as long as the backend runs. A second backend fails to start and names the
directory. The system releases the lock when the process ends, also after a crash. Builds from before
this lock do not check it, and file locks may not work on network drives.

### Completed to-dos

From version 12 on, the application document keeps the open items of each Project and global
Cake Chat in `application.json`. The 1,000-item limit applies to open work,
including snoozed items. Completion moves the item to `todo-archive.sqlite`
without a retention limit. Reopening moves it back. Indexed ID, session and
link lookups do not enumerate completed tasks. Only an explicit archive query
accesses a page of history.

Before restoring a Project Session, Session Family or native Side Chat, Cake
persists the IDs of its automatically completed to-dos in each affected list.
A failed intent write or sync blocks the restore. A metadata join that overlaps
an authority change is repeated before its result can be committed. On startup
and during the existing backend deadline pass, Cake checks pending IDs in
bounded batches as open slots become available. It keeps unknown links pending,
clears unused intent if the session stayed resolved, and never reverses Human
Done. Recovery needs neither an open Workspace nor a scan of completed history.

Migration from version 11 validates the inline lists and stages all completed
rows before replacing the document. A v11 session restore could have stopped
before even a reminder was recorded. Migration therefore keeps a temporary
checklist of just task ID, revision and session IDs for session-linked automatic
completions. Backend startup checks up to the old 1,000-item list limit against
session metadata. Only confirmed reopens fetch payloads, at most 50 per pass.
Later passes rotate through up to 50 deferred or unknown entries per list.
The checklist shrinks in the same commit as repair, never grows with new work,
and is not consulted by ordinary list or search requests.

The application document's per-list
`archiveRevision` selects a committed SQLite generation. During an edit the old
generation remains readable until the saved document selects the
new one. On restart an absent database or missing referenced revision is an
error, not an empty archive. A Project removed and later registered at the same
path does not inherit the old list.

SQLite marks a list's first generation provisional in the same transaction as
its rows and links. Before the next archive transaction or removal of a list,
Cake protects every first generation selected by the current document. Only
unselected provisional copies from an interrupted or failed first write are
reclaimed. Committed lists are not reclaimed when a Project is removed.

SQLite staging uses rollback journaling with `synchronous=EXTRA`. While an
archive is referenced, Cake syncs the temporary application document before
rename and the state directory afterwards. A failed directory sync after rename
is logged: the new document is already visible and must still be published.
Before retiring any previous generation, including after restart, Cake syncs
the current document and directory again; a failure blocks cleanup. A restore
that depends on a saved intent also requires a successful sync before changing
session state.

These barriers depend on local filesystem and device support for atomic rename
and `fsync`; they are not a guarantee against hardware or filesystem failure.
Node does not expose the directory sync needed here on Windows. Cake starts no
journals there, and the file sync and process-crash recovery apply, not a
power-loss guarantee for rename.

Back up and restore the state directory **as a unit with the backend stopped**.
Do not restore just the JSON file, pair it with a database or journal from another point
in time, or use an older Cake build with the new document.

## Workflow recovery boundaries

One backend process owns Cake's storage and live coordinators. Desktop IPC and
network endpoints may share that acquired backend. A second backend on the same
state directory [fails to start](#one-backend-for-each-state-directory). The
stores themselves do no cross-process locking.

Atomic file replacement protects one document. It does not atomically combine
Cake metadata, a Git checkout, and a Pi transcript. A database transaction over
Cake records would not make those external systems part of the same transaction
either. Domain workflows own semantic completion and recovery; scoped capabilities
own live operation state, and storage Services own durable records.

The following summarizes existing contracts rather than adding a generic recovery
framework or an exactly-once guarantee:

| Workflow and owner                                                       | Acceptance or commit boundary                                                                                                                                                                                                                                                  | Recovery and retry boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Family child creation — `sessionFamilies`                                | Child identity and request correlation persist before the initial Pi prompt; creation completes at turn acceptance, not task completion                                                                                                                                        | The same request returns the child identity; a failed launch retains a materialized child, while a reservation without a transcript is removed. See [family membership](./session-family-contract.md#membership-invariants).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Worktree landing — `worktreeLandings` and its process-scoped coordinator | Accepted work owns a repository queue slot independently of renderer lifetime                                                                                                                                                                                                  | Queue position/progress are process-local; persisted conflict/squash-message pauses can be adopted, and merge-and-resolve intent remains durable until completion. See [worktree ownership](./effect-architecture.md#filesystem-git-worktrees-vs-code-and-terminals).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Merge queue — `mergeQueue`                                               | A session waits while its ready declaration has `queuedAt`. `stopNoticeId` on it names the notice of a stop that Project Chat was told of. The batch checkout’s worktree record keeps `publishing` from before Git moves the target until all receipts are written in one save | `merge-queue.json` keeps the last 50 batches per repository, what is held, the sessions that repair a stopped or paused queue, each paused batch with the target commit that failed (`paused`), the last 50 merges per repository that did not go through the queue (`outside`), for each project the latest merge after which its command has not finished (`afterMerge`), and only paths of check output, with the last [status and link](../agent/auto-merge.md#status-and-link-of-a-check) of each step. A batch also records its agent, its repair and what that agent let count. Its `running` has each batch that has not ended: who started it, its declarations, replayed commits, what finished checks showed about exact commits and commands, and any running check with its process ID and start time. The next run of Cake goes on from there, unless the batch already had an agent: that batch ends as interrupted, and its work starts again. Files from before `paused`, `outside` and `afterMerge` load without them. Files from before `running` load without it, and their unfinished batches start again. How a check ended is in its own folder in the Git directory of the batch checkout, and goes with that checkout. Timers, an agent’s decision, stopped batches and a merge manager’s choice, earlier findings and results are process-local. `publishing` names who started the batch. It is finished if every session still waits and that starter may still decide, and undone otherwise. See [merge queue](./effect-architecture.md#merge-queue). |
| Result reporting — response journal and delivery worker                  | Recipient transcript receipt, not queue insertion, confirms handoff                                                                                                                                                                                                            | Durable outbox intents retry with stable message identities and Pi consumption receipts. Active Project work is reconciled before interruption notices; digest receipts prevent reattaching an already-admitted update.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Scheduled Project messages — scheduled delivery workflow/storage         | The durable intent remains cancellable until delivery; normal Pi admission is the handoff                                                                                                                                                                                      | Pending schedules persist; after handoff, primary-session admission recovery retains unfinished input intents. This is not a general idempotent command bus.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Permanent chats                                                          | Chat memory, the current session, and a recovery record of unfinished inputs                                                                                                                                                                                                   | Startup offers unfinished inputs again. See [permanent chats](#running-a-permanent-chat-on-ordinary-sessions).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

Surviving a client disconnect is not the same as surviving a backend restart.
A lost acceptance receipt is uncertainty, not proof that an operation failed.
Messages resolve it by their sender's ID: `state/delivered-messages.sqlite`, owned by
`DeliveredMessages`, records the ID, chat, operation and turn ID of each message Cake took in,
never its text, for 60 days. A message the sender took back is recorded without a turn ID, so a
late copy is refused. The record is written just after the agent accepts a message; for a stop in
between, the agent's own input receipts and chat memory answer instead. If the file cannot be
opened, repeats are recognised until Cake restarts. Other mutations are never repeated.
The focused contracts own the detailed recovery policies and limitations.

## Renderer snapshots

r-state-tree snapshots serialize renderer-owned application state:

```text
explicit snapshot fields
→ r-state-tree snapshot capture/change observation
→ Client.windowState
→ WindowStateStorage
→ versioned file
```

Typical persisted values include:

- selected Project and Cake Session references;
- sidebar, panel, and workbench state;
- staged unsent chat;
- composer drafts ([unsent input](./README.md#unsent-input)) and selected settings;
- loaded-session references where needed for restoration.

Do not persist:

- Pi transcript or message projections;
- Pi resource catalogs that can be reloaded;
- live operation, loading, or streaming state;
- Fibers, Scopes, Streams, subscriptions, timers, or handles;
- terminal output or PTY resources.

Hydration order is mandatory:

1. main reads and validates the stored document. Window state carries no
   migrations: a document from any other version fails to load and the renderer
   starts from the fallback below;
2. renderer bootstrap selects an explicit fallback if loading or snapshot
   validation fails;
3. the renderer mounts the r-state-tree Root Store once with the complete
   snapshot;
4. Store effects activate only after that one-time hydration;
5. bootstrap attaches the external Model observer and a scoped, debounced
   `onSnapshot` observer that persists future Store commits through
   `Client`.

A save replaces the whole document, so what triggers one and what it holds are both limited:

- changes are saved after two quiet seconds, or five seconds after the first of them. Quitting,
  closing or reloading the window saves at once;
- a snapshot equal to the last saved one is not written again;
- navigation histories keep 200 visits, and a visited Project Session without a draft or changed
  preference leaves only its target.

Window persistence is not a Store and never applies a storage value to an
already-mounted Store. Storage-to-Store flow occurs exactly once at mount;
afterward the flow is only Store snapshots to storage.

Defaults must never overwrite a saved document before hydration. Projection
Models reconstructed from authoritative Streams are excluded from the window
snapshot.

## Pi-owned storage

### Regular Pi sessions

Regular-Pi Session history remains authoritative in Pi JSONL. Its Service calls
receive the applicable roots and Working Directory explicitly. Cake accesses
transcripts only through Pi APIs; it does not tail, parse as an application model,
or write Pi JSONL directly.

Project Sessions create, continue, inspect, and fork beneath Cake's configured
Pi session roots. Resolving a settled session disposes its live runtime and
atomically updates Cake-owned resolution metadata. Restoring or messaging it
clears that metadata before Pi opens it. Neither operation moves or modifies
the Pi transcript. Pi remains the transcript-format and session engine authority.

`state/resolved-project-metadata/resolution.json` is a versioned index of resolved
IDs keyed by their normal session directory. A permanent chat has no
resolve/archive lifecycle.
Backend updates are serialized and atomically replace the metadata document.
Catalogs read the IDs once per listing and exclude resolved sessions before
opening Pi transcripts to derive titles; no LSM, transcript scan, or second
transcript database is needed. Project routing records retain the original
Project, Working Directory, and worktree name, but are not a second resolution
authority.

Former Project Session archive roots are migration input only. Storage records each archived
session as resolved before moving its original file back to the normal root;
retries preserve status and reject destination collisions instead of overwriting
files. Project archive migration v2 also uses retained routing records for
retired worktrees. No new resolved transcript files are created in archive roots.

Session Family identity, parent membership, direct-child creation order, fixed
Project and Working Directory bindings, and creation correlation are Cake-owned
and stored in `state/session-families.json`. The document never stores messages,
assignments, transcript history, or a competing resolved-state list.

Scheduled messages are Cake-owned delivery intents stored in
`state/scheduled-messages.json`. A target is a Project Session, a permanent chat, or
a native Side Chat; an agent that omits the target schedules to its own conversation.
Cake persists an occurrence ID before admission. Pi owns the resulting input and
turn. A one-off intent is removed when Pi acknowledges consumption. A recurring
intent keeps its ID and schedules its next occurrence one interval after consumption,
until canceled or past its optional end time. Scheduled delivery is not user input:
it never carries passive notices waiting for the user's next message.

A scheduled message can wait for an event instead of a time: a plan's limit or its reset,
the end of a session or of a named group, or a check script that prints something. The
record then has a `trigger` with its condition and what it remembers: the ID of the last
event, so that one event never counts twice, and the last run of a check. A due record
keeps what set it off, the model to change to, and while a plan is out, the `hold` with the
reason. A record without text only changes the chat's model. Triggers of automations use
the same condition and state, inside the automation's own files.

When `until` passes without the event, `triggers/givenUp.ts` saves a notice for the chat and then
removes the record. The notice has the record's ID, so a second try after a crash adds none. A main permanent chat gets a note. A side
chat or Project Session gets a passive notice with a `title` and no `crossSession`, which shows as a
notice and not as a message. Neither wakes the agent. `trigger.fired` marks a repeating message that
was sent before: its end was planned, so it leaves no notice. Canceling leaves none either.

`state/plan-limits.json` has one entry for each plan that ran out: the limits reached and
their reset times, as the provider gave them, and the IDs of the last 200 turns that the limit
ended, so that only a refused message goes out again. `refusedSessions` has the last refusal of
each of the last 200 sessions, with its time, model and reset, so that the owner of a delegated
session hears why it stopped. It has no usage history. A plan is back when
all its limits have reset, or when it answers.

`state/desktop-chats.json` has the IDs of the last 200 chats and sessions that a window of this
computer's Cake controls. After a restart, the first window gets them back, so that a turn that
goes on by itself can use the desktop. A browser or a remote desktop is never saved there, and a
chat that one of them took over from the desktop is removed.

A human Side Chat merge waits for both chats to finish their accepted work. After
importing the dialogue and before resolving the Side Chat, Cake atomically moves its
schedule records into the main chat without changing their timing or provenance.
Any unreconciled occurrence still checks the old chat's Pi receipt before the worker
can deliver to the new owner. If the schedule write fails, the Side Chat stays open
and the transcript import can be retried without duplicating dialogue.

### Titles of custom-integration sessions

A session's binding also keeps the first line of its first message as `fallbackTitle`. The session
list shows it until the session has a name. Without a Utility model that may be always, and the
list would otherwise show the session ID.

### Cards in custom-integration sessions

`state/session-cards/<sha256-of-session-id>.json` proves which questions, visuals and widgets
Cake itself published in a session whose transcript belongs to an integration, and which
messages Cake sent there by itself. A card has the tool call ID and either the question with
its validated answer, or an artifact pointer. A message has its turn ID and its source: the
subagent's ID, task, status, model and usage for a report, a title and link for an agent's
update, the Workboard entries, or for a batch of updates where each one starts and ends in the
message. A turn in which the agent called `messages.show-result` has a card with that call's ID. No card
has message text or an artifact payload. Pi sessions keep the same facts as custom entries
in Pi history and have no file here. A permanent chat has one file for each such session it has
run on. Artifact cleanup counts these sessions and pointers as
reachable. Permanent session deletion removes the file. A file that cannot be read is never
overwritten: the conversation opens with a warning instead of cards, and artifact cleanup stops.

### Primary-session restart recovery

`state/recovery-intents/<sha256-of-session-id>.json` retains accepted unfinished Project
Session, private worker and permanent chat inputs, their stable identities, and target bindings.
Admission commits this intent before starting Pi. Each versioned file belongs to one session;
reads and updates do not parse or rewrite other sessions' journals. It retains only unfinished
input envelopes, never a second transcript; settlement removes payloads and keeps the visible
terminal outcome and required delivery receipts. Permanent session deletion and explicit worker
close/expiry remove their recovery documents. Ordinary runtime release does not.
`background` says that an agent left a command or agent running after its turn. Startup opens such
a session even without unfinished inputs, only to report that work as lost.
Blocked recovery retains its diagnostic and obligations rather than displaying a fake running status.
`state/session-coordination.json` separately retains message/thread correlation metadata,
closed state and outcomes, with no message bodies.

Backend startup reconciles journaled active and previously blocked sessions, including background sessions without
an open renderer pane. It does not start idle chats. Regular Pi's own custom entries identify
consumed inputs. Saved completed responses settle the original obligations without a new
model request; unconsumed ordinary inputs are restored once. Reconciliation stops at the
next run's input, while steering inputs consumed before the same answer share that answer. Interrupted generation or saved
tool-result boundaries get a contextual continuation, not a replay of the original prompt.
A failed reply ends the turn unless Pi's `context_edit` left it out, which Pi saves before it waits
to retry or makes room after a context overflow. Such a turn continues. If it ends there after all,
through a stop or because Pi couldn't make room, Cake adds a `cake.retry-abandoned/v1` entry with
the reply's ID, as Pi saves nothing that tells this from a crash.
An unresolved tool call or ambiguous command handoff continues through hidden agent-visible
recovery context, identifying the call/arguments or command and the uncertain persistence/effects.
The agent inspects current state and verifies effects before proceeding; Cake never blindly
replays the unfinished tool or command and does not ask the user to review a generic recovery
warning. Manual Continue supplies the same context. Only a concrete necessary question belongs
with the user when inspection cannot establish a fact. Continuation keeps the original turn's
completion obligations; it is not a new user stop. Missing transcripts, unavailable locations
and corrupt metadata remain actual recovery failures, not permission to replay original work.
Deliberately stopped queues are restored paused and wait for the next user input. Failed recovery
of a stopped queue does not turn it into automatically resumable work. Queue edits update the
recovery intent before acknowledging.

Cross-session inputs use the message ID as the admission ID. An already consumed or pending
identity is not delivered again.
Automatic reports use a separate deterministic message ID, never the worker's originating
input ID, so recipient settlement cannot overwrite the worker's obligation. Queue withdrawal
matches the recipient admission ID recorded by the delivery journal.
Digest status updates remain next-user-input-only, and the admitted recovery record retains
receipt IDs to reconcile a crash between user admission and outbox removal. One backend
serializes digest preparation through admission, not through the model response.

These guarantees apply to new admissions under this implementation. Old process-local queues
cannot be reconstructed after they have already been lost. Queued extension commands
and native subprocess lifetimes retain their
separate recovery limitations; this journal does not turn them into replay-safe operations.

### Session launches that Cake closed in

`state/session-launches/<sha256-of-session-id>.json` holds what `sessions.create` or
`session.create` was asked to start: the prompt, model, name, to-do and requester. Cake saves it
before the first step and removes it when the call ends, also when the user stops the call. Git
branch and worktree are added as they are made. If Cake quits or crashes in between, the next
start finds the file. `sessionLaunches.resume` then does one of these:

- No prompt in the recovery journal: it runs the same launch again with the same session ID. A
  worktree whose setup had not finished is made again.
- The prompt is in the journal: it adds only the missing to-do. The journal resumes the turn.
- It can't tell, because the integration has no `recover`: it does not send the prompt again.
- The launch fails: it removes the worktree, branch, session and to-do link.

In each case the calling agent gets one message with the outcome, and with the session ID
unless the launch was undone. The prompt's message ID is the session ID, so the usual receipts prevent
a second delivery. Widgets have no chat and automation runs end with their turn, so neither gets
a message. `sessions.fork` does not use this file.

### Private-worker restart recovery

`state/private-workers/<sha256-of-handle-id>.json` stores stable worker/parent identities and locations, model
and tool policy, exact forwarded attachment metadata and message references, unfinished
input envelopes, and completion-delivery IDs/dispositions. It stores no transcript parts
or tool outputs. Detailed worker history remains in Pi's subagent-session files, including
Cake Chat investigations previously held only in memory. Attachment grants remain in the
input vault; startup rebuilds each worker's exact message-reference allowlist without reading
source bodies or widening access.

Startup restores handle metadata before resuming parent inputs and releases worker continuations
after parent recovery admission. Terminal handles whose reports are already acknowledged acquire
neither parent nor worker Pi runtimes until the handle is used or its parent is observed. Shutdown
never turns these workers into aborted results. Completed replies are projected from Pi without
another model call. A report queued in a busy Project Session is not acknowledged until Pi has
appended its custom message; shutdown before that receipt leaves the worker's durable disposition
pending for retry. Stable completion IDs suppress retries after consumption. Worker notification
policy has one in-memory owner and is persisted with the current completion state. Missing transcripts
produce a visible worker failure. Unfinished tools continue with the same agent-owned inspection
context as Project Sessions, preserving exact capability grants rather than replaying the call.
For continuation:none, `notified` means the reporting inbox durably owns the compact handoff,
not that its content was communicated. Inbox admissions retain pending intent; explicit
`sessions.reports.acknowledge` receipts reference already-visible Pi assistant parts, or the
to-do that told the user, and suppress further replay. Pending handoffs retain worker provenance independently of memory
summaries. Handling drops the temporary payload, retaining only IDs/disposition/evidence;
no second transcript is kept. See the quiet-worker contract in `session-family-contract.md`.
Explicit close and idle expiry remove the durable handle; they do not erase Pi history.

Startup checks all restart-recovery documents before any automatic continuation or orphan-abort
reconciliation. Unreadable or unsupported metadata pauses automatic recovery without preventing
the backend from opening or replacing the evidence with an empty catalog. Errors name the file
and required repair. Saved conversations remain readable; malformed per-session journal metadata
appears as a repair notice. Affected coordination and admissions fail rather than claiming durable
acceptance, and unrestored worker handles report that recovery is paused. Repair the named file and restart to
retry automatic recovery. Pi transcript files are never rewritten to repair Cake metadata.

Project Session Side Chats and other regular-Pi sidecars use their narrower Pi roots.
Cake stores review/message anchors and sidecar references, while sidecar replies
remain only in their Pi Session files. Side Chats from Global Chat or Project Chat use the same
`DiscussionSession` records, keyed by the parent chat's identity and location.
The record stores the side chat's address and no transcript file. Its dialogue is in
[chat memory](#permanent-chat-memory), apart from the main chat's until the user merges it.
Merging starts neither model turns nor tool calls, and gives the main chat access to the
side chat's attachments.

Window state stores stable Cake/Pi identifiers and Working Directories, never
absolute transcript filenames. Restart resolution asks Pi beneath the current
configured root.

Pi owns provider credentials and Pi resource settings. Cake storage may hold a
Model Preset or Utility Model Preference referencing provider/model IDs, but it
never stores provider secrets or utility-completion transcripts.

### Permanent Cake Chat

A permanent chat keeps its dialogue in [chat memory](#permanent-chat-memory) and runs on
[ordinary sessions](#running-a-permanent-chat-on-ordinary-sessions). Their files are under
`<CAKE_HOME>/pi/global-chat` and `<CAKE_HOME>/pi/project-chats/<sha256-of-registered-path>`,
apart from the project's own sessions. The agent of a Project Chat cannot edit files: on Pi it
has no edit tools, and on Claude Code a hook refuses them when they run.
Application storage separately owns shared instructions, the active context limit,
and the Subagent default model. The latter supports Inherit, Default preset,
Utility, a preset, or a specific model; absence means Inherit.
A permanent chat can read and update only its dedicated instructions with
`settings.cake-chat.get` and `settings.cake-chat.update`. Updates use the existing
application-state transaction, preserve other preferences, and require the exact
previous instructions to reject stale replacements. The user-facing setting remains
Settings → Application → Cake Chat → Cake Chat instructions. Saved changes apply to
the chat's next session, because a session's instructions never change.
These application preferences remain shared by permanent chats, separate from per-project
guidance. Only global Cake Chat exposes the shared-instruction writer, so Project Chat
cannot mistake it for a project save.

The application's `mergeQueueModel` is the model of the sessions that merge queues start.
A project's `settings.mergeQueueModel` replaces it. Absence means the default preset, or the
application's choice for a project. Both hold the same choices as the Subagent default model,
except Inherit.

The active context limit, Subagent default model and merge queue model appear in both Settings and
`settings.list/get/update`. Both paths write through application-state transactions
and notify every window. Pi preferences use `PiSettings` and its reload/broadcast.
Each registered Project separately owns `settings.projectChatInstructions`. The
Project settings dialog labels it **Project Chat instructions**, while the existing
`settings.customInstructions` remains **Project Session instructions** for coding
sessions only. Missing Project Chat guidance decodes to empty; existing user text
is neither moved, copied, nor deleted, and the storage envelope remains version seven.
The permanent chat reads its registered project's guidance when it starts a session.
Coding runtimes and global Cake Chat never include this per-project text.

`settings.project-chat.get/update` require an exact registered `projectPath`,
return that identity with the committed text, and use the same application-state
transaction and setting as the dialog. Updates require `expectedInstructions`;
stale reads and failed persistence never report success. A Project Chat can target
only its own registered root; global Cake Chat may explicitly target any registered
Project. Coding Project Sessions expose the same dedicated operations, bound to their
registered Project rather than their working-directory/worktree path. Their updates
recheck the existing selected-project authorization at execution time. Read-only
auxiliaries do not receive these controls. All callers use the same persisted setting,
conflict check, and committed readback; an unavailable operation must never silently
fall back to the shared writer. Coding sessions can also patch their own Project via
`project.settings.update`, whose field guidance distinguishes the two instruction scopes;
prefer the dedicated instruction operations for their read-before-write protection.
Global Cake Chat and its user-created side chats may read and patch any registered Project's settings through
`projects.settings.get/update` with an exact `projectPath`. Project Chats and their side
chats receive the same operations, but the backend handler rejects any `projectPath`
other than the chat's own registered root; this covers every field, including the icon.
Agents set the icon with `iconPath`, a local file path; the backend handler reads the
file, checks its type from its bytes and its size, and stores it as `{ mimeType, data }`. Agent results report the icon as
`{ mimeType, sizeBytes }`, never its bytes.
Project Sessions use `project.settings.*` instead. All callers run the same backend
handler, so writes still require the Project's selected-project authorization
(granted to every registered Project at startup and on registration).

Side Chats fork the chat's session after the completed reply that closes the anchored
exchange, and keep its exact prompt, model and tools, so that their first request reads its
prompt cache. If the integration cannot fork, they start from the memory baseline. Side Chats
use their own sender identity for messages and the parent's authority for shared controls.

Automation notes are intentional, exact text shared across runs of the same
saved automation. The Notes pane browses them with source-session identity, and
ordinary runs can list, read and append them with `notes.list/read/write`. The
existing SQLite original-note table and owner keys are reused; retired derived
tables stay untouched. Recent previews fit a fixed page; no summarizer runs,
and no automation transcript is copied. Webhook report-only runs do not
receive notes or note tooling.

## Artifact and review storage

Artifacts use one global, atomically replaced, versioned catalog manifest,
SHA-256-addressed JSON blobs, and one file for each widget's [current state](#artifact-state). The catalog records global lineages, immutable
full-snapshot revision indexes, and explicit links to either sessions or Session
Families. A link either follows latest or pins an exact revision. Links never copy
a payload. Publishing uses `expectedLatestRevision` compare-and-swap while one
process-wide storage lock serializes catalog mutations; stale writers receive a
typed conflict. Blob creation precedes the atomic catalog replacement, so an
interrupted publish can leave only an unreferenced blob, never a live revision
without payload.

The artifact catalog is storage-authoritative and validates every digest and
revision identity on read. Restoring historical content later publishes it as a
new `N+1` full snapshot and records the source revision in metadata; it never
rewinds or mutates history. Blocking request records remain outside this catalog.
The storage migration scans the former session-indexed metadata, fork/family
provenance, and immutable blobs once. It reconstructs complete revision chains,
converts owning associations to follow-latest links and inherited associations
to pinned links, excludes request records, and then writes the current catalog
envelope. When unrelated legacy chains reused the same artifact ID, migration
assigns a collision-safe global lineage ID and rewrites that chain's blobs so
their embedded snapshot IDs and content digests match the new identity. Unknown
versions, corrupt blobs, revision gaps, divergent ancestry, and ambiguous links
fail with a typed storage error rather than silently dropping data.

Deleting a session or family removes its links without synchronously deleting
artifact history. After the transcript/family authority mutation commits, and
once at startup, best-effort garbage collection snapshots the catalog, asks Pi's
`SessionManager` APIs to enumerate durable artifact pointers across active and
resolved Project Session roots, and reads current Session Family membership. A
lineage is retained by a link to a surviving session, a link to a family with a
surviving member, or any durable exact pointer in a surviving Pi transcript. The
Artifact Library is only a projection and is not a retention root.

The storage mutation runs under the same process-wide semaphore as publish and
link operations and proceeds only if the catalog still matches the snapshot used
for reachability verification. Initial publish and link are one catalog mutation,
so collection cannot observe a newly created lineage between those steps. A Pi
scan failure, malformed pointer, session-ID collision, or concurrent catalog
change retains data. Collection atomically removes proven-unreachable lineage,
revision, and stale-link metadata, then deletes only blobs unused by every
retained revision. All historical revisions of a retained lineage remain.
Disposable projection caches are reconciled separately against surviving session
and retained-lineage identities; cache deletion never affects authoritative blobs.

### Artifact state

The mutable state of each widget is one compact file, replaced as a whole by each save.
Older values are not kept on disk, which is also why it has no [journal](#large-documents). Recent
ones stay in memory to [merge partial saves](./s4-artifact-protocol.md#partial-saves).

```text
artifacts/catalog.json         {"version": 6, "data": {…, "states": [{"lineageId": "…", "file": "<id>"}]}}
artifacts/states/<id>.json     {"version": 1, "data": {"lineageId": "…", "version": 12, "value": …}}
```

A save of a state writes and syncs only that file. Every widget gets its file when it is
published, with version 0 until the first save, so a missing file is always an error and never
looks like a widget without saved data.

Replacing the catalog is what commits everything else. A revision that is published together with
changed state writes the state to a new file, and only the new catalog names it. The replaced file
is deleted once the new catalog is confirmed on disk.

| Situation                                  | Result                                                                             |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| Interrupted state save                     | The previous state stays                                                           |
| Interrupted publication, copy or migration | The previous catalog still names the previous states. A new file is left unused    |
| Interrupted deletion of an artifact        | Before the catalog is replaced, nothing is deleted. After that, the file is unused |
| Damaged, missing or exchanged state file   | Reading and saving that state fail and name the file. Other artifacts still work   |
| Directory sync fails, or Windows           | The change is saved. Replaced files stay                                           |

Garbage collection deletes unused state files.

These guarantees assume [one backend for each state directory](#one-backend-for-each-state-directory).
Two Cake processes that write the same `artifacts/` can overwrite each other's saves, or delete a
state file that the other one's catalog still names.

Up to version 5 the catalog held every state itself. The first load moves them to files with their
version numbers, then replaces the catalog. An older build refuses version 6 with "Unsupported
artifact catalog version 6" and changes nothing: artifacts are unavailable in it until Cake is
updated again. Until [an update is accepted](../development/source-updates.md#restarting), the new
build therefore keeps a version 5 catalog as it is, with the states in it.

Reviews store Cake-owned anchors and workflow metadata.
