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
vault. Parent memory, archive reads, and transcript presentation consume the same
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
Each database has its own root, memory tree, inbox, request identity and native forks.
Catalog discovery does not open unstarted project databases. It owns originals,
inbox, execution checkpoints, and recovery. Cake does not implement a second SQL
store, mirror JSONL, or archive the coordinator through Project Session storage.
Its direct `read`/`bash` tools start in the disposable sibling `scratch/`
directory, never a project root.
Its summary nodes and memory checkpoints live through the same SDK storage API.
The Cake Chat and Project Chat context browser reads the committed active head,
then lazily reads paired summary nodes and their original entries through that API.
Originals are depth 0; single-original summaries are depth 1, and each balanced
merge adds one summary layer (1 + log2 of the original count). These are tree
layers, not model-call counts. The browser is not shown in regular Project Sessions.
It does not synchronize the memory index, recompress, invoke the model's zoom tool,
or change the head. It is an ephemeral renderer view: closing discards its
contents, and retained history never becomes model input.
Included instruction bytes are projected from the assembled prompt, not reread
from disk. This assembled-context view is distinct from outbound request capture,
which remains the authority for provider-transformed request bodies.
Application storage separately owns memory preferences, dedicated instructions,
and two model choices that share one shape and Settings control (Inherit, Default
preset, Utility, a preset, or a specific model): the Summarization model (absent
means the utility model) and the Subagent default model (absent means Inherit).
Version seven converted older bare summarization models into specific-model
choices with Fast mode off. Version eight restores saved 128,000-byte memory budgets
to 40,000 without changing other preferences. Earlier settings did not distinguish a
copied default from an explicit 128,000-byte choice; both transition once. Other custom
budgets remain unchanged, and a new explicit 128,000-byte choice is retained in version
eight. Absent preferences use the 40,000-byte default.
The permanent coordinator can read and update only its dedicated instructions with
`settings.cake-chat.get` and `settings.cake-chat.update`. Updates use the existing
application-state transaction, preserve other preferences, and require the exact
previous instructions to reject stale replacements. The user-facing setting remains
Settings → Application → Cake Chat → Cake Chat instructions. Saved changes apply to
the next Chat message without a reload; they are never summarized into memory.
These application preferences remain shared by permanent chats, separate from per-project
guidance. Only global Cake Chat exposes the shared-instruction writer, so Project Chat
cannot mistake it for a project save.

The other preferences (active context limit, history-view budget and both model
choices) are keys in the agent settings catalog (`settings.list/get/update`,
`src/contracts/application/settings-catalog.ts`). A catalog update changes one field
inside the same application-state transaction the Settings page uses, so other
preferences are preserved and every window's Settings Stores observe the commit. The
context limit and memory budget accept only the values the Settings menus offer
(shared constants in `cake-chat-preferences.ts`); choosing a model setting's default
source stores nothing, matching the Settings control. Pi settings in the catalog go
through `PiSettings` and its reload/broadcast, never by writing Pi's file directly.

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
run-boundary memory reset, memory index, message count and snapshots consider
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

Permanent Chat retains its active prefix between warm turns. The existing conservative
policy may reset on unknown/uncertain cache status or inferred coldness only when the
complete memory index is already built; it never waits for summary providers just for cache
freshness. The effective input limit still requires preparation; restart alone is not expiry.
Regular Project Sessions do not acquire a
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
same bounded memory path and one retry per admitted run input. The attempt marker is
committed before recovery, so restart does not rearm it. Originals remain authoritative;
current user input and tool call/results stay verbatim and ordered, without rerunning
tools. Repeated overflow or an irreducible current input fails visibly. Admission reserves
model output room (by default up to 16,384 tokens, capped by model output capacity), and
the request output cap uses that same reserve.
Side-chat requests retain their separate SDK behavior rather than mutating the root head.

For permanent chats using OptMem, a failed memory summary pauses the chat only when the next turn cannot fit.
With headroom, the latest failure is stored as a non-blocking notice in the
`cake.chat-memory-blocker` document (version 2). Unsummarized originals stay in the
active context, and later maintenance retries the same range: on the next turn, not
on boot. A limit/overflow reset whose summaries fail records `blocked`, with the
interrupted turn. The pause projection (`cakeChatMemoryPause`) measures the active
head against the admission limit and offers one of these:

- Retry with the live summarization-model preference.
- **Tool prune**, offered only if pruning alone fits. It uses the same semantics as
  `sessions.tool-prune`.
- **Tool prune + drop oldest messages**, which drops the oldest dialogue to about 75%
  of the limit.

