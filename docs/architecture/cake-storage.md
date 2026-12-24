# Cake storage ownership

Cake stores Cake-owned facts in versioned documents through focused Effect
Services. Regular Pi owns its session files and credentials; permanent Cake Chat
uses Pi Durable's SDK-owned SQLite storage. Storage format, location, and migration
never change authority. These engines intentionally have different persistence
and recovery contracts, not two stores for the same transcript.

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
│   ├── application.json
│   ├── builtin-integrations.json   # IDs of built-in integrations the user turned on
│   ├── todo-archive.sqlite         # ApplicationStorage; completed to-dos
│   ├── scheduled-messages.json
│   ├── worktrees.json
│   ├── session-metadata/
│   ├── session-families.json
│   ├── recovery-intents/
│   ├── session-bindings/          # Which integration owns each custom session, and its title
│   ├── integration-data/<id>/     # Private to one integration; Cake never reads it
│   ├── session-cards/             # Cards Cake published in those sessions
│   ├── private-workers/
│   ├── session-coordination.json
│   ├── resolved-project-metadata/
│   │   └── resolution.json
│   ├── artifacts/
│   └── reviews/
├── prompts/                       # Model preset Markdown prompt files
├── pi/
│   ├── review-sessions/
│   ├── widget-sessions/
│   ├── subagent-sessions/
│   └── global-chat/
│       ├── coordinator.sqlite     # Pi Durable; permanent Cake Chat
│       └── scratch/               # Neutral working directory for Cake Chat read/bash
├── logs/
│   └── worktrees/                 # <worktree name>.log: output of configured lifecycle commands
└── cache/
    └── artifact-projections/
