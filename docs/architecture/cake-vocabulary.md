# Cake glossary

Use these terms in the UI, conversation, docs and new code. Keep exact labels and identifiers when quoting the product or describing an existing contract. The [architecture reference](#authority-and-state) below gives the ownership and implementation details.

## Conversations and sessions

- **Conversation** — The exchange you read and continue. Pi owns its transcript. Each materialized Session has one Conversation.
- **Session** — The identity, context and lifecycle Cake gives a Conversation. Say **Cake Session** only to distinguish it from the underlying **Pi Session**.
- **Permanent chats** — **Global Chat** works across projects; **Project Chat** is the ongoing home for one registered **Project** (a directory, not necessarily a Git repository). Each has its own Conversation and to-do list. Neither is resolved when a task ends. The UI also calls Global Chat **Cake Chat** or **Global Cake Chat**; `CakeChatSession` covers both scopes.
- **Ephemeral project instructions** — The skills and temporary instructions that are **active** in one permanent chat or Side Chat until someone closes them, or until the next compaction if someone chose that. A skill becomes active when it is run. Otherwise they survive compaction, and they always survive restarts, but never reach the Sessions or Subagents that the chat starts. The UI says **skills** and **instructions**, such as “3 skills active”. [How they work](../agent/ephemeral-instructions.md)
- **Project Session** — A Session for specific work in a Project, from discussion to implementation. Both permanent chats and Project Sessions persist. A Project Session can be resolved and restored; a Project Chat stays available for the next task.
- **Side Chat** — A Session a person opens from another Conversation, for example about a passage or a change under review. It has its own history. **Discussion Session** (`DiscussionSession`) is the internal name. A fork describes how context was inherited, not what kind of Session it is.
- **Subagent** — A private worker owned by a parent Session, with its own Conversation and defined tools. A Subagent Session is not a Side Chat or a delegated Project Session.
- **Purpose** — Who a Project Session works with. A **User Session** is for direct work with the person. A **Delegated Session** works on an assignment for a delegator. Purpose can change without replacing the Session; human steering alone does not change it. Purpose is not permission.

## To-dos and conversation navigation

- **To-do** — One tracked outcome, even if several Sessions contribute. Use **To-do** rather than _task_ for the list item (`todoId`). **Latest update** is its current summary, not a running log.
- **Attribution** — Where a human message in a permanent chat belongs: exactly one open to-do, open topic or new topic, decided while it is answered. Pending means the reply has not said yet. Correcting attribution changes grouping, not the original words or the work linked to the to-do.
- **Label** — The hidden note at the start of a reply that names where its message belongs. Cake checks it and never shows it.
- **Association** — A link from a to-do to work or evidence. A required Project Session can belong to only one to-do, even after completion. Subagents and **sources** (such as an exact report or file) support the work without controlling completion.
- **Status** — A to-do is open or **Done**. Open items appear under **Needs attention** (a human decision or action), **Ready to Merge** (linked work is ready), **Active** or **Snoozed**. Snoozing hides work temporarily; it does not pause it. For session-linked work, resolving all required Sessions closes the item. Human **Mark done** first attempts those resolutions. [Lifecycle and exceptions](../agent/todo-details.md)
- **Topic** — One subject of conversation that you may never need to come back to. Unlike a to-do it is not work for anyone. Its title is a short summary, never your own words. A Topic is **open** or **closed**: a closed one takes no new messages, but stays listed and searchable. Coming back to its subject starts a new Topic unless you reopen it. An **Untitled topic** is waiting for its name. **Make to-do** turns the discussion into tracked work without copying messages.
- **To-do section** — One uninterrupted stretch attributed to the same to-do. Project Chat pins the current Topic or To-do heading as you scroll.
- **Scroll Navigator** — The Project Chat gutter that visits Topic and To-do sections in reading order: A → B → A gives three stops, not two. Edge cues show whether conversation continues in either direction, even beyond loaded messages.
- **To-do conversation** — A filtered view of one to-do. Messages sent here belong to it until you switch or choose All messages. From All messages, a direct reply to one to-do or its response also assigns that turn. [Grouping and pane behavior](../agent/todo-pane.md)

## Workspace and session lists

- **Workspace modes** — **Chat** (also labeled **Main**), **VS Code** and **Browser** change what you see, where available. **Terminal** opens separately. Changing modes does not change the Session’s **Working Directory**, where its tools run.
- **Workspace Navigator** — Switches between **To-dos** and session lists. **Project Sessions** shows the current project; **All Sessions** spans projects. **My Sessions** is both the User Session group alongside **Delegated** and a cross-project list of User Sessions.
- **Project rail** — Switches between Global Chat and projects. The **breadcrumb** shows the path back to the owning conversation or Project Chat.

## Coordination and automation

- **Delegation** — Assigning work to another Session. A **Session Family** relates independent Project Sessions as root, children and descendants. The root controls resolution and restoration. **Workboard** is the shared board for family assignments and updates, not the permanent chat’s to-do list.
- **FYI** — Context delivered with the recipient’s next human message. It never wakes the recipient. Use a **prompt** for a request, **queue** for ordered work or **steer** for a correction. **Result delivery** separately specifies a reply, a background notification or no result. [Delivery rules](../agent/communication.md)
- **Automation** — Configured work triggered by a schedule, event or webhook, or run manually. A **run** is one execution; an **Automation Session** hosts its Conversation and is not a Project Session. The **Automations** tab of the Workspace lists those of one project, or of all in Cake Chat. A **scheduled message** instead sends input to an existing Session, for example for a requested check-in, or changes its model. Both can wait for a time or a **trigger**: a plan limit or its reset, the end of a Session or group of Sessions, or a **check**, a script that Cake runs at an interval until it prints something.

## Review and completion

- **Worktree** — A Git checkout where a Session can work independently. Specify **Managed Worktree** when Cake’s lifecycle policy matters and **Git Worktree** when discussing Git’s authority over the checkout.
- **Review** — Inspecting changes. A **review thread** keeps feedback tied to its subject. **Review Chat** is a Side Chat with review context. Feedback or a report is not approval to merge or resolve.
- **Readiness** — A declaration that the assigned work is complete and scoped checks passed at a specific commit. It is neither repository-wide validation nor merge authorization.
- **Merge** — Integrate committed changes into the target branch. **Auto-merge** is the project’s opt-in that lets finished delegated work land without the user, subject to safety checks. It is independent of the merge queue, which is how work lands. **Resolve** closes a Session’s active work; **Restore** reopens it. Merge alone does not resolve, and resolution does not merge. Importing Side Chat dialogue into a parent is a separate history operation. [Landing policy](../agent/auto-merge.md)
- **Merge queue** — Work of one repository that waits to be checked together: finished delegated work while Auto-merge is on, and what the user added. A **batch** is what one check covers. The **check command** is the project’s own; Cake only reads its exit code and, if it can tell the steps apart, which one failed. If it fails, a **batch agent**, a session that Cake starts, decides how that batch goes on. A **merge manager** is the session that the user chose to decide what merges and when, instead of the queue’s timer. [Merge manager](../agent/merge-manager.md) A batch is **paused** while the target branch fails the same check without it, and goes on by itself.
- **Command after merging** — The project’s own command that runs in its checkout after Cake merged work into it, such as an install of packages. It is no check: the work has merged already. [Command after merging](../agent/auto-merge.md#command-after-merging)
- **Fast track** — The way around the merge queue for a delegated session: it merges as soon as it is ready, after the checks for its own change only. The user or Project Chat chooses it, never the session. [Fast track](../agent/auto-merge.md#fast-track)

## Widgets and artifacts

- **Widget** — An interactive surface, such as a form or diagram. An **Interview** collects a structured response and can use a widget without creating an Artifact.
- **Artifact** — A reusable deliverable linked to Sessions or families. A **revision** records one version. A widget can be an Artifact with saved state; not every widget or formatted message is one. [Artifact policy](./s4-artifact-protocol.md#product-boundary-and-presentation)

---

The following architecture reference uses qualified names where ownership matters. In particular, **permanent Cake Chat** refers to the shared implementation of Global Chat and Project Chat unless a scope is specified.

## Authority and state

### Authority

The system that owns a fact and can reconstruct it after Cake restarts. Every
durable fact has exactly one authority.

### Identity

A stable value that answers **which entity is this?** Identity survives runtime
release and projection replacement. `PiSessionId`, Cake Session IDs, Project
IDs, and artifact lineage IDs are identities. Identity is not a capability and
does not imply that an entity is currently materialized.

### Reference

A bounded value that identifies another independently owned entity, optionally
with routing or display metadata. A Reference does not transfer ownership and
must not copy the referenced entity's authoritative payload. Project Session
workflows join Side Chat, Subagent Session, review-thread, artifact-link,
and Session Family references only at the focused surface that needs them.

### Handle

A scoped capability for operating one live resource. A Handle is neither an
identity nor persisted state. Releasing a Handle releases that capability lease;
it does not delete the entity.

### Runtime

Live execution machinery with a resource lifetime. A Runtime may be acquired
and released repeatedly for one durable identity. Runtime state is not a durable
transcript unless its authority explicitly persists it.

### Snapshot

A complete representation of current state at one point in an authoritative
sequence. A Snapshot describes one observation boundary and is not necessarily
persisted by Cake.

### Event

One typed occurrence after a snapshot. Events report state transitions or
runtime activity.

### Update

An item emitted by an observation Stream. An update is either an initial
snapshot or a subsequent event.

```ts
type Update<Snapshot, Event> =
  | { readonly _tag: "Snapshot"; readonly snapshot: Snapshot }
  | { readonly _tag: "Event"; readonly event: Event };
```

### Projection

A purpose-built, validated, derived representation assembled from one or more
authorities for a consumer. A Projection may itself be delivered as a Snapshot
and then updated by Events. Focused Project Session-related views and renderer
Models are projections; they are not additional authorities.

### Revision

An ordering marker within one observation boundary. Revisions detect ordering,
duplication, and loss; they are not global application versions.

## Sessions and conversations

### Pi Session

The Pi-owned conversation backing a materialized Cake Session. For regular Pi,
this is the transcript identified by `PiSessionId` and represented by Pi's session
files, with Pi-owned messages, tool history, branches, compaction, and format.
A permanent chat runs on a chain of them; see
[Pi backends](./cake-architecture.md#pi-backends).

### Pi Session Runtime

A live, scoped Pi resource operating on a Pi Session. It accepts prompts and
other runtime operations and emits live events. Releasing it does not delete
the Pi Session. Turns and queues have runtime lifetime. A permanent chat keeps its own
queue, so that it survives a change of session.

### Conversation

The transcript-bearing concept presented by Cake. Every materialized Cake
Session has exactly one Conversation. Pi remains the durable authority for that
Conversation's messages, tool history, branches, compaction, and transcript
format. Cake projects purpose-built `ConversationSnapshot` and
`ConversationEvent` values; raw SDK objects stay inside `src/services/pi`.

A Conversation is not a Cake Session: it does not own Project routing,
lifecycle, relationships, review threads, or artifact links. A staged, unsent
chat is renderer state and is neither a Conversation nor a Cake Session.

### Cake Session

The abstract Cake domain entity for one conversational session. In existing implementation terms, the conceptual union is:

```ts
type CakeSession =
  ProjectSession | CakeChatSession | DiscussionSession | SubagentSession | AutomationSession;
```

Every materialized Cake Session has exactly one Conversation backed by exactly
one Pi Session. Cake owns the kind-specific identity, metadata, relationships,
and policy; Pi owns the Conversation transcript, durable by default or in-memory
for an explicitly ephemeral private worker.

### Project Session

The top-level, Project-associated Cake Session aggregate root that users open
from the sidebar. A Project Session **has one primary Conversation** and
coordinates or references its Project, Working Directory, lifecycle,
Side Chats, Subagent Sessions, review threads, artifact links, and
Session Family membership. Those authorities remain focused: the aggregate
projection joins bounded references and summaries rather than copying Pi
transcripts, artifact payloads, Git state, or review storage into a god object.

A renderer that knows the Project Session target subscribes directly through
`conversations.observe`. Project, lifecycle, Review, Side Chat, subagent,
artifact, Session Family, and scheduled-message facts remain in focused
authorities and renderer Models instead of being copied into a Project
Session-shaped payload. The renderer consumes these projections but does not
define Project Session ownership.

### User Session and Delegated Session

Both are normal Project Sessions, from sustained design through authorized coding.
Their persisted `purpose` describes the working relationship, not permissions,
lifecycle, importance, pinning, family membership or creator identity.

- **User Session** (UI: **My Sessions**): created by a human, or explicitly on
  their behalf for direct ongoing work. Discussion-context handoffs briefly greet
  and wait for the human, rather than starting an autonomous assignment; explicit
  human instructions to begin work take precedence. Launch intent may request
  reading, investigation and recommendations without authorizing implementation.
  The first accepted prompt links the session to a to-do in its Project unless
  already linked. Project Chat can discover the session
  through to-dos; creation sends no FYI and assigns no work to Project Chat.
  No relay or replacement session is needed to move from discussion to coding.
- **Delegated Session** (UI: **Delegated**): an agent-created assignment normally
  returning results to its delegator. Human steering does not silently convert it.

Purpose changes both ways through one path: the session menu's **Move to My
sessions** / **Move to Delegated**, or the agent command `sessions.set-purpose`.
Identity, Pi context, worktree, running work and to-do associations stay intact;
in-flight provider work finishes uninterrupted, and the existing runtime reads
current relationship guidance at the next turn. Creation purpose and parent
provenance remain separate historical facts.

- **To User**: owed assignment reports retire, and each other owner gets a short
  passive notice that its report was dropped. Future explicit cross-session
  requests still work. Work that it declared ready does not land any more, also out of the merge queue.
- **To Delegated**: the caller becomes the owner (a human's move hands it to the
  session's Project Chat). Results of turns running at that moment go to the
  owner using its chosen result delivery.

Landing follows purpose, checked again at merge time. A Delegated Session with a
managed worktree lands by the settings of its Project, whoever delegated it. A User
Session never lands by itself; the user merges it or adds it to the merge queue,
and it stays open afterwards. Work declared ready under one purpose needs fresh
readiness after a change.

Legacy sessions without explicit purpose remain User Sessions. Storage does not
guess intent from creators, human messages or historical transcript parsing.
User Sessions sort first, preserving prior order within each purpose; mixed
session links carry individual cues without classifying or reordering to-dos.

### Cake Chat Session

A permanent conversational assistant, either Global Chat or a Project Chat
bound to one registered Project. Both use the same runtime, tools, conversation UI,
and independently observed Conversation. Each scope owns separate sessions, dialogue,
topics and side chats in [chat memory](./cake-storage.md#permanent-chat-memory). Project Chat is not an ordinary task Project Session or a Session Family.

Global Chat retains its stable identity. A Project Chat's stable address derives
from the registered project path and is discoverable through sessions.list/app.state.
Chats may message each other or delegate directly to independent Project Sessions;
there is no mandatory routing hierarchy. Quiet digests, composing holds, read status,
and delegated-task activity target the requesting chat, never a shared global inbox.

The project rail opens Project Chat. The session list’s plus action creates a
Project Session. Project Chat’s own conversation activity is distinct from
activity in delegated Sessions.
Project Chats offer VS Code and Terminal at the registered project root; Browser Mode
is available to both scopes. Shared presentation Stores and workspace components own
these surfaces. Ordinary project execution still belongs in task sessions or workers.

Browser Mode keeps arbitrary pages alive when hidden: Cake cannot know whether
reloading would lose an unsaved draft, navigation history, or agent state. Each
window keeps at most two inactive, pristine `about:blank` views warm; older
blank views are recreated on demand. The selected page and pages used for
inspection or automation are not part of this limit. **Close browser page** in
the toolbar explicitly discards that session's page after confirmation, without
closing the conversation or changing cookies or other shared browser storage.

Permanent chats have no resolve/delete/rename/split lifecycle. They remain separate
from Project Session catalogs. Side Chats branched from their messages are not additional Cake Chat Sessions.

### Side Chat

A human-created Session anchored to a parent Conversation. In a Project
Session the anchor can be at session, assistant-message, review or source scope. Cake owns the anchor and regenerates read-only parent context; Pi owns
the Side Chat's transcript. Existing domain types and storage use `DiscussionSession`.

Either permanent chat can also parent Side Chats, anchored to a whole
message or a selected passage. A permanent chat’s Side Chat is a fork of the parent’s
session after the anchored exchange, or starts from chat memory if the integration cannot
fork. A fork continues from the parent’s
exact context, separately from the parent, and keeps its quick-check tools. Both
native forks and regular sidecars inherit their originating conversation's applicable
permissions and tools, preserving explicit user restrictions. Their
own identity is used for messages; parent-scoped controls retain the originating authority.
They can address the originating conversation with `sessionId: "parent"`.
Permanent-chat forks share the actual parent's to-do list and can ask interview questions. To-do
changes are immediate and do not require merging the conversation. Forks from Project Chat
share the project's list; forks from Global Chat share its separate list. They do not consume the parent's selection or reminder acknowledgments.
When the parent cannot fork there, creation fails visibly; no fallback conversation is created.

The user can merge new side-chat dialogue into the parent's Pi-owned history while
both chats are idle. Each incremental import appears as a collapsed, attributed
historical group at the merge point. Importing starts no turn, replays no tools,
and does not close the source or complete to-dos. Inherited context is excluded;
imported originals remain available to parent memory and exact recall.

### Subagent Session

A private Cake Session **owned by a parent Cake Session**. Cake owns its stable
parent-scoped handle, fixed tool boundary, concurrency, retention, and visibility
policy. It is never a Project Session and does not expose its backing Pi Session
identity to the renderer. Cake Chat project investigators are bound to an explicit
registered project root. They are read-only and start [without the project's
instructions and skills](../development/agent-architecture.md#what-a-read-only-subagent-starts-with),
unless started with `allowMutations: true`, which permits scoped,
reported operational mutations. Project-free general researchers have no
repository resources and only read/bash/message_parent. Both Cake Chat modes
end on explicit close, backend shutdown, or the first idle moment 30 minutes
after creation; turns have no time limit. Pi owns their private on-disk history;
Cake retains handles, recovery intents and compact receipts/reports, not a second transcript.
`sessions.fork` creates this role with inherited settled parent context in a managed
worktree. Context inheritance never creates a human Side Chat. Fresh-context
investigators use `subagents.start`; coding uses `sessions.create`. Handles and result
routing survive restart. Ordinary Project Session subagents retain their explicit-delegation policy.

### Session Family

A durable Cake-owned, recursively nested relationship among independent Project
Sessions. A Session Family has one root; every non-root member has exactly one
immediate parent, and each parent's direct children retain stable creation order.
Every member remains an independent Pi Session with its own transcript, runtime,
context, model configuration, and fixed Working Directory. Family identity and
membership are not Pi transcript ancestry. Only the root owns resolution;
every child inherits its immediate parent's resolution recursively. Transcript
placement and renderer projections do not give children independent lifecycle state.

### Coordination Thread

A lightweight Cake-owned binding between two Cake Sessions. It owns participant
routing, correlated message IDs, optional message limits, delivery projection,
and closure state. It does not own or copy either Pi transcript, and it never
implies autonomous delegation.

### Turn

One user request and the resulting agent activity until it settles.

### Message

A durable transcript entry in a Pi Session. Streaming parts update a Message;
they are not separate Messages. A cross-session message remains an ordinary Pi
user Message carrying validated Cake coordination metadata; its Cake message ID
correlates delivery state but is not a second transcript identity. Its explicit
response expectation says whether stopping without a correlated reply requires a
sender notice; informational messages and generated notices create no response
obligation.

### Artifact

A reusable deliverable that the user benefits from opening, revisiting, or exporting
outside the conversation flow. Artifact status is an explicit product choice, not
something inferred from length, content kind, or syntax. An explicitly requested
text document, interactive visualization, or exportable data set may be an Artifact;
ordinary Markdown remains conversation content even when it contains Mermaid, a
small table, or another richly rendered block. Text/Markdown artifacts require an
explicit user request unless a spec serves as a shared, durable reference for the
session after compaction or for child sessions coordinating implementation.
Investigations, explanations, ordinary implementation details, progress, and reports
stay in chat by default. See [artifact product policy](./s4-artifact-protocol.md#product-boundary-and-presentation).

An Artifact is a global Cake-owned lineage of immutable full-snapshot revisions.
A lineage is **linked to**, never owned by, either a Cake Session or a Session
Family through explicit references. A link follows the latest revision or
pins one exact revision, without copying payload bytes or appending a Pi entry.
Any effectively linked session may publish the next revision with compare-and-swap
against the latest revision. Cake owns bounded payloads and lineage metadata; Pi
owns only transcript references to stable `cake://artifact/<lineage-id>` or exact
`cake://artifact/<lineage-id>@rN` refs.

### Interview

An independent structured-input workflow through which an active Pi tool call
waits for one validated user response or cancellation. An Interview is not an
Artifact: it has its own contracts, RPC, transcript metadata, and session-owned
Store instances, and never enters the artifact repository or panel. It may use
trusted fields or a sandboxed widget. See [interview ownership](./interviews.md).

### Blocking request

A transient reverse request to a renderer. Interviews are one kind; other kinds
include renderer queries and project-control interactions. The shared request
coordinator owns correlation and settlement, not each workflow's product state.

### Cake Session Runtime

Cake's scoped adapter around **exactly one Pi Session Runtime for exactly one
Cake Session**. It attaches the Cake Session kind's capabilities, hooks, and
projection policy without replacing Pi's execution machinery.

### Cake Session Handle

The scoped Handle for one Cake Session Runtime. It exposes Cake-owned operations
and a Conversation observation Stream for the lifetime of its Effect Scope.

## Projects and filesystems

### Project

A directory registered with Cake and identified by `ProjectId`. A Project does
not have to be a Git repository.

### Repository

A Git repository discovered by the `Git` service. Git owns repository facts.

### Working Directory

The actual directory in which a Project Session and its tools operate. A
Project Session may use the Project root or a Managed Worktree path.

Use `workingDirectory` in new architecture and contracts. Avoid the ambiguous
bare term `workspace`, which Pi, VS Code, Git, and Cake use differently.

### Git Worktree

A worktree reported by Git, including its path, branch, and head. Git owns
whether it exists and its repository state.

### Managed Worktree

Cake-owned metadata and lifecycle policy around a Git Worktree. Cake records
why it exists and which Project or Project Session uses it; Git remains the
authority for the checkout itself.

## Models and model selection

### Pi Model Reference

The stable provider and model identifiers of a model known through Pi. The
reference may remain stored while unavailable.

### Model Selection

A concrete Pi Model Reference plus the Pi thinking level and other supported
execution settings, ready for Pi to use.

### Model Preset

A named Cake-owned configuration that resolves to a Model Selection. Cake
preserves an unresolved preset and reports its state rather than silently
substituting another model. A preset may name an integration; as the default, it
selects that integration for new Project Sessions. A launch fails, and names the
preset, when the integration is off or no longer offers the model.

The default preset is the newest unexpired **temporary default**, or else the
user's permanent choice, their **go-to**. Temporary defaults stack: each one may
have an expiry, and removing or outliving one reveals the next. Cake stores the
stack and derives the default, so expiry needs no write. Sessions that exist
keep their own model. Choosing a new go-to ends every temporary default.

Public Cake operations accept a model as either a configured preset name or an
explicit provider, model ID, thinking level, and optional Fast mode setting. A
string always names a preset; it is never interpreted as a raw model ID. Cake
resolves a preset from authoritative application configuration when the
operation executes and passes the resulting concrete selection to Pi. The
result is a snapshot, not a live binding to later preset edits. Agents omit the
model unless the user requests one. When a session launch (session,
child, or workflow agent) omits the model, Cake snapshots the configured
default preset's complete settings; only when no default preset is configured
does it snapshot the calling session's current model, thinking level, and Fast
mode setting instead. Workflow runs take that snapshot once at run start. Project
Session subagents that omit the model resolve like session launches. A Cake
Chat subagent that omits the model follows the Cake Chat Subagent default model
setting (Settings → Cake Chat). Inherit (the out-of-the-box value) snapshots
Cake Chat's current model, thinking level, and Fast mode, using the default
preset only when there is no current model; Default behaves like a session
launch; Utility, a chosen preset, or a chosen model are used exactly and fail
clearly when unconfigured or deleted. Existing sessions, resumes, and forks keep their own configuration.

### Utility Model Preference

Cake's selected Model Preset for bounded, non-session work such as titles,
Managed Worktree names and the little guy in Settings. Pi executes the resolved selection; Cake owns the
preference and feature policy.

### Non-chat Model Preference

Cake's optional backend-owned provider/model reference for image generation or
classification. Absence leaves selection to the agent. The preference is advisory,
not a restriction: an explicit requested reference takes precedence, and an
unavailable reference produces an explicit error rather than silent substitution.
Eligible Project Session codemode scripts resolve it through
`models.select-non-chat`, then execute through Pi's native `models` API. It never
changes chat presets or the utility model, enables tools, or starts background
classification or Auto routing.

The image preference can also name an image model of another integration, with
`integration`. `images.generate` uses it in every session; without a preference it
uses Pi. Image models are a list of their own, apart from agents and chat models.

Use Pi's term **thinking level**, not `reasoning level`, in new contracts.

## Effect architecture

### Service

An Effect Context capability that touches or represents the outside world.
Examples are Pi, Git, the filesystem, storage, Electron, VS Code Server, a PTY and the IPC boundary. A service has Effectful methods
and may own scoped resources.

A service may represent a deliberate concrete dependency such as VS Code
Server; it does not need to be a generic abstraction intended for swapping.

### Live Layer

The production Effect Layer that implements a Service. Test Layers provide the
same Service contract with controlled behavior.

### Domain module

A cohesive module of Cake business logic. It exports free Effect operations
that combine Services and enforce Cake policy. A domain module is not an Effect
Context service.

### Domain operation

A named, free Effect function exported by a domain module, usually created with
`Effect.fn`. It may yield any Services it needs.

### RPC protocol

The shared Effect RPC group and Effect Schemas defining commands, queries,
subscriptions, successes, typed failures, and middleware across Electron IPC or
the network transport. Transport choice does not change domain authority.

### Query

An RPC that reads current information without requesting a state transition.

### Command

An RPC that requests a state-changing operation.

### Subscription

A streaming RPC whose lifetime is scoped to its consumer and renderer
connection.

## Renderer architecture

### Renderer application state

Window-local state needed to operate Cake's UI: selection, loaded surfaces,
pending operations, drafts, loading and failure states, panel state, and
workflow coordination.

### Renderer Client

A renderer-local, typed Promise API grouped by semantic Cake capability. It is
the imperative adapter over the window's generated Effect RPC client and
runtime. It propagates `AbortSignal` cancellation into Effect interruption and
hides Layers, Fibers, transport envelopes, and RPC implementation details from
Stores and React.

### Model observer

The renderer's single window-owned Stream-to-Model boundary. It listens to
current-first Effect RPC Streams, applies authoritative snapshots with
`applySnapshot`, and reduces subsequent validated Events transactionally. It
uses direct, batched Model mutations for incremental entity changes. It owns Model observation demand and each observation's cancellation handle.
The renderer runtime's narrow Stream helper handles interruption and retries
that Stream with an Effect Schedule. The observer trusts each source's
current-first, ordered update contract rather
than implementing a second revision protocol. Renderer bootstrap attaches it
to the mounted Root Store so it can reactively discover current loaded Models;
feature Stores and Models never access the observer.

### Window state persistence

Window-owned renderer infrastructure that loads one versioned r-state-tree Store
snapshot before the Root Store mounts, then observes snapshots from the mounted
Store tree and saves them through `Client`. It is not a Store, does not
participate in Store Context, and never reapplies storage to a mounted Store.

### Store

An r-state-tree behavioral component owning window-local renderer application
state, application/UI logic, workflow operations, cancellation, and concurrency
policy. Stores read Models and invoke `Client`; they do not
consume Effect directly or contain Cake business rules or privileged
implementations. Stores compose as stateful components: parents coordinate children
according to behavioral ownership and lifetime. Many small, isolated Stores can be
the appropriate model of a complex application. Count and depth are not quality
metrics; duplicated authority, leaked internals, and unrelated responsibilities are
the concerns. Composition does not require parents to forward each child's API.

### Model

An r-state-tree reactive representation of a validated entity such as a
Project, Cake Session, Message, Artifact, or Review Thread. Models represent
current projected state and synchronous invariants. Models know nothing about
Streams, RPC, revisions, reconnects, or synchronization; the Model observer
populates them through snapshots, and Stores and React read them reactively.

### React-local state

Focus, measurement, hover, animation, browser selection, and isolated input
state whose lifetime is one component. Shared workflow state does not belong
here.

## Extensibility

### Pi Extension

Executable code loaded by Pi and bound to a Pi Session Runtime. Its executable
lifecycle belongs to `CakeSessionRuntimes`; discovery and diagnostics belong to
`PiAgentResources`.

### Session Plugin

A control surface durably bound to one Cake Session and mounted in a named
semantic slot whenever that session is shown. A Session Plugin is either a
first-party prebuilt control configured with validated state or generated React
for a genuinely custom need. Its definition, private JSON state, and
session-shared named JSON state survive turns, unmounting, window closure, and
application restart. A user-owned hidden preference is independent of
agent-managed state, so updates and replacement do not reopen a hidden plugin.

Generated Session Plugins execute in Cake's opaque-origin widget sandbox. The
host supplies live semantic theme tokens and owns the always-available Hide/Show
control. The host-bound `useCake()` capability invokes the owning session's
actual Cake operation registry; `usePluginState()` addresses the current
plugin's durable private state; and `useSharedState(key)` addresses durable named
state shared only among plugins in the same session. Ordinary React state such
as `useState` belongs only to one mounted iframe and resets on unmount. Session
Plugin data is removed on explicit plugin deletion or permanent deletion of the
owning Cake Session, not on hide, resolution, or runtime release.