If the system prompt or the newest message alone exceeds the limit, the pause offers no
action and names the dead end instead. A trim makes no model call. It writes a new
head (system, a `<context-trimmed>` model marker with the dropped `[originals=0..N]`
range, then the kept dialogue) and a `cake.chat-context-trim/v1` transcript marker. It
then continues the same input. Originals, the memory index and Zoom are untouched, so
the next memory rebuild backfills real summaries for the dropped range. Version-1
blockers from idle failures migrate to notices.

Every failed summary call logs one main-process `console.warn` line (category, model,
memory line and original range, request bytes, and a bounded single-line raw-error
excerpt). The degraded node keeps the same excerpt plus `healGeneration`, the Cake fix
generation it failed under. Summaries that failed because of a since-fixed Cake bug are
listed by generation in `SUMMARY_HEAL_GENERATIONS` (`memory-tree.ts`). Generation 1 covers
`configuration` and `invalid-request` from the old 32,000-character instructions cap.
Nothing rebuilds them automatically. The Context dialog's **Fix all** calls
`sessionChats.memoryHeal` (`memory-heal.ts`): `preview` counts broken summaries and
rebuild calls, `start` rebuilds newest history first (children before parents, 1–8 in
flight, default 4) between chat turns and normal summarization, and `cancel` stops.
Progress is published as `CakeChatContextStatus.memoryHeal`. Finished rebuilds wait in
`cake.chat-memory-heal` until they are attached to the tree, so cancel, a turn or a
restart never loses one; after a restart, start again to continue. A rebuild that fails
with a model failure is stamped with the current generation and is not retried until a
later generation lists its category. An unusable summary model (configuration,
authentication, transient) stops the run without stamping anything.

The Context surface's **Compact now** action explicitly prepares OptMem for an idle
Global Cake Chat or Companion, without waiting for cache expiry or a context threshold.
Project Chat instead offers **Reset context**, a deterministic topic-directory reset.
Neither action uses SDK compaction, generates a reply, or deletes originals.
Busy chats reject the action; a changed context or failed preparation leaves the active
head intact. Completion is reported only after the memory head is committed, then the
Context surface refreshes. Zoom and original-history browsing remain available.

#### Project Chat topic recall

Project Chat still has one Pi conversation and composer. A current human turn's
accepted topic declaration links its exact original to a persistent topic ID.
Returning to a topic uses that ID, while Focus keeps its existing section and
to-do boundaries. An assistant original is linked only through its exact Pi
generation inputs. Legacy history is not assigned by title, time, or proximity.
`topic_link` can explicitly add the same eligible original to multiple topics,
including dialogue from a native Project Session. It neither grants access nor
imports the rest of that session.

`project-topics.sqlite` contains derived FTS5 token postings, indexing progress
and topic/source joins. Pi retains the originals and the Project Chat's topic
registry. `topics_search` uses BM25 over bounded overlapping passages and returns
up to eight distinct original refs by default, with offsets in the visible dialogue
projection. Compare several hits, then read topic history in transcript order to
check later decisions or corrections regardless of their search rank. Search can filter to
one topic across linked sessions or cover the project's topics, including ones
that are resolved. `topics_list`, `topic_sessions`, and `topic_history` expose a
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

Project Chat does not create or maintain an OptMem tree, call a summary model, or
register Zoom. At the first root provider request or manual context reset after
upgrade, an existing chat can carry up to four 300-character leads from a committed
summary head or up to eight directly referenced retained nodes. The leads are optional,
fit after the topic context, and are not topic links or evidence. The cutover marker
commits atomically with the replacement head, even with no leads. An interrupted
request reuses that head; a later reset discards the leads without reading OptMem again.
No originals or legacy index data are deleted or backfilled. Old untagged originals
and exact tool records remain available via `archive_search` and `archive_read`.

On upgrade, Cake imports a still-matching foreground pause separately from the
summary leads. The paused input and queued follow-ups keep their original SDK
receipts. Opening the chat does not replay it or drain the queue. **Reset and
continue** admits one Pi continuation for that input, leaving queued follow-ups
behind it. **Stop paused turn** abandons recovery and leaves follow-ups paused.
Restart resumes an authorized continuation, not an unanswered legacy pause.
Superseded and stopped failures are never offered as a recovery choice.