```

This is an ownership-oriented root map, not an exhaustive file inventory. See
[Permanent Cake Chat](#permanent-cake-chat).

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
contains only window/renderer presentation state and machine-local Electron or
embedded-editor data. `CakePaths` resolves durable Cake locations and disposable
cache roots in main;
renderer code never constructs storage paths.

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

Regular Pi, Durable Cake Chat and bounded completions reread referenced files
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

`state/chat-memory.sqlite` holds the dialogue of every permanent chat, owned by
`ChatMemoryStorage`. This is the one place where Cake keeps transcript text: a permanent chat is
a chain of ordinary, replaceable sessions, and their files can be deleted by their integration.

| Table                   | Holds                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------- |
| `messages`              | User and assistant text only. Never tool calls, reasoning or automatic inputs           |
| `subjects`              | Topics with their titles, and the IDs of to-dos. To-dos stay in their own storage       |
| `sources`               | The ordinary sessions each chat or side chat ran on, their integration, and why started |
| `notes`                 | What happened outside the main chat, for its agent and its transcript                   |
| `chosen_configurations` | The model each chat or side chat was last set to                                        |
| `side_chat_todos`       | To-dos created in a side chat, until a note reports them                                |

- Every message has exactly one subject. A subject's dates come from its messages, and a topic
  without messages no longer exists. Topics have no open or closed state.
- A message's `key` makes saving repeatable. A user message is saved when the session accepts it,
  under its turn ID; the ID it gets in the session is added later. A repeated save never undoes a
  move to another subject.
- A turn moves as a whole. A reply goes wherever its user message is by then.
- Side chat messages carry `side_chat_id` until they are merged. Until then only the side chat
  reads them. Closing a side chat leaves them that way.
- Merging a side chat and writing its note happen in one step. The note lists subjects and new
  to-dos, never the dialogue. Closing writes a note only if the side chat created to-dos. A note
  goes to the agent with the next user message, and `turn_id` then names that message.
- A to-do's dialogue is shared: its project's chat also sees what Cake Chat filed under it.

### Running a permanent chat on ordinary sessions

`PermanentChatsLive` wraps the ordinary `CakeSessionRuntimes`. It answers for permanent chat IDs and
`<chat>:side-chat:<uuid>` addresses, and passes every other session through. Until the cutover it is
off unless `makeBackendLive` gets `permanentChatsOnSessions`; Pi Durable then runs the chats.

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
  expired prompt cache, or the Active context limit. Another reasoning level keeps the session.
- If Pi reaches the limit between the steps of a reply, the source stops there. A new session gets
  the same request with the latest tool calls and results, and finishes the same turn. On Claude the
  limit is checked between replies, and Claude Code compacts by itself within one.
- The transcript is read from the sources, newest first, page by page. If a source's file is gone,
  its saved dialogue is shown.

`chatMemory.ts` in the domain layer joins subjects with the to-do lists and chooses the subject a
new message continues. `chat-memory-prompt.ts` writes the baseline of a new session and the note
on each user message. The baseline is written once per session, so the cached prefix stays the same.

The agent works with memory through the operations in `cake-chat-memory-operations.ts`. They exist
only when a chat's runtime options carry a `chatMemory` control, made by `makeChatMemoryControl`
from the chat's scope and its executing turn IDs.

- `memory.set-subject` files the executing user message. `todos.create`, `todos.promote-topic` and
  starting work on a to-do file it too.
- `memory.search`, `memory.discussed` and `memory.read` default to the Project Chat's own project.
  Global Cake Chat must name one. Days are local to the user's time zone, so a day can last 23 or
  25 hours.
- `memory.source` reads the session behind a message through its integration, with tool calls and
  reasoning. If that session is gone or was imported, it returns the saved dialogue and says so.

The interface reads the same memory and saves nothing of its own.

- `chatTranscript.ts` labels the rows of a source with their subjects, on the current page and on
  older ones. `ChatMemoryStorage.changes` announces every write, so a heading changes at once when
  a message is moved, a topic is renamed or a side chat is merged.
- `sessionChats.chatSections` indexes the messages of all sources for the section navigator, with
  the page each one is on. `projectTodos.focus` reads a to-do's dialogue from every chat it was
  discussed in.
- `usage.chatContext` in a snapshot holds the limit and whether another model waits for the next
  message. The meter adds the tokens and cache of the current source, and asks `sessionEnd` what
  the next message will do. The inspector lists subjects with `sessionChats.chatSubjects`.
- A side chat that could not fork gets the message it was opened on in its system prompt.

`importDurableChats.ts` moves the dialogue that chats had on Pi Durable into these tables, once per
chat. It only reads the old `coordinator.sqlite` files and leaves them on disk. An imported message
keeps its old ID, so existing links to it work. Labelled messages go under their to-do or topic,
and older ones under one topic per day. Tool calls, reasoning, images and side chats that were never
merged are not imported.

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
not redefine Pi's JSONL or the Durable SDK's SQLite format:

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
high write concurrency, or scale that files cannot support. Using Pi Durable's
supplied SQLite adapter for Cake Chat does not change this Cake-owned storage default.

### Completed to-dos

Application document version 12 keeps the open items of each Project and global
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
generation remains readable until the atomic document replacement selects the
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
Node does not expose the directory sync needed here on Windows. There the file
sync and process-crash recovery apply, not a power-loss guarantee for rename.

Back up and restore the state directory **as a unit with the backend stopped**.
Do not restore just the JSON file, pair it with a database from another point
in time, or use an older Cake build with the new document.

## Workflow recovery boundaries

One backend process owns Cake's storage and live coordinators. Desktop IPC and
network endpoints may share that acquired backend; separate Electron and Node
backends must not concurrently use the same data directory. This is the
[documented deployment assumption](../development/headless-backend.md#security-and-data-isolation),
not a claim that all storage supplies cross-process locking. Pi Durable explicitly
provides no database ownership lock across backend processes.

Atomic file replacement protects one document. It does not atomically combine
Cake metadata, a Git checkout, and a Pi transcript. A database transaction over
Cake records would not make those external systems part of the same transaction
either. Domain workflows own semantic completion and recovery; scoped capabilities
own live operation state, and storage Services own durable records.

The following summarizes existing contracts rather than adding a generic recovery
framework or an exactly-once guarantee:

| Workflow and owner                                                       | Acceptance or commit boundary                                                                                                           | Recovery and retry boundary                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Family child creation — `sessionFamilies`                                | Child identity and request correlation persist before the initial Pi prompt; creation completes at turn acceptance, not task completion | The same request returns the child identity; a failed launch retains a materialized child, while a reservation without a transcript is removed. See [family membership](./session-family-contract.md#membership-invariants).                                          |
| Worktree landing — `worktreeLandings` and its process-scoped coordinator | Accepted work owns a repository queue slot independently of renderer lifetime                                                           | Queue position/progress are process-local; persisted conflict/squash-message pauses can be adopted, and merge-and-resolve intent remains durable until completion. See [worktree ownership](./effect-architecture.md#filesystem-git-worktrees-vs-code-and-terminals). |
| Result reporting — response journal and delivery worker                  | Recipient transcript receipt, not queue insertion, confirms handoff                                                                     | Durable outbox intents retry with stable message identities and Pi consumption receipts. Active Project work is reconciled before interruption notices; digest receipts prevent reattaching an already-admitted update.                                               |
| Scheduled Project messages — scheduled delivery workflow/storage         | The durable intent remains cancellable until delivery; normal Pi admission is the handoff                                               | Pending schedules persist; after handoff, primary-session admission recovery retains unfinished input intents. This is not a general idempotent command bus.                                                                                                          |
| Permanent Cake Chat — Pi Durable                                         | SDK-owned admission, inbox, tasks, and checkpoints                                                                                      | Process-crash recovery follows the SDK contract; replay-unsafe Cake mutations require inspecting live state rather than blind repetition. See [Durable ownership](#permanent-cake-chat).                                                                              |

Surviving a client disconnect is not the same as surviving a backend restart.
A lost acceptance receipt is uncertainty, not proof that an operation failed;
network reconnection restores observations without automatically replaying mutations.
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
- composer drafts and selected settings;
- loaded-session references where needed for restoration.

Explicitly saved Draft records are shared backend data, distinct from client-owned
[unsent composer input](./README.md#saved-drafts-and-unsent-input). They are not
window snapshots; this distinction does not prescribe a new storage migration.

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
IDs keyed by their normal session directory. The permanent Durable coordinator
has no resolve/archive lifecycle.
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
Cake itself published in a session whose transcript belongs to an integration. Each record has
the tool call ID and either the question with its validated answer, or an artifact pointer. It
has no conversation text or artifact payload. Pi sessions keep the same facts as custom entries
in Pi history and have no file here. Artifact cleanup counts these sessions and pointers as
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
Blocked recovery retains its diagnostic and obligations rather than displaying a fake running status.
`state/session-coordination.json` separately retains message/thread correlation metadata,
closed state and outcomes, with no message bodies.

Backend startup reconciles journaled active and previously blocked sessions, including background sessions without
an open renderer pane. It does not start idle chats. Regular Pi's own custom entries identify
consumed inputs. Saved completed responses settle the original obligations without a new
model request; unconsumed ordinary inputs are restored once. Reconciliation stops at the
next run's input, while steering inputs consumed before the same answer share that answer. Interrupted generation or saved
tool-result boundaries get a contextual continuation, not a replay of the original prompt.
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
identity is not delivered again; permanent chats use Durable's idempotent request IDs.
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
`sessions.reports.acknowledge` receipts reference already-visible Pi assistant parts and
suppress further replay. Pending handoffs retain worker provenance independently of memory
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
Their transcripts are Pi Durable forks inside the parent chat's
`coordinator.sqlite` (see below): the record stores only the fork's session ID
(`<Cake Chat ID>:side-chat:<conversation ID>`) and no transcript file. A failed fork does not create a Side Chat. Legacy regular-Pi sidecars
retain the fixed branch context captured at creation, not later parent messages.

An explicit side-chat merge imports only new dialogue into the owning permanent
chat's Pi Durable history, including when the source is a regular-Pi sidecar.
Source entry identities and merge provenance live with the imported Pi originals,
not in a Cake transcript mirror. Repeated merges do not duplicate messages; later
merges append a new historical group at that point in the parent's conversation.
The source remains independently usable. Imported requests are historical data,
not newly admitted inputs, and imports start neither model turns nor tool calls.
Attachment references receive parent-scoped access through the retained-input
vault. Parent archive reads, and transcript presentation consume the same
retained imported originals.

Window state stores stable Cake/Pi identifiers and Working Directories, never
absolute transcript filenames. Restart resolution asks Pi beneath the current
configured root.

Pi owns provider credentials and Pi resource settings. Cake storage may hold a
Model Preset or Utility Model Preference referencing provider/model IDs, but it
never stores provider secrets or utility-completion transcripts.

### Permanent Cake Chat

The coordinator's sole transcript authority is Pi Durable's supplied SQLite
adapter at `<CAKE_HOME>/pi/global-chat/coordinator.sqlite`. Project Chats use the same
adapter at `<CAKE_HOME>/pi/project-chats/<sha256-of-registered-path>/coordinator.sqlite`.
Each database has its own root, topic directory, inbox, request identity and native forks.
Catalog discovery does not open unstarted project databases. It owns originals,
inbox, execution checkpoints, and recovery. Cake does not implement a second SQL
store, mirror JSONL, or archive the coordinator through Project Session storage.
Its direct `read`/`bash` tools start in the disposable sibling `scratch/`
directory, never a project root.
The Context inspector reads the active SDK context without expanding history,
starting a model request, or replacing the head. Its assembled-context view is
separate from outbound request capture, which owns provider-transformed bodies.
Application storage separately owns shared instructions, the active context limit,
and the Subagent default model. The latter supports Inherit, Default preset,
Utility, a preset, or a specific model; absence means Inherit.
The permanent coordinator can read and update only its dedicated instructions with
`settings.cake-chat.get` and `settings.cake-chat.update`. Updates use the existing
application-state transaction, preserve other preferences, and require the exact
previous instructions to reject stale replacements. The user-facing setting remains
Settings → Application → Cake Chat → Cake Chat instructions. Saved changes apply to
the next Chat message without a reload; they are never summarized into memory.
These application preferences remain shared by permanent chats, separate from per-project
guidance. Only global Cake Chat exposes the shared-instruction writer, so Project Chat
cannot mistake it for a project save.

The active context limit and Subagent default model appear in both Settings and
`settings.list/get/update`. Both paths write through application-state transactions
and notify every window. Pi preferences use `PiSettings` and its reload/broadcast.
Each registered Project separately owns `settings.projectChatInstructions`. The
Project settings dialog labels it **Project Chat instructions**, while the existing
`settings.customInstructions` remains **Project Session instructions** for coding
sessions only. Missing Project Chat guidance decodes to empty; existing user text
is neither moved, copied, nor deleted, and the storage envelope remains version seven.
The permanent chat rereads its registered project's guidance for each message.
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

Side Chats fork the coordinator conversation with Durable `fork()` after the
completed reply that closes the anchored exchange. The fork inherits Cake Chat's
exact model context and agent (prompt, model and tools) as of that entry, runs on
the coordinator's own Harness (one process owns the database), and survives
restart with it. Side Chat dialogue stays separate unless the user explicitly imports it. The coordinator's
run-boundary context reset, topic index, message count and snapshots consider
only root changes. Side Chats use their own sender identity for messages and the
parent’s authority for shared controls. Provider
requests from a fork carry Cake Chat's provider session identity, so their first
request reads Cake Chat's prompt cache. Durable treats a head marker as dropping
the system prompt and would re-send a complete baseline system message after it.
Cake Chat's run resets already carry the system message, so each reset is followed
by an empty `pi.system` marker in the same commit: tool rounds and later runs extend
the cached prefix, and Durable patches the prompt only when it really changes. A
fork whose branch point predates that marker gets one in its creating commit, so
its first request repeats Cake Chat's prefix exactly. That relies on Durable 1.1.0 prompt planning, which
is experimental.

Permanent Chat retains its active prefix on warm and uncertain turns. A likely
expired cache may justify a topic-directory reset when there are topics; a
restart alone does not. Regular Project Sessions do not acquire a
cache-expiry compaction trigger. The context-policy document stores request/completion
times, requested retention separately from resolved provider-payload policy, reported
reads/aggregate writes and available five-minute/one-hour creation counters. Missing
provider callbacks and legacy fields remain absent, not invented. Anthropic's rolling
partial-prefix estimates retain one-hour creation evidence across requests/restart;
unallocated mixed-TTL reads do not refresh either estimated clock. These estimates are
not whole-prefix hits or confirmed remote expiry/eviction. OpenAI retention options and
Bedrock cache points are retained separately, without borrowing Anthropic semantics.

SDK automatic threshold/background compaction remains disabled. At the root provider
boundary, an actual context-overflow error can trigger one blocking reset through the
same topic reset path and one retry per admitted run input. The attempt marker is
committed before recovery, so restart does not rearm it. Originals remain authoritative;
current user input and tool call/results stay verbatim and ordered, without rerunning
tools. Repeated overflow or an irreducible current input fails visibly.

Reaching the context limit partway through a reply resets the same way and continues
that reply. The new head keeps this turn's user messages and its tool rounds, each call
with its results. When they take more than half the limit, the oldest rounds leave first
and the head says how many calls already ran; the newest round always stays, because the
model has not read it yet. A reply's reported usage measured the context it was sent
with, so its copy in a new head carries none: counting it would make every mid-reply reset
look too large. If the provider still measures a compacted reply at the limit and another
reset would not bring it under, the turn ends once with an error naming the system
prompt, the messages or the tool results as too large. Those errors give sizes as "500k":
Durable retries an error whose text contains a bare HTTP status such as 500.

Admission reserves
model output room (by default up to 16,384 tokens, capped by model output capacity), and
the request output cap uses that same reserve.
Side-chat requests retain their separate SDK behavior rather than mutating the root head.

The Context inspector's **Reset context** action applies the same topic handoff
without waiting for cache expiry or generating a reply. A busy chat rejects the
request. Failed preparation or a changed context leaves the original head intact.

#### Topic recall in Global Cake Chat and Project Chat

Each chat has one Pi conversation and composer. A topic is a subject that may never
need coming back to; a to-do is work to finish. Both are open or closed, and every new
human message is filed in exactly one place while it is answered: an open to-do, an
open topic, or a new topic. A topic that became a to-do keeps remembering that to-do's
messages while it stays open, so its history is not split.

The answering model names the place in a hidden label (see
[attribution](cake-architecture.md)). Cake checks it against what is open right now:

| The label says                                | The message goes to                                                           |
| --------------------------------------------- | ----------------------------------------------------------------------------- |
| An open to-do                                 | That to-do. No topic is created for it.                                       |
| `recallTopicId` of an open topic              | That topic                                                                    |
| `recallTopicId` of a closed topic             | A new topic, using the label's title or the closed topic's                    |
| `newTopic` with a title                       | A new topic                                                                   |
| Same subject as the previous message          | The previous message's topic. After a to-do, one topic titled like that to-do |
| Same subject, but that topic has since closed | A new topic with the same title                                               |
| Nothing usable                                | Its own new topic, "Untitled topic", until it is named                        |

No path links a new message to a closed topic; `topic_link` can still add an original from
before it closed. Explicitly reopening it with
`topic_set_state` or from its heading makes it available again; if the same turn's label
had named it while it was closed, the message moves there. A message that closes the
topic it was continuing is filed there first. Looking up, searching or reading a closed
topic files nothing.

**Missing or invalid labels.** The untitled topic is separate, so a follow-up that
"continues the previous message" stays with it instead of falling into the topic before
it. `TaskAttributionDoc.unlabelled` lists such messages. They are settled in this order:

1. A label at the start of the reply's next text after a tool call, at no cost.
2. A tool that links the message to a to-do, at no cost.
3. One small model request after the reply has ended. It uses the utility model, or the
   chat's own model at its lowest effort when none is set. It sees the message, the start
   of the reply, the previous message and the open topic and to-do titles. Its answer is
   checked like a label: an ID that is not open now becomes a new topic.

A message known to start a new subject, but without a usable title, only asks for the
title. A failed request is retried after a later reply or a restart, three attempts in
all; after that the topic stays open and untitled, and a follow-up's label can still name
it. Messages with a normal label never cause a request, and no reply waits for one. When
an untitled topic turns out to be an existing one, its messages and links move there and
the old ID keeps pointing to it (`mergedInto`). A reply stopped before any text files its
message the same way.

An assistant original is linked only through its exact Pi generation inputs. Legacy
history is not assigned by title, time, or proximity. Messages with attachments or images
are filed like any other, but only plain dialogue enters the search corpus.
`topic_link` can explicitly add the same eligible original to multiple topics,
including authorized Project Sessions in the owning Project Chat. Global Cake Chat only links its own dialogue. It neither grants access nor
imports the rest of that session.

`project-topics.sqlite` contains derived FTS5 token postings, indexing progress
and topic/source joins. Pi retains the originals and each chat's topic
registry in each conversation. `topics_search` uses BM25 over bounded overlapping passages and returns
up to eight distinct original refs by default, with offsets in the visible dialogue
projection. Compare several hits, then read topic history in transcript order to
check later decisions or corrections regardless of their search rank. Search can filter to
one topic across linked sessions, to open or closed topics with `state`, or cover all of
the owning chat's topics. `topics_list`, `topic_sessions`, and `topic_history` expose a
bounded directory, linked sessions and exact originals. History groups by session
ID and preserves Pi entry order inside each session, regardless of link order or
message timestamps. No matching result is not proof of absence: coverage is
explicit, lexical, and capped at the first 32,000 UTF-16 units per original.
Page original reads beyond that cap if needed.

This corpus excludes tool/reasoning/attachment content and automatic inputs;
external source access is checked against current project ownership and private
session/recipient policy before retrieval. It is not a new browsing permission.
Search re-reads the original and omits missing or inaccessible sources. New
postings store a passage length and fingerprint, not a second body, so a passage
changed out of band under the same ID is also suppressed rather than returned
for a stale match. Legacy prototype postings have no fingerprint and can rank
live passages using old terms. Stale postings and explicit links are not pruned:
they may affect ranking or use search candidate slots, and replacement text is
not indexed under the same ID. Normal Pi edits create new originals; link those
explicitly rather than silently transferring the old membership.

New `topics_search` and `topic_history` tool results keep ordered source IDs,
UTF-16 ranges, full visible-original fingerprints, and pagination metadata in the
Pi result record, not dialogue text. Both chats' reset/delta handoffs also keep
recent excerpts as ranges. Before a root model request, Cake rechecks ownership,
links and source identity and materializes only the selected ranges in memory.
Reopened context uses the same check, without rerunning search or substituting a
new result at the old range. Missing, changed, or unauthorized ranges are not
sent. Context budgeting uses the materialized request, not the stored handles.
Archives still show raw durable records (including historical inline results);
archive tools do not expand new references into more persisted tool output.

Neither chat uses a summary model or a summary tree. At the first root provider
request or manual context reset after
upgrade, an existing chat can carry up to four 300-character leads from a committed
summary head or up to eight directly referenced retained nodes. The leads are optional,
fit after the topic context, and are not topic links or evidence. The cutover marker
commits atomically with the replacement head, even with no leads. An interrupted
request reuses that head; a later reset discards the leads without reading old summary records again.
No originals or legacy index data are deleted or backfilled. Old untagged originals
and exact tool records remain available via `archive_search` and `archive_read`.

On upgrade, Cake imports a still-matching foreground pause separately from the
summary leads. The paused input and queued follow-ups keep their original SDK
receipts. Opening the chat does not replay it or drain the queue. **Reset and
continue** admits one Pi continuation for that input, leaving queued follow-ups
behind it. **Stop paused turn** abandons recovery and leaves follow-ups paused.
Restart resumes an authorized continuation, not an unanswered legacy pause.
Superseded and stopped failures are never offered as a recovery choice.

Topic state is independent of to-do status, and nothing closes a topic automatically.
The user closes or reopens one from its transcript heading or the Context inspector's
Topics list (`sessionChats.setTopicState`); at the user's direction the model uses
`topic_set_state`. Stored states stay `active` and `resolved`. Historical search, links
and originals survive either state.
A reset supplies all active topic IDs and titles that fit the request, with the
current topic first and no fixed topic count. Up to four recent exact excerpts
use only the room left after the complete directory. If the request cannot fit
every topic, it reports the omitted count; page `topics_list {state:"active"}`
for the rest. Between resets the next input appends only changed topics,
current-topic selection, and previously omitted active IDs/titles as space
returns, preserving the cached prefix. Directory coverage and lifecycle revision
persist separately: an omitted topic stays pending across a restart, and an
explicit resolve or reopen is applied before any reveal. The model is not told about
closed topics up front. `currentTopicId`, or `currentTodoId` when the chat also has
topics, says where the previous human message went; labels are stripped from history, so
the model cannot see its own. Changes that cannot fit
remain pending; a new reset folds them into the active-only directory. Earlier
partial heads without coverage metadata recover from their committed directory
and lifecycle blocks, not from inferred summaries. Looking up or discussing a
closed topic does not reopen it.

The directory uses durable metadata and originals, not inferred summary text.
Both permanent chats reset deterministically at the context limit or on provider overflow.
A likely expired cache can also refresh a topic directory, but an uncertain cache
or a directory with no topics does not discard the verbatim prefix on its own.

#### Original archive

`archive_search` and `archive_read` browse original dialogue and exact tool
records from the owning conversation or visible fork history. They do not consult
or rebuild a summary index. Searching one chat never searches another. A fork sees
its inherited prefix and its own originals, not later parent or sibling messages.
Use `messages.read` for an already-known exact reference.

Automation notes are intentional, exact text shared across runs of the same
saved automation. The Notes pane browses them with source-session identity, and
ordinary runs can list, read and append them with `notes.list/read/write`. The
existing SQLite original-note table and owner keys are reused; retired derived
tables stay untouched. Recent previews fit a fixed page; no summarizer runs,
and no automation transcript is copied. Webhook report-only runs do not
receive notes or note tooling.

## Artifact and review storage

Artifacts use one global, atomically replaced, versioned catalog manifest plus
SHA-256-addressed JSON blobs. The catalog records global lineages, immutable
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

Reviews store Cake-owned anchors and workflow metadata.