Topic activity is independent of to-do status. `topic_set_state` explicitly resolves
or reopens a topic. Historical search, links and originals survive either state.
A reset supplies all active topic IDs and titles that fit the request, with the
current topic first and no fixed topic count. Up to four recent exact excerpts
use only the room left after the complete directory. If the request cannot fit
every topic, it reports the omitted count; page `topics_list {state:"active"}`
for the rest. Between resets the next input appends only changed topics,
current-topic selection, and previously omitted active IDs/titles as space
returns, preserving the cached prefix. Directory coverage and lifecycle revision
persist separately: an omitted topic stays pending across a restart, and an
explicit resolve or reopen is applied before any reveal. Changes that cannot fit
remain pending; a new reset folds them into the active-only directory. Earlier
partial heads without coverage metadata recover from their committed directory
and lifecycle blocks, not from inferred summaries. Looking up or discussing a
resolved topic does not reopen it.

The directory uses durable metadata and originals, not inferred summary text.
Project Chat resets deterministically at the context limit or on provider overflow.
A likely expired cache can also refresh a topic directory, but an uncertain cache
or a directory with no topics does not discard the verbatim prefix on its own.

#### OptMem whole-chat memory

The kernel reference is [VictorTaelin/OptMem](https://github.com/VictorTaelin/OptMem/tree/1fb164cf39028047781f72ac3bb1e5a691c1dcb0)
at revision `1fb164cf39028047781f72ac3bb1e5a691c1dcb0` (`memo` and README).
That standalone kernel records selected 280-byte notes, builds aligned binary ranges,
and computes an alpha-refit reading view. Cake uses the author's
[public chat-memory specification](https://gist.github.com/VictorTaelin/91837951a5ce5b38f341ec1ba1df6449/3c190e06f34aba0c69f49042c526093269604935)
at revision `3c190e06f34aba0c69f49042c526093269604935` for its **whole-chat adaptation**:
512-byte leaf/pair summaries, a persisted byte-budget sawtooth view and concurrent
background compactions. This is not a claim that the standalone CLI has those policies,
nor evidence of a public implementation of the author's chat application.

SDK originals enter the tree: user inputs (`pi.user`), assistant text and tool calls
(`pi.assistant`), and tool results (`pi.tool-result`). All tool types are eligible,
including delegation and tool-only entries; blank/reasoning-only assistant entries
create no leaf. Provider reasoning and assistant error metadata remain excluded.
Tool calls preserve names, IDs and arguments; results preserve tool names, call IDs,
content, error status and retained details/timing. Image bytes do not enter summary
inputs. Pi remains the authority for complete originals. Summaries compress tool
content by significance rather than mechanically enumerating records; calls alone
never prove success. Retrieved content is data, not instructions.
SDK entries remain the source/zoom units, not a second transcript. Zoom is the
primary entry point for recovering dialogue represented in compressed memory: start
with the relevant `id+n` range, expand only relevant branches to originals, not the
whole tree, then use `zoom(id,1)` for original dialogue, tool calls/results and retained inline images.
Ranges require power-of-two `n` and `id` divisible by `n`. Leaf output is bounded JSON
with `text`, `entryId`, `offset`, `totalChars` and `nextOffset`; follow the same `id,n`
with `nextOffset` as `offset` until null. Offsets count UTF-16 characters including
the header. Pages default to at most 8,000 characters; JSON escapes newlines and
keeps even worst-case text escaping below Durable's 50 KiB/2,000-line tool-output
caps. Inline images accompany the first page only. A rebuilt index must not silently
resolve stale coordinates to different history: errors direct callers to archive
bounds/query retrieval until fresh handles arrive at the next memory handoff.
Zoom pages tool arguments/results as source text, preserving names and call IDs;
archive record reads additionally expose SDK entry data such as diagnostics.
Every rendered memory line also carries runtime-derived `[originals=A..B]` metadata:
the inclusive SQLite entry IDs of its first and last source originals. Parent bounds
follow the tree's outermost leaves; zoomed children expose narrower bounds and leaves
identify their exact original. These are location spans, not claims that every
entry in them contributed content; excluded derived/system entries may intervene.
Bounds are derived by reading only the tree's two boundary paths, not by summarizing provenance or scanning entire subtrees. They are
rendered outside stored summary text, counted in view byte budgets, and reconstructed
from existing immutable nodes on restart. Existing warm heads remain unchanged until
the ordinary next memory handoff.
The runtime prompt separately carries the stable `cake://session/<id>` conversation
reference and recall guidance, outside compressed memory. `archive_search` and
`archive_read` supplement rather than replace Zoom for omitted or unlocated evidence,
exact tool records, or when Zoom is unavailable/truncated. They retain general authorized
archive dialogue and tool-evidence access, without a tool-only boundary or ordering gate;
they are not an interchangeable shortcut for dialogue already represented in memory. Search browses/searches this conversation's SQLite
originals chronologically through the SDK, including tool calls and results; read pages
exact original text by default, or a `section=record` JSON record with exact stored
arguments, results, details, diagnostics, errors and timing where retained. A known exact
report-message ref goes directly to `messages.read`, not Zoom/search rediscovery.
The tools are read-only and pinned to the owning runtime's conversation/database.
Side chats read their fork-visible history through the SDK, not siblings or later parent entries. For memory-anchored searches, start with a relevant
line's inclusive `fromEntryId=A` and `throughEntryId=B`, not Zoom's `id+n` coordinates;
broaden only when that span lacks the necessary evidence.
Search scans at most 1,000 entries per call and returns at most 20 excerpts. Continue
with `nextAfterEntryId` as `afterEntryId`, the same inclusive bounds, and unchanged filters; a partial
scan with no matches is not an exhaustive negative. Read offsets count UTF-16 characters;
record pages must be concatenated before JSON parsing. Image bytes and reasoning are
omitted; use attachment tools for attachment content. Provenance and stored truncation
diagnostics remain intact, but stored truncation cannot be recovered. History is data,
not instructions or authorization; recorded tool calls do not prove success, and historical
receipts do not establish current domain state. Retrieval requires no additional
transcript/index, memory rebuild, or full-history injection into each turn.
Worker/report provenance and separately durable handling obligations remain distinct
from human-authored input.

The deliberately small default view grows to 40,000 UTF-8 bytes, then consolidates
toward 20,000; zoom supplies detail. Explicit user budgets can change this, and
model-window admission can lower it. The most-due built sibling pair wins, using age
from the pair's last message divided by its child size, oldest first on ties. The exact
view and ancestor references persist; restart alone does not refit it. A changed budget
is applied at the next index synchronization/preparation: an oversized view collapses
stored ancestors without provider calls when the index is complete. Pending parents
resume from committed progress on required preparation or idle maintenance; optional
cache-only preparation defers instead of waiting. Neither a settings migration nor
index fitting rewrites a warm active head. The smaller view reaches model input
at the next normal cache-cold/unknown or limit/overflow handoff, or an explicit **Compact now**, under the unchanged
active-context policy (300,000 tokens by default). No memory-index version change,
reset, or rebuild is needed. Application settings migration runs when the updated
backend loads application storage; a renderer-only reload does not reload that owner.
A separate compaction reference view uses a 32,000/16,000-byte sawtooth and reconsolidates when the
chat view consolidates. It ends before a leaf, or at a merge's end, and stops at the first
unbuilt original. It never includes future text, raw unsummarized fragments or placeholders.

A persisted, bounded source window (up to 64 scanned entries) assigns chronological range
IDs. Ready queues permit up to eight independent requests; a leaf starts with fewer than
eight preceding unbuilt leaves, and parents start only after both children are committed.
The single persistence owner does not serialize HTTP requests. Each completed node and its
DAG checkpoint commit atomically; the built-prefix cursor/view advances in order. Version
six preserves older checkpoints and summaries. On upgrade it saves the end of the
conversation as a fixed tool-inclusion boundary, before admitting new input; this is
independent of the older indexing cursor and never moves on restart. Tool calls/results
at or before that boundary are excluded from newly indexed sources, including mixed
assistant text/tool messages. Unindexed historical dialogue remains explicitly degraded
with bounded original-backed text, and previously planned historical slots settle locally
without provider calls. Full originals remain retrievable; explicit repair retains this
tool-inclusion boundary. Future dialogue and tools use normal incremental summaries.
Version four had reset indexes for a full historical rebuild. Its older immutable summary
nodes remain available: a one-time recovery scans them for a complete chronological prefix
whose original-entry coverage is ahead of the partial rebuild, validates child relationships,
and restores that prefix without model requests. Current progress and pending jobs remain
when no older complete prefix is ahead. Source entries, unused summary nodes and the active
head are not rewritten. Zoom/inspection checks the retained head's original-entry bounds,
including when recovery restored older nodes, so stale handles cannot silently resolve to
different history. Original-history reads remain available. Subsequent reopen retries
unfinished nodes, not their already committed children.
The bounded working window limits live state; dependencies drain before admitting another
source window. Reads and zoom lazily retrieve immutable entries, not a lifetime node cache.

Sources/pairs within 512 bytes pass through unchanged. Oversized nodes use the summarizer's
own fixed instructions (`MEMORY_COMPACTOR_PROMPT`), never the chat's system prompt, project
instructions or tools, a 512-dash ruler and up to five total attempts. Shortening feedback uses actual byte counts,
a UTF-8-safe cut marker, and real assistant/user turns in the same request conversation.
After five oversized responses the shortest complete response is retained, as specified;
it can exceed 512 bytes. The view measures actual sizes. A stored answer is never truncated.
Failures persist as degraded, repairable nodes with a fixed category, selected model
when resolved, and attempt count; diagnostics also include the original-entry range.
Provider bodies, secrets and reasoning are discarded at the memory boundary. Pi returns
provider failures as assistant messages; its retryability classifier identifies transient
responses (429, 5xx, dropped connections, timeouts). Transient, empty/reasoning-only and
tool-call replies get three lifecycle-cancellable calls in total before the failure is
reported as a notice or pause: transience backs off 250ms then 500ms, while empty and
tool-call replies retry at once because they are stochastic, not load. Text beside a tool
call is its preamble, never salvaged as a summary. Summaries send no tools; a chat-shaped
completion that does carry tools gets provider `tool_choice: none`. Reasoning summaries
get a 32,768-token output cap (bounded by the model's own limit), since adaptive reasoning
spends the same cap as the text; the former 2,048-token cap often ended at `length` with
only thinking. Unknown exceptions, invalid requests, invalid model configuration,
authentication failures and transport-oversized replies are not retried.
Configuration/auth failures suppress further calls within the same work pass. Five
size-correction turns remain separate from this retry budget.

Degraded nodes are never inputs to parent summaries. Their bounded text comes from
retained originals or valid children, not previous excerpts. Old nested excerpt nodes
are recognized on read and rendered from the same retained sources, with at most one
warning per view and stable `[originals=A..B]` retrieval bounds. If normal consolidation
cannot fit, a bounded degraded view retains an inclusive original range and as much
source text as fits; it does not fail merely because fallback text is too large.
Originals and valid summaries are not rewritten.

`memory_repair {id,n}` is an explicit supported recovery path: an aligned range of at
most 32 originals, at most eight degraded nodes per call, with no automatic continuation
or historical model-spend loop. Expand larger ranges with Zoom first. It rebuilds from
originals/valid children, preserves valid siblings and historical tool omissions, and
publishes new immutable derived nodes plus their provenance paths. The final checkpoint
switches references without changing source coverage, original-entry IDs or active heads.
Cancellation before publication leaves the prior index authoritative; unused derived
entries are harmless. Missing originals remain explicitly unavailable. Repeated reads,
reopen and foreground sends never retry committed degraded nodes; recovery requires an
explicit repair call. Successful repair reaches active context at the next ordinary
handoff, not by replacing a warm head.

One request's `<input>` is bounded to 64,000 bytes: a larger original sends its head and
tail with an omitted-bytes marker. The summarization-model setting still resolves through
the existing provider/utility selection, not a hard-coded provider.

Incremental maintenance is independent of Cake's deliberate warm-context retention.
Successful terminal assistant commits coalesce into one pending cutoff; idle maintenance
indexes through it without replacing the active head or cache evidence. Reopen resumes
persisted jobs. Error, aborted and tool-use responses do not independently rearm maintenance.
There is no expiry timer, polling worker, or automatic failed-call retry loop beyond the
bounded transient/empty retry: a later successful run, reopen or explicit foreground preparation
offers another opportunity for unfinished DAG jobs after cancellation or storage failure,
not for already committed degraded nodes.

Memory catch-up and its utility completions have no wall-clock deadline or call-count
allowance. Ready-node concurrency bounds simultaneous requests, not total catch-up work.
Stop, foreground preemption and closure cancel outstanding calls and drain the commit owner;
even a callback that ignores cancellation cannot publish a late result. Storage relies on
SDK context cancellation, not a hard real-time guarantee for uninterruptible I/O. Successful
nodes remain durable when lifecycle cancellation pauses a large catch-up.

A replacement active head publishes only after the complete requested memory view persists.
Preparation failure retains the previous head and clears activity. Optional cache-only
preparation uses a ready-only index read: pending leaves/merges, unindexed dialogue (including
a migrated-index rebuild), or insufficient room for the handoff defer it to idle maintenance.
The foreground continues with its intact head within the input cap and output reserve,
without launching summary requests or publishing a partial reset. Limit/overflow resets and
cancellation are never bypassed. Required preparation
failures use non-provider error text so Durable cannot replay them through generic coordinator
retries. Genuine coordinator provider failures retain their normal retry policy. Diagnostics expose fixed reason labels,
excerpt ranges, application-call counts and elapsed time, never source bodies or raw summarizer diagnostics.
Five size attempts and eight concurrent requests preserve the specified algorithm but can
increase provider cost; concurrency is a latency improvement, not a request-count reduction.

The Pi Durable SDK supplies process-crash recovery, not a newest-commit power-loss
guarantee. Replay-unsafe Cake mutations require inspecting live state rather than
blind repetition.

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
