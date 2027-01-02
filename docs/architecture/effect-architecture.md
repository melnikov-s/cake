# Cake Effect architecture

This document is the normative technical architecture of Cake. See
[`cake-vocabulary.md`](./cake-vocabulary.md) for canonical terminology and the
[documentation map](./README.md) for document responsibilities. Feature behavior
and operational evidence belong in the linked focused guides.

## Architectural model

Cake is one logical application with a shared backend and privilege-separated
hosts. The diagram shows local Electron: main and each renderer window have
separate JavaScript heaps and Effect runtimes, joined through Effect RPC. The
standalone Node host reuses the backend graph; browser and remote Electron
clients use the same contracts over the network rather than the local preload.

```mermaid
flowchart LR
  subgraph Renderer[Sandboxed renderer process]
    React[React]
    StateTree[r-state-tree Models and Stores]
    Observer[Window observers]
    Client[Client]
    Runtime[Renderer Effect runtime and CakeIpcClient]
    React --> StateTree
    StateTree --> Client
    Observer --> StateTree
    Client --> Runtime
    Observer --> Runtime
  end

  subgraph Boundary[Validated boundary]
    Protocol[Effect RPC protocol and Schemas]
    Preload[Narrow preload transport]
  end

  subgraph Main[Electron main process]
    Server[CakeRpcServer]
    Domain[Cake domain operations]
    Services[Outside-world Services]
    Server --> Domain
    Domain --> Services
  end

  Runtime <--> Protocol
  Protocol <--> Preload
  Preload <--> Server
```

There is one r-state-tree per renderer window and one renderer Effect runtime
hidden behind renderer infrastructure. Main contains an Effect service graph,
not another state tree. A Layer, Scope, Fiber, Store, Model, or service object
never crosses the process boundary.

## The core separation

Cake uses three primary implementation categories.

### Services touch the outside world

A Service is an Effect Context capability representing an external system,
native boundary, persistence boundary, or process transport. Services expose
Effects and Streams and own resources through Scope where necessary.

Primary Services are:

- `CakeSessionRuntimes`, `PiModels`, and `PiAgentResources`;
- `Git`;
- Effect Platform `FileSystem`, `Path`, `HttpClient`, and command execution;
- focused typed storage Services;
- `VsCodeServer`;
- `Terminal`;
- `Electron`;
- `InlineWidgets`;
- `CakeIpcClient` in the renderer and `CakeRpcServer` in main.

Cake does not introduce generic abstractions for dependencies it has chosen
concretely. In particular, `VsCodeServer` exposes VS Code-specific behavior;
there is no editor-neutral service.

### Domain modules implement Cake business logic

Cake domain modules contain free, named Effect operations. They yield Services,
combine their capabilities, and enforce product policy.

```ts
export const create = Effect.fn("ManagedWorktrees.create")(function* (
  input: CreateManagedWorktreeInput,
) {
  const git = yield* Git;
  const storage = yield* WorktreeStorage;
  const piModels = yield* PiModels;
  // Cake naming, creation, rollback, and persistence policy
});
```

Domain modules are not Context services. Pure policies may live beside the
Effect operations that use them.

Substantial Cake workflows live in named backend operations. Runtime assembly,
Pi callbacks, and RPC handlers connect callers to those operations, adapting
inputs, caller context, cancellation, and results. Keep small adaptations inline;
do not add forwarding Services or a generic workflow engine. An operation may
compose the capabilities needed to enforce its policy without being divided
merely because it involves several entity types. Family message routing, for
example, keeps reply selection, correlation, admission, delivery, and receipt
bookkeeping together in `sessionFamilyMessaging.route`, behind a thin runtime
callback.

This does not leave live workflow state ownerless. Existing process-scoped
capabilities retain queues, operation state, and Fibers; domain operations supply
Cake policy. For example, `worktreeLandings` owns landing semantics while its
coordinator owns the repository queue and accepted operation lifetime. Storage
Services own persisted records, and renderer Stores own local presentation.
`src/layers/` composes domain callbacks with capabilities without reversing
Service dependencies. These are existing ownership roles, not a requirement to
add a new abstraction or one coordinator per operation.

Representative modules are:

```text
application
projects
conversations
projectSessions
cakeChats
discussionSessions
subagents
modelPresets
utilityWork
managedWorktrees
reviews
artifacts
workingDirectoryTerminals
```

Shared conversation functions live in `conversations`; Project Sessions, Cake
Chat Sessions, Side Chats, Automation Sessions and Subagent Sessions do not implement
parallel Cake-owned conversation engines. Kind-specific modules own creation (`start`),
lifecycle, catalog metadata, and the acquire options that attach Cake policy to
the shared conversation hooks (`admitTurn`, `onSessionChanged`,
`onTurnSettled`). Once a Project Session, permanent chat or Side Chat exists, the
renderer prompts, queues, steers, stops, edits, and configures it through the
one `sessionChats` group addressed by its Pi Session ID.

### Renderer infrastructure adapts RPC; Stores own application state and logic

The window's renderer infrastructure owns `CakeIpcClient` and the Effect
runtime. A permanent typed `Client` executes semantic commands as
Promises and propagates optional `AbortSignal` cancellation to Effect Fiber and
RPC interruption. The runtime's common observation primitive consumes RPC
Streams and returns cancellation handles to focused window-owned observers. The
Model observer applies authoritative snapshots to stable r-state-tree Models
with `applySnapshot` and reduces subsequent ordered Events transactionally,
using direct, batched Model mutations for incremental entity changes. Separate
application-state, agent-availability, and VS Code observers apply their streams
to the Stores that own those projections. Renderer bootstrap attaches these
observers and window snapshot persistence to the mounted Root Store; none is a
Store.

A window-owned RootProjection Model owns the authoritative data projections currently
loaded by that renderer independently of Store and React lifetimes. It owns canonical
LLM identities and resource identities once; sessions select LLMs through model references.
Session-owned model options and resource usages reference those shared identities while
retaining runtime-specific authentication, capabilities, discovery, and activation data.
Session Stores receive these Models as dependencies. Loaded Project Session identity
is independent from observation lifetime: pins and bounded warm observations follow
the renderer's session-retention policy.
Evicted projections release transcript data, and persisted loaded identities do not
demand subscriptions at startup. Window teardown first stops native events and Model
synchronization, then disposes the Store tree, and finally disposes the Models.

Renderer Stores read those Models, invoke `Client`, and own window-local
application/UI logic and repeated-call policy. They do not import Effect,
`CakeIpcClient`, RPC definitions, Pi, Git, storage, Electron main
implementations, or Cake domain operations.

React renders Store and Model state and invokes Store intents. React does not
construct RPC requests or subscribe directly to main-process event sources.

## Main and renderer runtimes

### Main runtime

Electron main selects `userData` and synchronously claims its single-instance lock
before constructing the production graph or awaiting Electron readiness. A denied
secondary launch exits without acquiring backend or native runtime resources.
The primary creates one production `ManagedRuntime` from the saved host selection.
Local mode uses `MainLive`; remote mode uses `RemoteMainLive`, acquiring only actual
native capabilities and device-local presentation storage, with no Pi/backend workers.
Host changes require confirmed relaunch. The remote renderer's single runtime composes
the existing network and preload clients behind typed group routing; Stores remain
transport-independent. Both local Electron and the standalone Node host acquire the same `makeBackendLive` graph;
there is no second local/headless implementation or per-endpoint runtime registry.

```text
MainLive
├── BackendLive
│   ├── FoundationLive           # platform, storage, Pi, Git/worktrees, projects, client state
│   ├── HostLive                 # optional real native capabilities supplied by Electron
│   ├── SessionWorkflowsLive     # session environments, runtime hosts, coordinators
│   ├── InitializedLive          # application state and registered-project access
│   └── BackgroundWorkersLive    # scheduled delivery and Session Family recovery
├── SharingLive                  # live desktop-local attachment to that backend Context
└── RpcLive                      # the host-supplied Electron Effect RPC endpoint
```

Shared startup subgraphs use `Layer.suspend` as a memoized composition boundary.
Memoizing leaf Services does not memoize `merge`/`provide` composites: repeatedly
traversing a shared diamond graph otherwise retains redundant Scopes and finalizers.
These boundaries share the graph within the existing process runtime and MemoMap;
they do not introduce another runtime or change Service ownership and shutdown.

The Node host supplies `Layer.empty` for native capabilities and can explicitly enable
the standalone backend WebSocket endpoint and basic browser asset serving. The
backend owns VS Code servers and companion commands; the network listener forwards
only a live desktop's lease-scoped code-server workbench, while `RemoteMainLive`
owns native views without acquiring a backend. URL opening and rendered-widget
capture are optional at their use boundary and fail explicitly when absent;
ordinary Project Session acquisition needs none of them. Terminal ownership is in the backend but PTYs are
lazy. Window persistence, attachment dialogs, native views and protocol serving
remain in the Electron host.

Project Session lifecycle is free domain policy in `projectSessionLifecycle`, not a capability or
Layer in this graph. These are ownership-oriented capability groups, not separate runtimes or
service facades. They
reuse the same Layer values throughout the graph, so Effect Layer memoization shares each
process capability and resource even when more than one feature group depends on it. Background
workers and RPC acquire only after the session workflow graph is available, and every scoped
resource remains owned by the one `MainLive` process Scope.

`MainApplication` is the Effect program for Electron startup, window lifecycle,
RPC registration, and shutdown. Asynchronous native window-close notifications
enter a process-scoped queue. The independent cleanup operations retain bounded
lifetime without being serialized, and different windows also clean up
independently; shutdown interrupts the scoped consumer and its in-flight
children. Native close-veto callbacks that require an
immediate result remain synchronous, and synchronous manager notifications are
queued into their owning Layer's ordered Effect consumer.

`src/backend/BackendLive.ts` is the shared production backend composition root.
It initializes durable application state and registered-project access before
starting workers or admitting host endpoints. `src/main/MainLive.ts` adds actual
native capabilities and IPC to that one graph. `src/main/main.ts` supplies
Electron/assets/configuration, creates the one `ManagedRuntime`, and starts
`MainApplication`. `src/server/main.ts` uses `NodeRuntime.runMain` with the same
backend Layer, explicit `CAKE_HOME`, and signal-owned shutdown; its process Scope
owns workers and runtime finalization. See [headless backend development](../development/headless-backend.md).
Ordinary Layers and their built-in memoization are the composition mechanism. Cake does not introduce an OpenCode-style custom Layer graph until
concrete composition or replacement problems justify it.

A minimal bootstrap Layer can start the application shell without loading
project resources, VS Code Server, terminals, or Project Session runtimes.

### Renderer runtime

Each renderer window has one small runtime providing `CakeIpcClient` over the
validated preload transport. The basic browser entry uses the same renderer runtime
boundary over the pinned Effect RPC socket protocol and shared schemas instead;
connection hooks project actual connected/disconnected state into its tab-owned shell. `Client` and the renderer runtime's narrow
Stream observation helper are the only ordinary application paths that execute
that client. The
runtime is created once, lives for the window, and is disposed on window
teardown.

`Runtime` keeps its `ManagedRuntime` private and exposes only
`execute(effect, signal?)` and `dispose()`. Commands, Model synchronization,
focused Store observation, native-event Streams, and the RPC smoke harness
all use that execution boundary. It forwards cancellation without translating
failures; command error presentation remains in `Client`, and the
runtime's Stream observation helper retries each failed Stream independently
with an Effect Schedule. Over a network, every observation subscribes again as soon as the
connection is back and starts from a fresh snapshot. `ConnectionStore` alone reports the
connection. `command-delivery-policy.ts` classifies each command: `MessageOutboxStore` keeps a
message until the backend confirms its ID and sends it again under that ID, reads are repeated,
and every other command is sent at most once. The backend's `DeliveredMessages` records each
message ID with its turn ID, so a repeat gets the first answer; a side chat is found again by the
message ID. To let another action join the outbox, record its ID there first and rebuild its answer
on a repeat. A turn that the chat shows as running or settled also confirms its message, so
a late answer does not hold up the next one. The outbox holds a message from the moment its
composer clears, and `outbox-storage.ts` keeps it for the browser's other pages; a Web Lock per page
tells which messages were left behind. The browser Client rejects
unsupported native/window/auth operations before dispatch and routes external links
to its local host. Browser bootstrap never attaches WindowStatePersistence.

Effect execution APIs belong only at explicit runtime or external SDK callback
boundaries. This is a code-review requirement; the former ESLint-only enforcement
was removed with the migration to Oxlint. The main process entry point executes
`MainApplication` and owns runtime disposal. Composition adapters execute only the Promise callbacks
that Pi requires, using the narrow dependency Context captured when the adapter
is built and forwarding Pi's `AbortSignal`. Managed Worktree creation, repository
serialization, landing queues, rollback, and persistence are native Effects owned
by the process-scoped capability and domain workflows. Domain functions, RPC handlers, Electron lifecycle processing,
and VS Code state propagation compose Effects instead of executing them. Runtime construction is restricted to
`main.ts` and `runtime.ts`. Tests may execute Effects in test
infrastructure; the ReviewStorage test constructor therefore lives under
`tests/`, not production source. `Stream.runForEach` and other Stream consumers
construct Effects and are not runtime execution APIs.

```text
Runtime
└── CakeIpcClientLive
    └── Effect RPC client protocol over preload
```

Renderer state stays in r-state-tree Models and Stores, not in the Layer or
runtime. The runtime is an infrastructure implementation detail, not the Store
dependency-injection system.

## Effect RPC over Electron

Cake uses Effect 4's `effect/rpc`; it does not maintain a competing
request/stream/cancellation framework.

The shared RPC definitions use Effect Schema and group capabilities such as:

```text
projects
sessions
cakeChats
reviews
artifacts
managedWorktrees
modelPresets
terminals
vscode
widgets
electron
windowState
```

Inside renderer infrastructure, `CakeIpcClient` is one Effect Service exposing
those named groups:

```ts
const client = yield * CakeIpcClient;

yield * client.sessions.create(input);
yield * client.managedWorktrees.land(input);
yield * client.electron.openExternal(url);

const updates = client.sessions.observe(sessionId);
```

`CakeIpcClient` derives its grouped methods and call results from the shared RPC
Group and the generated Effect client. It has no independently handwritten
operation interface or forwarding list. Void payloads become zero-argument
methods; other payloads retain their decoded schema types. Small explicit
payload adapters derive their argument types from those same RPC definitions.
Focused native-event aliases remain renderer infrastructure for local/remote
Stream composition.

The Promise `Client` derives ordinary command signatures with one mapped type
and builds their forwarding with one schema-driven adapter. Streaming RPCs are
excluded from this command adapter; one-shot synthesis has an explicit consumer.
Semantic payload adapters supply their own argument arity, so optional and
multi-argument calls still append `ClientCommandOptions` without sending them
as RPC payload. All commands continue through the shared cancellation, error,
host-capability, and delivery policy. Result projections, attachment
uploads, native substitutions, and correlated acceptance checks stay explicit.

The protocol provides:

- Schema-validated payload, success, failure, and stream element types;
- generated Effect client operations;
- streaming RPCs;
- interruption and cancellation;
- server handlers and Layers;
- RPC middleware and correlation metadata.

`CakeRpcServer` constructs the shared handler/middleware endpoint and requires a
host-supplied `RpcServer.Protocol`. Electron's `MainLive` supplies its IPC protocol.
The endpoint acquires no backend Layers: additional endpoint Scopes can consume
an already-acquired backend Context without owning its lifetime. Closing an
endpoint interrupts its requests and observations, not the backend's owning Scope.
The standalone Node host now supplies an opt-in WebSocket listener using the pinned
Node socket server and Effect RPC socket protocol. `BackendRpc` defines backend
membership once, and `makeBackendRpcHandlersLive` supplies its typed handlers to both
endpoints without acquiring backend Services. `CakeRpc` extends that protocol with
`DesktopRpc`; the local endpoint adds only those desktop handlers. Keeping those
handler Layers separate bounds inference without operation-name omit/re-add lists.
The network endpoint requires no Electron or WindowStateStorage. The network protocol
replaces untrusted connection/correlation headers case-insensitively and cleans up
connection-owned state on socket loss. `ClientConnections` allocates process-wide logical
IDs across sockets and IPC, independently of native WebContents IDs. Native adapters
resolve the explicit mapping only at their boundary. Desktop Settings can attach/remove
that same network listener at runtime through a local-only `DesktopSharing` capability;
its process Scope, not the calling RPC Scope, owns the attachment. Listener closure does not close the backend
or stop accepted turns. Reconnection re-observes snapshots and repeats only messages, under their own IDs.

The desktop continues to use its Electron-specific RPC transport:

```text
Effect RPC client protocol
→ frozen preload bridge
→ Electron IPC
→ Effect RPC server protocol
```

Preload is deliberately mechanical. It exposes no raw `ipcRenderer`, performs
no Cake business logic, and accepts only the protocol transport messages.
Both receiving boundaries decode untrusted values. Remaining outside-world
commands are partitioned into the `electron`, `filesystem`, `workspaces`,
`managedWorktrees`, `terminals`, `vscode`, `artifacts`, and `widgets` RPC groups.
Each operation carries its semantic payload directly; there is no generic request
envelope or second dispatcher protocol inside Effect RPC. Focused application, artifact, terminal, embedded-editor, and surface Streams
carry renderer-connection-scoped native events to their window-owned consumers.

Main RPC handlers are thin adapters to domain operations. They do not own
business logic. Application settings routes call their owning application operations
directly, adapting payloads, results, and wire errors at the RPC boundary rather
than forwarding through the projects domain. Project authorization and lifecycle
policy remain in the project operations. Effect Schema decodes requests, results,
failures, and Stream
elements once at the process boundary; already-decoded values use ordinary
TypeScript types internally and are not reparsed at each function call. A
process-scoped renderer-request coordinator owns transient reverse-request
correlation and validates the expected Cake Session and renderer connection
before completing a request. It publishes only through the existing native-event
Streams and completes only through the existing Effect RPC response methods.
Native Electron streams belong to the requesting renderer document. Losing the
renderer process or committing a replacement main-frame document interrupts its
streams; same-document navigation does not. The WebContents keeps its logical
connection identity across reloads, but replies to the old document's requests
are not delivered to the replacement. Closing the window interrupts its remaining
in-flight requests and releases its connection identity.

A long-lived operation with independent domain lifetime returns a stable ID or
handle once accepted and reports later progress through a Stream. Interrupting
the short acceptance request is distinct from issuing the domain's explicit
abort command.

### Typed failures and committed transitions

Expected failures use specific Effect error variants that retain the facts needed
for application-level handling. A workflow that commits its primary transition
before follow-up work must distinguish a known pre-commit refusal from failure
after that commit. Do not collapse both into a generic exception or a boolean
meaning “nothing changed.” Feature-specific tagged errors are sufficient; this
does not require a universal result framework, rollback engine, or durable journal.

Preserve those variants through the RPC error Schema and the renderer's Promise
client. `ClientError.domainFailure` carries only explicitly allowlisted, validated
domain outcomes; ordinary Stores remain Effect-free and do not inspect arbitrary
transport objects or parse error strings. Once a domain outcome is received, a
later aborted signal must not replace it with generic cancellation. Actual
transport interruption or an operational failure can still leave the result
uncertain; neither is proof of rollback or permission to replay a mutation.

For Project Session resolution, `ResolutionRejected` denotes a known pre-commit
policy refusal; `ResolutionCleanupFailed` confirms committed resolution and
identifies the observed checkout-cleanup failures. Callers perform normal
post-resolution presentation for the latter while reporting cleanup separately.
See [resolution outcomes](./s1-session-contract.md#resolution-outcomes) for the
focused contract and [the implementation record](../proposals/backend-workflow-refinement.md)
for integration status.

## Pi services

Cake exposes focused Pi capabilities, not one god service. `PiLive` supplies the
regular coding-agent integration. Raw SDK types stop in `services/pi`. See
[Pi backends](./cake-architecture.md#pi-backends) and
[permanent chats](./cake-storage.md#running-a-permanent-chat-on-ordinary-sessions).

### `CakeSessionRuntimes`

`CakeSessionRuntimes` is Cake's internal Effect service for discovery, live
observations and scoped actions. Its `CakeSessionHandle` is not a plugin API.
`IntegrationSessionsLive` is the composition point: it binds the service to the
[standalone TypeScript SDK](../../src/integration-sdk.ts) and registers the built-in
Pi implementation alongside approved [runtime integrations](../development/integrations.md)
and the [built-in integrations](../development/integrations.md#built-in-integrations) the user
turned on. `IntegrationPlugins` owns both; a built-in that is off is listed from static metadata
and never imported.

A missing binding means the legacy Pi owner, using the entire original ID.
Other sessions have an immutable owner and opaque native reference in
`SessionBindingStorage`. The binding holds routing, configuration, display
metadata and pending turn IDs, never a transcript or a second queue. Listing
these rows does not open a session. Removing an integration closes its leases
without deleting bindings, and looking up an unavailable owner fails until it
is installed again.

The SDK's `open` receives a scoped host and publishes projections and settlement
events. The owner accepts stable turn IDs, handles cancellation, and can expose
native queue control, history, model configuration and receipt evidence. Cake
uses receipts to reconcile an ambiguous submission rather than sending it again.
Keep runtime-specific implementation details behind the adapter; shared
conversation and family workflows use the session service.

The regular-Pi IDs-only stream discovers session identities from filenames without statting or parsing
transcripts; lifecycle workflows use it when they do not need display metadata. The catalog stream
discovers sessions from filename and filesystem metadata, then opens each Pi JSONL transcript to
derive its bounded title from the latest session-name entry or first user message. Pi is the sole
durable title authority. Runtime title changes publish scoped title events so active
renderer projections update immediately, including started sessions still awaiting
registration in the disk-backed catalog. Cake owns a versioned resolution index and
separate project routing metadata; Pi files remain in their normal directory.
Active catalogs load resolved IDs once and filter filename metadata before opening
Pi transcripts for titles. Resolution belongs to standalone sessions and family roots.
Child transcripts stay in place and inherit the root's metadata-derived resolution through domain policy. Family catalog and conversation
Streams project this derived state; renderer Models are window-lifetime read projections, not
independent child lifecycle authorities. Root transitions and turn admission share the family
lock. There is no persisted member-resolution synchronization journal.

A `CakeSessionHandle` is the scoped capability for its Cake Session Runtime. It
exposes a purpose-built Conversation observation Stream and operations such as
prompt, steer, follow-up, abort, execute command, set model, compact, fork, and
reload. The Handle is not the Cake Session's identity or persistence record. Runtime acquisition is keyed and scoped: concurrent consumers of one
session share one process-local runtime, and the final release disposes it.
The permanent coordinator retains an application-scoped lease after assembly;
closing its pane does not release its final lease. Its document-kernel readers
can inspect history without constructing a live Harness. Available operations
follow the kind's capabilities; shared handles do not grant Cake Chat Project
Session fork, rename, or resolution behavior. Conflicting runtime-defining options
never silently reconfigure an acquired runtime.

Keep fixed runtime configuration distinct from live application policy. Session
identity, Working Directory, and engine/capability profile belong to acquisition;
mutable family membership and lifecycle eligibility do not become fixed merely
because a runtime captures callbacks. Query those authorities when an operation
executes. `projectSessionAgentPolicy.read` supplies current Project Session family
information and agent fork/deferral policy; its snapshot is not an admission
permit. Operations retain authoritative eligibility checks and existing admission
locks where required. Do not recreate runtimes or refresh their system prompts
merely to reflect membership changes. Deferred intents retain their original
scope of authority rather than gaining broader rights as relationships change.

Cake domains choose a semantic capability profile:

```text
ProjectSession
CakeChatSession
DiscussionSession
SubagentSession
```

The Pi adapter translates that profile into tools, extension policy,
permissions, and supported extension UI. Callers do not manually assemble Pi
internals.

Pi Extension execution is session-bound and belongs to `CakeSessionRuntimes`. There is
no separate public `PiExtensions` service.

Feature agent operations live beside their Cake domain workflows. The shared backend
injects constructors from `layers/CakeOperations.ts` into the Pi Services. That composition consumes feature controls and supplies each engine runtime
with an already-configured `operations(bridge)` factory; engine options contain only
Pi configuration and callbacks used directly by the adapter, not the feature-control
bundle. Neither engine adapter imports feature implementations. `contracts/agent/`
owns operation definitions, execution context, results, runtime APIs, and the
product-facing callback/options contract.
Domain operations depend on those contracts rather than Pi runtime implementation files.
`cake-operation-registry` implements the tool protocol: envelope validation, progressive
help, result/image limit enforcement, and dispatch. The engine adapter supplies live
callback capabilities and projects SDK tool callers to Cake-owned scalar context before
invoking domain operations. Staged artifact text editing remains a Pi Service because it uses Pi's authoritative edit tool.
The boundary lint forbids domain imports from `services/pi/runtime`; domain-used Pi
capabilities live at the Service's top level. Composition and engine adapters may still
connect runtime implementations directly.

### `PiModels`

`PiModels` owns the complete Pi model capability:

- separate chat and typed image/classifier catalogs and authentication projection;
- model availability and supported thinking levels;
- reference resolution;
- bounded, non-session completion through Pi's model runtime.

It accepts concrete Model Selections and knows nothing about Cake Model Preset
names. Conversational execution always goes through `CakeSessionRuntimes`. Image generation
and classification stay in Pi's native codemode API. Cake's backend ApplicationState
stores advisory non-chat references, and eligible Project Session operations resolve
them against the session's native catalog without a second executor or credential cache.

### `PiAgentResources`

`PiAgentResources` loads and reloads context-dependent non-model resources:

- skills;
- prompt templates;
- configured Pi Extension sources;
- discovery and load diagnostics.

Runtime commands and executable contributions are authoritative only after a
Pi Session Runtime loads them, so they are exposed through the session handle.

### Pi projection boundary

Raw Pi objects and events stop inside `services/pi`. Pure translation modules map its
supported history, events, resources, errors, and queue/inbox state to Cake-owned
conversation values. Ordinary Pi forks preserve reconstructed
compacted work logs through a schema-validated hidden Pi custom provenance
entry that only the display projection consumes; it does not enter Pi's model
context. Pi Service contracts never depend on a Project-Session projection or
RPC payload type. No other Cake module imports Pi packages directly.

## Session observation and Streams

Pi remains the durable transcript authority. A regular-Pi session observation
conceptually combines:

```text
Pi session history reconstructed through Pi from JSONL
+ live events from the active Pi Session Runtime
```

A permanent chat pages through the sessions it ran on, newest first. If a session is gone,
its dialogue comes from [chat memory](./cake-storage.md#permanent-chat-memory). Cake never tails or writes Pi JSONL directly.

A live Conversation observation begins with one coherent snapshot and continues with
ordered typed events without a subscription gap. Cold Project Session observations
first emit a `Preview` of Pi-persisted history so messages can display before runtime
initialization. Preview does not establish execution readiness; commands wait for
the live snapshot. Already-acquired runtimes skip the disk preview. Resolved sessions
emit history-only previews without initializing execution. Preview-to-live updates
retain the same Conversation and message identities; observation Scope still owns
the runtime lease. Cancelled observations release it after any uninterruptible
resource acquisition finishes.

```ts
type ConversationUpdate =
  | {
      readonly _tag: "Preview";
      readonly revision: number;
      readonly snapshot: ConversationSnapshot;
    }
  | {
      readonly _tag: "Snapshot";
      readonly revision: number;
      readonly snapshot: ConversationSnapshot;
    }
  | {
      readonly _tag: "Event";
      readonly revision: number;
      readonly event: ConversationEvent;
    };
```

A Project Session's known target is sufficient to start the independent
`conversations.observe` subscription for its primary Conversation. Side Chat,
subagent, scheduled-message, artifact, review, lifecycle, Project, and Session
Family authorities are read or observed only by the focused surfaces that need
them. Conversation and focused-authority updates never rebuild a Project
Session-shaped payload or replace Conversation Model identity.

Conversation Events cover messages and the broader runtime lifecycle: turn
state, message parts, tool execution, model selection, usage, compaction,
commands, extension UI, and failures.

A Stream is not automatically a durable log. If a renderer reconnects or a
live transport cannot continue coherently, main asks Pi for a new authoritative
snapshot and resumes observation. Cake does not invent history to fill the gap.

The Pi adapter has one underlying runtime listener per acquired runtime and
multicasts updates to its scoped consumers. Domain functions project Pi updates
into Cake Session updates before RPC. The renderer Model observer maps the
RPC Stream into Model snapshots and applies them.

```text
Known Project Session target → conversations.observe
Pi → CakeSessionRuntime → Conversation snapshot/event projection
  → Model observer → renderer Conversation Model → Stores/React

Focused review / subagent / artifact / family / schedule authorities
  → their own Models and Stores (never through Conversation)
```

Terminal output, filesystem observation, and other live sources follow the same Scope and Stream principles but define their own event
vocabularies.

## Resource lifetimes and concurrency

Effect Scope mirrors real ownership:

```text
Main process Scope
├── renderer connection Scopes
├── Project resource Scopes
│   ├── filesystem observation
│   ├── Git-related refresh work
│   └── VS Code Server
├── active Cake Session resource Scopes
│   ├── Pi Session Runtime and listener
│   └── session-bound extensions and Cake tools
├── renderer-window Terminal resources
│   └── handles grouped by canonical Working Directory
└── operation Scopes
```

Keyed scoped caches deduplicate concurrent acquisition of Project resources,
Pi Session Runtimes, VS Code Server instances, and other keyed resources. Scope
answers lifetime; it does not answer repeated-call behavior.

Every asynchronous intent separately declares a concurrency policy:

- serialize per key;
- share one in-flight operation;
- interrupt previous;
- latest result wins;
- reject while active;
- queue;
- bounded parallelism;
- independent execution.

Examples include serializing Pi turns per session, bounding Subagent Sessions,
serializing durable scheduled-message mutations, rejecting concurrent landing
commands for the same Managed Worktree, and queueing distinct Managed Worktree
landings in FIFO order per Repository while their source preparation runs independently.
A loading flag is presentation state, not a concurrency policy.

### Keeping the Mac awake

`keepAwake.run` (`src/domain/desktop/keepAwake.ts`) runs in the desktop host for as long as the
backend does. It holds one `SleepBlocker`, which is Electron's
`powerSaveBlocker.start("prevent-app-suspension")`. `pmset -g assertions` shows it as
`NoIdleSleepAssertion`. The display can still turn off.

`runningWork` in `src/domain/projects/projectActivity.ts` decides what work is. It also drives the
projects' working dots, so a new kind of session counts without being named here. Two things differ
for sleep:

- **A command left in the background counts**, although it gives a project no working dot. An
  integration reports it as `backgroundCommand`. Cake cannot see a process that a shell command
  detached by itself.
- **An hour without any event ends it.** `LiveSession.lastEventAt` is the time of a session's latest
  event. The latest one among the sessions with work must be less than an hour old. That covers a
  stuck turn, a session that waits for one, and a development server, which looks the same as a test
  run. A command reports nothing while it runs, so it counts for an hour after its session's last
  event.

A session that waits for the user is not running work, and neither are queued or paused messages.
After the last work ends, the hold stays for 30 seconds: reports, merges and queued messages often
start the next work, and an idle Mac can sleep within seconds of being allowed to. Turning the
setting off or quitting lets go at once.

The setting is `keepAwakeWhileAgentsWork` in the application state, on by default. Battery power
changes nothing: work that stalls when the Mac is unplugged is the problem this solves, and macOS
still sleeps when the battery is nearly empty. No such assertion stops a MacBook from sleeping when
its lid closes; Apple's `IOPMLib.h` says so for `kIOPMAssertPreventUserIdleSystemSleep`. With power
and an external display, macOS itself stays awake with the lid closed.

A standalone server and a desktop connected to a remote backend never hold anything.

`tests/electron/keep-awake.smoke.spec.ts` checks all of this against `pmset`.

### Transcript image caches

- **Vault-backed transcript images:** one cache per renderer window, up to **8 MiB
  of encoded data URLs** (including prefixes) and **128 ready URLs** across chats
  and worker transcripts. Pressure evicts the oldest unpinned URLs whole; opening
  an evicted image rereads its original through the authorized vault. Mounted,
  expanded transcript rows (including virtualizer overscan) pin their URLs and can
  exceed either limit; releasing the pins reapplies the budget immediately. A
  hidden or unloaded projection can retain only budgeted, unpinned URLs; disposing
  the owning Store removes its entries. Saved image rows use the authorized read
  even on first reconciliation: a filename, byte length, or message position does
  not identify the vault original. Renderer reads support admitted image originals
  up to **8 MiB**; agent inspection retains its **8,000,000-byte** limit. Drafts,
  optimistic images, inline transcript data, and vaulted originals are outside
  this cache and are not evicted by it.

These are cache accounting limits, not process-memory limits: they do not include
in-flight capture or reads, returned payloads, JavaScript overhead, or decoded pixels.

## Filesystem, Git, worktrees, VS Code, and terminals

Effect Platform's `FileSystem` owns filesystem operations and observation.
`Git` owns Git commands and Git facts. Cake domain operations decide how
filesystem events trigger debounced Git refreshes.

Managed Worktree records are main-owned persisted authority. Their record and
Project Session context schemas live in `contracts/worktrees/managed-worktree-data.ts`;
storage, Services, Project Session projections, and RPC compose those owned
values rather than defining or importing an RPC-owned record. `ManagedWorktrees`
exposes one Schema-validated current-first Stream: a coherent record Snapshot followed
without a subscription gap by ordered lifecycle upserts. Each renderer's Model observer
reduces that Stream into its window-lifetime `WorktreeCatalog`; `SessionSummary` stores no
mutable lifecycle copy and joins by Working Directory. A pending creation fact exists only
until the authoritative entity arrives.

Creation naming, base/parent selection, and the Project's lifecycle commands live in
`worktreeCreation` and `worktreeLifecycle` free domain operations. Each Project
configures how a checkout is created (and restored), set up and removed, a per-command
timeout, and whether it lands through Cake merges or pull requests; blank commands
select the built-in `git worktree add`/`remove`. `ManagedWorktrees.createCheckout`
invokes the planner under the repository lock and reserves the planned `agent/<name>`
branch there, then runs the create command outside the lock. Git, not the command,
reports where the branch was checked out; the Working Directory (`worktreePath`) is
that checkout plus the registered Project's path inside the repository, and the
record's `checkoutPath` keeps the checkout root when they differ. The engine renders
the commands with those facts and owns record persistence, failure rollback (through
the configured remove command) and process-scoped background setup. It does not read
Project settings or select Cake names/bases.

`WorktreeCommands` runs each configured command with `/bin/sh -c` in Cake's own
environment, stdin closed, output appended to one log per worktree, a checked exit
status and the optional timeout, which stops the script's process group. A failure
names the log and its last output. Slow commands never hold a repository lock;
removal and restoration of one checkout serialize with its landing and rebase
through a per-worktree lock instead. Configured removal must leave `checkoutPath`
absent, because external tools can report success without removing anything.

`worktreeLanding` is project-level direct-merge permission, independent of checkout
location, managed ownership and each project's user-owned Auto-merge opt-in. `"merge"`
(Merge with Cake, also the missing-setting default) permits manual merging even with
Auto-merge off. `"pull-request"` (Merge outside Cake) hides Cake merge/Auto-merge
controls and rejects manual, tool and automatic landing/readiness. `worktreeLifecycle`
checks current settings at admission and through the engine’s execution authorization
hook, so queued/replayed requests cannot bypass a live policy change. Mixed projects
retain their independent opt-ins; selecting an outside-Cake project never disables them. Both settings
use the same [cleanup of resolved sessions](#cleanup-of-resolved-sessions).

The Auto-merge toggle persists as `ProjectRecord.autoMergeEnabled` through the existing
ApplicationState transaction and ApplicationStorage document. Missing values default off.
Backend initialization restores preferences only after ApplicationState hydration and before
workers or endpoints start. The shared landing coordinator broadcasts changes to all windows;
save failures leave its toggle unchanged. Run IDs and authorization epochs remain transient,
so restart never authorizes prior-run readiness or replays an uncertain landing.
`ProjectSettings.mergeQueueEnabled` and `mergeBatchStart` are independent of it. A missing
`mergeQueueEnabled` means on, which has an effect only with a check command. For projects with one,
ApplicationStorage takes a missing batch start once from the saved Auto-merge value, which used to
decide that too.

[`landsByProjectSettings`](../../src/contracts/worktrees/auto-merge-delegation.ts) is the one rule
for whose readiness lands by itself: a delegated session that names its delegator and is no
family child. Readiness is bound to the run of Cake that recorded it, so work declared before an
update that widens this rule needs fresh readiness.
[`mergeQueueEntry`](../../src/domain/worktrees/mergeQueueEntry.ts) is the user's own way in. Its
request has `addedByUser`, which takes the place of that rule and sends every failure to the user
instead of an agent. For a User Session the merge records `staysOpen`, so no resolution follows.

A landed record's `landedSourceCommit` is the acknowledged source-history boundary,
not its original `baseCommit` or the target's current tip. Status and landing exclude
both that boundary and current target history when counting later source commits.
Cake replays only the later range onto the target and advances the boundary to the
new replay base; a conflicted replay retains a pending base until Git ancestry proves
completion (an abort retains the old boundary). Successful landing checkpoints the
source tip for both preserve and squash strategies. Pre-checkpoint preserve records
can recover their boundary from source ancestry in the target reflog, including
conflict-resolved target rebases. Missing historical evidence or old squash records
remain conservative rather than guessing a source tip and hiding later work.

Landing, cleanup, and resolution policy are backend-owned. The process-scoped
landing coordinator retains accepted operations independently of renderer lifetime;
renderer Stores start, retry, dismiss, and present that work. Repository queueing,
persisted pauses and merge-and-resolve intent, automation prompts, and partial
cleanup results belong to the [worktree domain](../../src/domain/worktrees/).
Queue progress is process-local. `prepareLanding` reserves FIFO order without waiting:
owner commit/conflict turns, source replay and squash proposals can prepare independently
behind a blocked head. Preparatory source mutations use the per-worktree lock, not the
repository lock. Only ready entries publish `queued` and wait for promotion, without holding a
worktree lock. At the front, landing re-reads the persisted checkpoint, validates source
and target, and replays against the latest target again. Target mutation holds both
checkout locks and the repository lock; preserve landing retains its fast-forward-only
retry if the target advances. When the engine returns a repair or proposal outcome, it releases
FIFO admission; manual retries reserve again. Automatic landing also invalidates the old
commit-bound readiness before its agent repair turn. A clean rebase keeps readiness and lands at once
when the branch and the newly merged target work changed none of the same files (a rename counts under
both paths). The engine authorizes again after that rebase, and the merge outcome says that checks were
not repeated. If files are shared or cannot be determined, the rebased HEAD returns for validation.
The owner repairs, validates the final committed changes and declares new readiness; only
successful turn settlement plus current project authorization permits the scheduler to retry.
A follow-up declaration remains tied to its predecessor's stable `autoMergeRequestId`
(not its retry attempt ID), so cancellation cannot resurrect it through an off/on cycle.
Automatic repair stops when the same source-tree, target-commit and conflict fingerprint recurs
without progress; failed or aborted repairs remain unresolved. Persisted automatic pauses are inspection-only after
restart, never adopted as manual authority or replayed without fresh readiness.
Renderer status refreshes coalesce without dropping an update received in flight. Persisted pauses can be
adopted after restart, including squash-message requests; explicit dismissal clears
the durable landing pause, while terminal-operation acknowledgement cannot discard
durable resolve intent. Recovery must not resolve an older landed record while a
later operation is active or while the checkout has work to land.

Landing and rebase require the source checkout to remain on its recorded branch.
Dirty-target approval applies only to preserve landings: squash commits require a
clean target index and checkout.

The Cake/Project Chat command `worktrees.merge-and-resolve {sessionId}` uses this same backend completion helper as UI Merge & resolve; `worktrees.merge` remains merge-only. Its structured receipt distinguishes Git landing from resolution, including partial resolution failure. Duplicate admission and resolve-intent upgrades serialize with terminal publication through the coordinator's existing state lock. Restart adoption carries the durable resolve intent, and unchanged landed work can complete resolution without another Git landing.

A merge-and-resolve operation remains `landed` when Git landing and session
resolution commit but checkout cleanup fails. Its optional `cleanupFailures`
projection carries warnings, and the completed resolve intent is cleared as on
ordinary success. Do not retry successful Git landing to repair checkout cleanup;
see [resolution outcomes](./s1-session-contract.md#resolution-outcomes).

`WorktreeStorage` is separate from `Git`:

```text
Git
  owns Git Worktree existence and repository state

WorktreeStorage
  owns Cake Managed Worktree metadata

managedWorktrees domain module
  combines Git, WorktreeStorage, and utility model policy
```

`VsCodeServer` is a concrete Cake Service. It owns binary discovery or
installation, per-working-directory process lifecycle, ports, health, VS Code
URLs, Source Control commands, source navigation, and Cake review annotations.
Cake does not hide it behind a generic editor abstraction.

An editor server gives file access and a terminal, so listening on `127.0.0.1` is not
enough: other local users can connect, and a website can reach the port through DNS
rebinding, where its Host and Origin match. `VsCodeServer` generates a secret for each
server and passes it in an owner-only temporary file, removed when the server stops, never
in arguments or the environment. code-server runs with `--auth password` and takes the
secret as its password hash, which is also the value of its session cookie; it reads this
file instead of the user's `config.yaml`. openvscode-server takes it as its connection
token. Cake attaches the cookie itself: the editor proxy to requests with a live lease, and
`VsCodeViews` to requests for exactly that server from the editor's own in-memory session.
The lease carries the secret between Services but it never crosses RPC. Only
openvscode-server's own page gets it, as its `vscode-tkn` cookie, because that page needs
it to connect. `tests/integration/editor-server-secret.test.ts` checks an installed server;
set `CAKE_TEST_OPENVSCODE_SERVER` to a launcher to include openvscode-server.

`Terminal` owns PTY resources; `workingDirectoryTerminals` associates their handles
with canonical Working Directories in renderer-connection Scopes. Shared-directory
tabs, disconnect cleanup, retirement checks, and late-open handling belong to that
domain workflow. Retirement inspects and closes terminals across all connected
windows before removing the checkout; canonical identities survive checkout removal
and late opens cannot revive retired resources. Visibility is renderer state,
not PTY lifetime.

`Electron` owns concrete native capabilities such as windows, dialogs, external
URLs, filesystem reveal, and application lifecycle. A renderer Store may call
a semantic `Client` Electron operation for a simple native action. It
uses a domain operation exposed through RPC when Cake business policy or
multiple Services must be coordinated.

### Cleanup of resolved sessions

When no open session uses a managed worktree any more, Cake deletes its checkout. Merged or not
decides only whether the branch goes too. `WorktreeRetirement` proves a merge from the local target
branch: it contains the source commit, or it still contains the recorded landing commit and the
source has nothing beyond the landing checkpoint. If that fails for any reason, such as a rebase
that dropped the recorded commit or a deleted parent worktree, the branch stays and the record
keeps its commit in `keptSourceCommit`.

These keep the checkout:

- a session of it that is open or still working, a running terminal program, or a child worktree
- a landing that is queued, paused, waiting for an agent or being published by a merge batch
- a Git operation in progress, a detached HEAD or another branch
- uncommitted or untracked files
- an ignored file that is not known to be generated

Known generated folders, defined in `WorktreeRetirement`:

- at the root: `.visual-captures/`, `.performance-captures/`, `.vitest-cache/`, `.pytest_cache/`,
  `test-results/` and `native/dictation/.build/`
- anywhere: `node_modules` and `__pycache__`
- `dist/` and `out/` at the root or beside a `package.json`. Wholly ignored build output can be built
  again from the branch.
- the r-state-tree inspector records at the root (`.r-state-tree-inspector.json`,
  `.r-state-tree-browser-inspector.json` and the plugin's `<record>.<uuid>.tmp`)

Git must ignore the folder as a whole, or a symlink in its place, which Git removes without following
it. If Git tracks files in the folder, its ignored files count as unknown. An unknown file, such as
`.env`, exists nowhere else, so it keeps the checkout and the message names it.

Cake checks all of this, saves linked images, closes the terminals and checks again directly before
`git worktree remove`, which it never forces (`{removeReason}` is `resolve` for configured commands).
Children go before their parents. Removal releases the checkout's landing reservations.

`managedWorktrees.retryResolved` tries again what was kept, once, 30 seconds after the backend has
started. Delete Resolved Worktrees in the project menu does the same at once. Its confirmation lists
what would be deleted, and what is kept and why.

A checkout can also disappear without Cake. When the records load, an open one whose folder is gone
while its project folder exists becomes `missing`. Restoring a session recreates the folder of a
`resolved` or `missing` record from its branch before the session can run. If a branch that was kept
no longer exists, restoring fails and names the branch and, if known, its last commit.

Just before removal, `domain/worktrees/linkedImages.ts` copies the images in the checkout that
messages link to into [`SavedImages`](cake-storage.md#images-from-deleted-checkouts). If that fails,
the checkout stays. Explicit Discard does not save them.

### Merge queue

With a check command, `autoMerge.runPass` stamps a landable declaration with `queuedAt` instead of
starting a landing. From then on [`mergeQueue`](../../src/domain/worktrees/mergeQueue.ts) owns it.
The declaration is the only record of who waits, so every existing invalidation also takes a session
out of the queue. Membership, unlike an ordinary landing, does not depend on the app run or the
authorization epoch; the current Auto-merge setting, delegation, policy, idleness and check command
are read again at every step. A declaration without
`validationPassed` carries `needsQueueCheck`, which keeps it from landing without the queue unless
the session is on the fast track.

`fastTrack` of the launch in `SessionFamilyStorage` is that choice, and nothing else stores it.
[`fastTrack.ts`](../../src/domain/worktrees/fastTrack.ts) changes it for the user and for Project Chat,
under the lock of the Auto-merge switch, and publishes it to the windows.
`takesFastTrack` is the one rule for whether it applies now: no landing hold, no hold in the queue, and
no `fastTrackProblem` of the project, which covers a merge manager, manual batches and merging
outside Cake. `autoMerge.runPass` asks it before it queues or lands a declaration, and again when the
landing asks for authorization right before Git. For queued work `standingOf` answers `fast-track`, so no batch takes or keeps it. The
queue's pass then removes `queuedAt` under the lock of the Auto-merge switch and gives the declaration
the current app run and epoch, because it may have waited since an earlier run. It stays while a batch
publication names it, until that is settled. From there it is an ordinary landing. A running batch sees
the moved target like after any other merge.

`mergeQueue.runPass` counts live working sessions that could still join each automatic queue,
excluding user-input waits, holds, the fast track and existing readiness. It uses the session's own
activity, not research or side chats on its behalf. [`mergeQueueWorker`](../../src/domain/worktrees/mergeQueueWorker.ts)
runs a pass every second, and at once after somebody starts, adds to or stops a batch or a batch goes a
step further, so a start does not wait for the next second. The one-second pass sees the last worker stop
even with no new declaration. [`nextBatchStart`](../../src/domain/worktrees/mergeBatchTiming.ts)
starts ready work immediately then, or at the first applicable trigger or deadline while workers
remain. The deadline runs from the oldest eligible non-stopped declaration's `queuedAt`, so it
survives restarts and does not move forward with new arrivals. Neither threshold caps batch size.
The same pass reassesses work waiting behind an active batch when its worker exits.

`mergeQueue.runPass` starts at most one worker per repository identity in the landing coordinator's
fibers. A worker does one thing: it clears what an earlier app run left, goes on with its batch, or
runs a new one. Merged sessions close in a fiber of their own (`settleAll`), so that no batch waits
while worktrees are deleted. What has merged is only in the landing receipts, which `publishBatch`
saves for the whole batch at once. `standingOf` answers `merged` for such work, so no batch takes it
again. `tellMerged` records it in the history and announces it, once: the batch does that right after
the merge, and every pass before it closes a session, also the first one after a restart. A batch
recomputes its line of branches in every round from what is still eligible and
where the target is. A running check ends only when a session that it includes leaves, or when the
agent of the batch ends. Replays are remembered within a batch, and so is each step that passed, for
the exact commit it ran on. [`mergeBatchChecks`](../../src/domain/worktrees/mergeBatchChecks.ts) owns
those results: it runs a failed step once more for only the tests that the command named, and then
only what is still missing for that commit.

[`mergeBatchAgent`](../../src/domain/worktrees/mergeBatchAgent.ts) starts a session for a batch
whose check failed, except in a merge manager's batch, and a new one for each new failure
(`isSameFailure`). It only decides, through
`mergeQueueDecisions`; the batch keeps combining, checking and publishing. A decision is data in the
coordinator state: which sessions go on, a repair commit, and for each step what runs or which earlier
result counts. It is bound to the combined commit and target that the agent was told of. `decided`
marks a step that counts only by such a decision, so no later decision can build on it. Once a turn of
the agent fails or is stopped, `problem` stays set and `publishBatch` is refused, also after a check
that passed. The batch waits for the end of the turn that decided. `mergeQueueDecisions.rejectWork`
ends a declaration, so nothing but new readiness brings the work back. `replace` takes the batch from
its session under the lock that decisions about work take, so an earlier session changes nothing after
it. The repairs of earlier sessions are `earlierRepairs` in `mergeQueue`: each round puts them on the
combined commit again before the repair of the current one. The history record names every
agent, which is how `mergeManager.deciderOf` and `sessionCompaction` know its session, and why its
worktree cannot merge in another way. `closeEndedAgents` runs in every pass and resolves the agent of
each batch that has `endedAt` in the history, and those in `earlierAgents` also while the batch runs,
then marks them `closed`. So a batch that a restart cut off
needs no case of its own, and a session that the user reopens stays open.

A failure or
conflict only counts if the target has not moved since the round started and every session, its
source worktree and its command are still the ones that were checked. Otherwise the round starts
over. The same is asked right before the target moves, because a commit or edit made by hand in a
source worktree announces itself nowhere.

Both decisions hold the lock of the Auto-merge switch, from that last look until the receipts are
saved or the session is told. So once the switch says off, no merge starts and none is half-done.
Combining and checking never hold it.

[`sessionLandings`](../../src/domain/worktrees/sessionLandings.ts) has the one rule for what Cake
still lands by itself. `delegatedStalls` asks it for a next step. The suggested to-do asks it, for the
sessions that open to-dos link, whether the user has anything to do; windows get that as
`LandingsChanged` of the project catalog. `waitsForUser` in the coordinator state has the queued work
that waits until somebody starts it, which is a next step for the first and the user's turn for the second.

Every pass derives which queued work nothing will merge until somebody acts. `stoppedWork` in the
coordinator state holds those sessions. `delegatedStalls` does not count them as landing. It takes
the queue's notice for their wake, so its next step is Needs attention, unless a session named with
`worktrees.assignQueueRepair` still works on the cause (`mergeQueueWork`). `reportStops` adds one digest
item per project and stop, which the ordinary update batch delivers. Its ID comes from the project,
the problem and the target commit, and the declarations keep it as `stopNoticeId`, so the same stop
wakes nobody twice, also after a restart. A pass takes back a notice whose stop ended before delivery.

A batch whose failure the target has by itself is paused instead. Its agent names a run on the target
alone, and [`mergeQueuePause`](../../src/domain/worktrees/mergeQueuePause.ts) has the one rule for
whether that is the same failure (`compareWithTarget`). The pause is in `merge-queue.json`, one for a
repository and branch, and not in the coordinator state, so it survives a restart. Every pass asks
`reviewPauses` before it looks for work to start: it ends the pause and marks the work as `restarted`
once the target has another commit, or takes a named session off that ended without a repair. That
changes the ID of the notice, so Project Chat is told again. While a session is at it, the work is not
in `stoppedWork`. [`mergesOutsideQueue`](../../src/domain/worktrees/mergesOutsideQueue.ts) records what
reached a target branch without a full check, for the history, the agent and that notice.

`mergeQueue.restart` forgets the stopped batch and its notice, and marks its work as `restarted`, so
that the next pass starts it without waiting for workers or the deadline. It still starts as a timer's batch, so
a merge manager and every check still apply. While batches start manually, no timer runs, so it puts the
stopped work into `selected` as Project Chat's choice instead.

A landing hold is `landingHold` of the launch in `SessionFamilyStorage`, and nothing else stores it.
`autoMerge.runPass` leaves a held declaration `ready`, or lets it join the merge queue, where
`standingOf` reports it as held. The same store refuses a hold on a landing that started and the start
of a landing that is held, so neither can overtake the other. `mergeQueueDecisions.holdWork` also releases it, only for the user, and
leaves its Project Chat a passive notice. `delegatedCompletionReviews` plans no
review for held work. `delegatedStalls` counts the hold as a next step only while something will bring
Project Chat back.

[`MergeBatches`](../../src/services/worktrees/MergeBatches.ts) does the Git work. It resets, cleans
and rebases only in checkouts that it made itself, whose worktree records carry `mergeBatch` and stay
out of the renderer catalog. In the target checkout it only runs `git merge --ff-only`, under the same
admission and locks as every landing, after comparing the changed files of both sides. All receipts
and the end of the publication are one catalog write, made only when the target branch itself is at
the checked commit. If more was committed on top at that moment or after a crash, recovery settles the
merge, for which the branch only has to contain that commit. If Git cannot tell, nothing is undone. Replays keep commits that the target already had and took back. If the branch has
merge commits, or the replay added nothing, its tree must equal that of a merge, or the branch goes
back to its session.

Git writes files, then the index, then the branch. The publication is saved before that, so after a
crash Cake can tell Git's files from the user's: only a file with exactly the content of the checked
commit counts as Git's, because publication started without local changes in any of the batch's files.
Cake then either completes the fast-forward or takes those files back with a two-tree `read-tree`,
which refuses to touch a modified file. Its first tree is the current commit with only those files
added, so it cannot reach anything else that the user committed, staged or edited since. A file that differs from the checked commit stays, and only
its index entry goes back. If the index has something else than the old or the checked content, the
user staged it, and Cake undoes nothing until that is committed or unstaged. The same holds while the
checkout is on another branch. The publication then stays, the queue shows why, and every pass tries
again before anything else merges.

#### The command after merging

Every way to merge calls `afterMerge.note` once Git has moved the target. It saves the latest merge of
the project in `merge-queue.json` and never fails the merge. `afterMerge.runWorker` runs the project's
command for it, one at a time per project, and removes the entry afterwards if no newer merge has
replaced it. So several merges share a run, and a restart runs what it interrupted. A failure goes to
Project Chat as a saved notice (`SessionFamilyStorage.recordNotice`) before the entry goes. See
[what it is for](../agent/auto-merge.md#command-after-merging).

#### Checks that outlive Cake

[`MergeCheckProcesses`](../../src/services/worktrees/MergeCheckProcesses.ts) runs only the checks of
batches. Setup commands, the commands that a merge manager or a batch's agent runs to look into a
failure, and everything in sessions still end with Cake.
It starts [a small shell script](../../src/services/worktrees/merge-check-supervisor.ts) as the leader
of a process group, which runs the check, enforces the time limit, notices sleep and writes the exit
code to `end` in one step. The script waits until Cake has saved its process ID and start time in
`merge-queue.json`, and starts nothing if Cake ends before that. So a check that runs is always saved.

After a restart, `runPass` keeps the checkouts of a batch with saved checks, and `resumeBatch` settles
each of them in `mergeBatchChecks` before anything else:

- The same process ID with the same start time still runs: it waits, and can stop the group.
- It is gone and `end` exists: that is the result, for the saved commit and command only. If the
  computer started after that time, the result does not count, because a shutdown ends the programs
  of a check one by one.
- It is gone without `end`, or the process ID belongs to another process: the check runs again.
- Only the group still exists: the time limit of the script ends it if it is alive. Otherwise nothing
  proves whose group it is. Cake then signals nobody, starts no second check and shows a problem until
  the group is gone.

Before every run, `mergeBatchChecks` asks `isComputerAwake` and waits until it is true. So a run that a
sleep spoiled repeats only after a real wake, and a Cake that starts meanwhile waits too, without any
saved state. [`computer-awake`](../../src/services/worktrees/computer-awake.ts) reads
`pmset -g systemstate`: in the dark wakes of a sleeping Mac, macOS leaves out `Graphics` there. Other
systems always count as awake.

The folder of a check also has one `report-<position>` file for each step, in which the command tells
its status and a link. `resumeCheck` and `checkBatch` read them once a second and once more at the
end. [`check-report`](../../src/services/worktrees/check-report.ts) is the only place that decides
what of that text is safe to keep and show.

A step that runs beside others is a run of its own: `mergeBatchChecks` starts one process for each,
with its own folder, log and time limit, and saves all of them in `checks`. The runs of one check
share a `round` in the history, by which the view puts them together. Only the project says which
steps can run beside each other (`together` in
[`checkStepsOf`](../../src/services/worktrees/check-steps.ts)).

A failed run that nothing has followed from yet is saved as `open`. So the second run of only the
failed tests also goes on, or starts if Cake closed before it. A batch without a saved check gets new
checkouts, because Git may have been interrupted in the old ones. What its checks showed still counts.

A batch whose history record names an agent, also an earlier one, does not go on. The agent's decision
and the repairs under it are not saved, and a decision only holds while Cake can tell that the agent and
the turn that decided are in order. `resumeBatch`
stops its check, marks the batch as interrupted and leaves the work to the next batch.

A batch that goes on looks at its sessions, command, target and permission as it does without a
restart.

Each step writes to a log of its own, `logs/worktrees/merge-batches/<batch>/<run>-<step>.log`. For
steps in order, `marked` in [`checkStepsOf`](../../src/services/worktrees/check-steps.ts) lets the
shell change its output to the next file when a step starts, so no output has to be taken apart later.
The history has the paths. The view gets the end of a log and then only what is new
(`observeMergeCheckOutput`), and asks for earlier parts as the user scrolls up
(`readMergeCheckOutput`). When a batch starts or ends, `keepLogs` deletes the folder of every batch
that the history does not have, and the oldest ones above 1 GB in all.

#### Merge manager

`ProjectRecord.mergeManagerSessionId` names the session that decides for a project. Only the renderer
RPC `managedWorktrees.setMergeManager` writes it.
[`mergeManager`](../../src/domain/worktrees/mergeManager.ts) binds the three operations to the session
of the runtime that calls them and compares it with the project record on every call. It never runs
Git. It puts a `selected` set of declarations into the repository's `MergeBatchState`, in one update
that fails if another batch is about to start, and `mergeQueue.runPass`, the only starter of
workers, picks it up once no batch runs. The user can replace a choice that waits behind a running
batch, and an agent only its own.

Every batch carries its `BatchStarter`. `mayStartWith` compares that with the project's current merge
manager wherever eligibility is read: when a batch begins, every second during a check, and right
before the target moves. A timer batch therefore loses a project's work once it has a manager, and a
manager's batch once the user takes the role away. The role changes under the lock of the Auto-merge
switch, and so do the project settings, so a publication sees either the old or the new ones.

`MergePublication.startedBy` saves the starter with an interrupted publication. Recovery passes it
through the same check before it moves the target. If the role changed meanwhile, or an older version
saved no starter, it takes the merge back. Work that already reached the target gets its receipts
without that question.

[`managerProblem`](../../src/domain/worktrees/mergeManagerStatus.ts) says why the chosen session cannot
decide any more: resolved, missing, handed off or in another project. Assignment, every manager call
and every eligibility check of a manager's batch ask it, and the queue shows the answer.

A managed project has no way around the queue except the user. `joinsMergeQueue` holds finished work
also without a check command, and settings refuse to clear that command. `managedSettingsProblem` also refuses every change of it that comes from
an agent operation; only the renderer RPC saves one. `requireReviewedMerge`
refuses single landings unless `WorktreeLandingOperation.startedByUser` is set, which only the
renderer RPC does. It runs before Git starts and again under the lock right before the target moves.
A landing that is resumed after a restart does not know who started it, so the user has to press
Merge again.

Removing a project would end the role too. The sidebar and `projects.remove` reach the backend through
one RPC, `workspaces.remove-project`, whose `requestedBy` says which of the two it is. Every agent
route ends in the window's `projects.remove` control, which always sends `agent`.
`managedRemovalProblem` refuses that for a managed project before `projects.remove` deletes sessions,
closes terminals or retires declarations.

Agents may still change `worktreeSetupCommands`. Setup runs in the checkout of the check, so it can
affect the result of a check. That is a trust boundary and not a guard: Cake trusts the project's
agents with setup, and only the check command, the choice of manager and removal are reserved for the
user.

In a manager's batch, blame becomes a finding in memory instead of `giveBack`. `requestCorrection`
calls the same `giveBack`, so its loop guard, wait and failure handling apply.
[`mergeBatchResults`](../../src/domain/worktrees/mergeBatchResults.ts) reads the outcome from stored
declarations and receipts, and prompts the manager once per batch, unless it is resolved.

## Typed storage and snapshots

Cake uses focused storage Services rather than a generic untyped key/value
service:

```text
ApplicationStorage
WindowStateStorage
ScheduledMessageStorage
WorktreeStorage
ReviewStorage
ArtifactStorage
SessionArchiveStorage
```

Each Service owns its document Schema, version envelope, migration sequence,
location, atomic-write behavior, and typed errors. Shared internal file helpers
may implement atomic writes, but domain code uses focused storage Services.
`ArtifactStorage` owns one global lineage catalog and content-addressed blobs.
Its operations expose immutable exact reads, revision publication with a typed
`expectedLatestRevision` conflict, and session/family links that either follow
latest or pin a revision. Each widget's current state is a separate file that the
catalog names, so saving it replaces only that file. A single Service-owned semaphore
serializes these replacements. Request records are not artifact-storage entities.

Cake-owned documents default to versioned files; the envelope, migration order,
and atomic-write contract are defined in [storage ownership](./cake-storage.md#versioning-and-migration).
Pi's JSONL files retain their own format. An atomic document
write is not a transaction spanning Cake metadata, Git, and Pi; see the
[workflow recovery boundaries](./cake-storage.md#workflow-recovery-boundaries).

r-state-tree snapshots are the serialization boundary for renderer-owned state:

```text
startup: versioned file → WindowStateStorage RPC → mount RootStore with snapshot once
runtime: onSnapshot(RootStore) → Client.windowState → versioned file
```

Window snapshot persistence is renderer infrastructure outside the Store tree.
It never applies storage to an already-mounted Store.

Only fields explicitly marked with r-state-tree snapshot metadata persist. Full
Pi transcript projections, live resources, projection subscriptions, pending
operations, and transport state do not. Hydration loads and migrates storage,
validates it, mounts or applies the complete snapshot before Store effects
activate, chooses an explicit fallback on failure, and only then subscribes to
future snapshot changes for debounced writes. Snapshot APIs do not replace
storage policy.

## Renderer Models, Stores, and React

Renderer Models live in `src/renderer/models`. They contain validated reactive
entity state, identity, owned entity children, references, synchronous
invariants, and pure queries. They contain no Services, Streams, Fibers, or
persistence policy.

Renderer Stores live in `src/renderer/stores`. They compose as stateful behavioral
components according to application ownership and lifetime, not as a fixed number
of global containers. Many isolated Stores are appropriate when the application
has many responsibilities. Evaluate encapsulation and cohesion, not Store count
or tree depth; do not consolidate independent owners merely to reduce files.

They own:

- renderer application state and application/UI logic;
- loading, success, and renderer-facing failure state;
- Promise-based intents and repeated-call policy;
- Store-owned workflow resources, timers, and cancellation;
- keyed child Store projections;
- explicit window snapshot fields.

The single Model observer lives in renderer infrastructure. It owns Model
observation demand and each observation's cancellation handle. It delegates RPC
Stream execution and failed-stream retries to the renderer runtime's narrow
observation helper. Each Stream retries independently with an Effect Schedule.
Each source owns its current-first, ordered update
contract; the observer does not implement a second revision protocol.
It applies each validated Snapshot with `applySnapshot` and reduces each
subsequent Event transactionally, using direct reactive batches for incremental
entity changes; it is not a second application state system. Renderer bootstrap
attaches it to the mounted Root Store and RootProjection so it can watch observation
demand and update the corresponding projection children. Shared identities are registered
before session references are hydrated, in the same reactive batch. Pi message/tree IDs,
resource diagnostics, resource usages, model options, and artifacts use unique renderer
IDs containing their owning session (or discussion) and source ID. Model identity is always the unique identifier, never a separate identity key.
Use `id` alone when the Cake and Pi identities are the same. Only split into `id`
and `piId` when Pi's session-local identity differs from Cake's tree-unique identity.
Session tree entries use `sessionId:piId`. Message projections use
`sessionId:partKey`: the existing Cake part key already distinguishes text,
reasoning, attachments, and other parts of a Pi entry. A Message's optional `piId`
is the actual Pi entry ID supplied by the transport, never the generated part key.
Pi entry references are explicitly named `parentPiId` and `firstKeptPiId` inside
Models and mapped to Pi contract field names at the boundary. Cake-generated
resource diagnostics use `diagnosticKey`, not `piId`. Provider model names remain
`modelId`. Do not add redundant `piId` fields to sessions or Cake-owned entities.
Source values remain unchanged at Pi/RPC boundaries. Artifacts have one renderer `id`,
composed from session and artifact identity; their received record remains transport data. Cake-created session, discussion, scheduled-message, and
subagent IDs are already globally unique within their Model class.
Canonical entities remain available for the window lifetime so unloading a session cannot
invalidate another session's references. Projection defects stop the
observation and offer an explicit retry; recoverable stream failures retry automatically.
Feature Stores and Models never access it.

Subagent parent and Sessions catalogs observe ownership and status only. They do
not hydrate worker runtimes or inspect released Pi transcripts. A focused worker
panel, an independently mounted worker reader, or an exact message reveal observes
one public `{ parentSessionId, handleId }` pair. The backend checks ownership before
reading that worker; the renderer drops its parts when the last demand ends. Worker
summaries and keyed composer state do not require retaining those parts.

The normal data and command paths are:

```text
CakeIpcClient Stream → Model observer → hydrate snapshot / reduce event → Store/React
Store intent → Client Promise → CakeIpcClient Effect → RPC
```

r-state-tree Models and Stores use the installed package's actual semantics:

- Models hold validated reactive projection data, identity, children,
  references, and synchronous invariants;
- Stores hold window-local application/UI behavior and explicit async state;
- one logical projection update is committed in one r-state-tree transaction;
- Store `AbortSignal` is passed to cancellable `Client` operations;
- Store disposal prevents late local commits, while the client translates abort
  to Effect/RPC interruption;
- Store effects own workflow-local subscriptions and timers, not authoritative
  entity observation Streams;
- snapshots contain only explicitly selected renderer-owned state.

The Model observer never lets arbitrary Effect Fibers mutate Models. Each
validated Snapshot is applied atomically and each Event is reduced
transactionally; incremental entity changes use direct reactive batches. The
Model observer interrupts replaced observations through their cancellation
handles, and retry starts a new source stream whose first value is an
authoritative Snapshot. The observer owns at most one active observation for
each loaded identity. Models remain passive
reactive data and know nothing about Streams or synchronization.

React mounts the root Store outside render, finds it through r-state-tree's
`StoreProvider`, and observes reactive reads with `observer`. Provider ancestry
is lookup, not Store lifetime. React keeps only DOM-local behavior and isolated
component state.

`RootStore` remains the window composition boundary. Bootstrap attaches focused
observers for event routing; Root does not subscribe to authoritative streams or
own every workflow. `NavigationStore` coordinates
session, pane, history, and surface navigation; a stateless typed command registry
dispatches application hotkeys to focused owners. Named product surfaces
retain focused Stores. Every chat surface uses the authoritative shared `Chat`
component and `ChatStore`.

## Source organization

Cake remains one application package. Process and dependency boundaries do not
require a monorepo split.

```text
src/
├── contracts/                # Feature-named shared schemas, errors, values, and pure codecs
├── services/                 # Outside-world capabilities and Live implementations
│   ├── pi/                   # Regular coding-agent adapter and shared runtime leases
│   ├── git/
│   ├── storage/
│   ├── vscode/
│   ├── terminal/
│   ├── electron/
│   └── widgets/
├── domain/                   # Cake product contexts containing cohesive free Effect modules and owned data
│   ├── application/          # Application mutation, catalog, and embedded-editor policy
│   ├── artifacts/            # Artifact workflows and lifecycle policy
│   ├── cake-chats/           # Cake Chat metadata, locations, runtime, lifecycle, and operations
│   ├── conversations/        # Conversation operations and cross-session delivery policy
│   ├── desktop/              # When agents' work keeps the computer awake
│   ├── discussion-sessions/  # Side Chat operations
│   ├── model-presets/        # Model Preset operations and Cake model-selection policy
│   ├── project-sessions/     # Project Session metadata, locations, runtime, lifecycle, and operations
│   ├── projects/             # Project errors and operations
│   ├── reviews/              # Review policy and operations
│   ├── scheduled-messages/   # Scheduled Message delivery policy and operations
│   ├── session-families/     # Session Family lifecycle and delivery policy
│   ├── subagents/            # Subagent Session controls and operations
│   ├── terminals/            # Working Directory terminal operations
│   ├── triggers/             # What messages and automations wait for: conditions, plans, checks, worker
│   ├── utility-work/         # Bounded utility-model operations and output policy
│   └── worktrees/            # Managed Worktree cleanup, landing policy, and operations
├── layers/                   # Production composition adapters joining domains to callback APIs
├── config/                   # Decoded process configuration values
├── ipc/
│   ├── protocol/             # Effect RPC groups using shared contracts
│   ├── client/               # CakeIpcClient and renderer transport Layer
│   ├── server/               # CakeRpcServer endpoint and shared handlers
│   └── transport/            # Electron RPC protocol adapters
├── backend/                  # Shared backend composition and initialization
├── server/                   # Standalone Node host and network endpoint
├── main/
│   ├── main.ts              # Electron host entry point and process runtime
│   ├── MainLive.ts          # Named production Layer capability/feature composition
│   ├── MainApplication.ts   # Effect-native Electron application program
│   └── BootstrapLive.ts     # Immutable platform bootstrap capabilities
├── preload/
├── renderer/
│   ├── main.ts               # window composition and teardown
│   ├── runtime.ts            # one window-local Effect runtime
│   ├── app-control/          # curated Cake application control bridge
│   ├── bootstrap/            # renderer assembly helpers
│   ├── client/               # permanent Promise Client adapter
│   ├── components/           # React presentation
│   ├── lib/                  # renderer-local pure utilities
│   ├── models/               # r-state-tree projection Models
│   ├── observers/            # Stream execution and focused observers
│   ├── persistence/          # one-way window Store snapshot persistence
│   ├── reducers/             # update-to-Model reducers
│   └── stores/               # r-state-tree application/UI Stores
└── utils/
```

Default to one cohesive file per domain module. Split a module around meaningful
internal concepts only when its implementation demonstrates the need; do not
create one file per operation by convention.

Dependencies flow as follows:

```text
renderer components → renderer Stores and Models
renderer Stores → Client
renderer observers → Runtime and their Model or Store owners
Runtime → CakeIpcClient
Client → CakeIpcClient ↔ shared RPC protocol ↔ CakeRpcServer
CakeRpcServer → domain operations → Services
```

These dependencies remain code-review requirements. The former
`architecture/module-boundaries` ESLint rule was removed rather than retained as
a second linter alongside Oxlint:

| Source                                                    | Allowed application dependencies                                            |
| --------------------------------------------------------- | --------------------------------------------------------------------------- |
| Shared contracts, transport envelopes, and `utils`        | Shared values only                                                          |
| Process config                                            | Config and shared values                                                    |
| Services                                                  | Services, process config, and shared values                                 |
| Domain                                                    | Domain, Services, process config, and shared values                         |
| Composition Layers                                        | Backend wiring, domain, Services, config, and shared protocols/values       |
| Main, backend, server, and RPC handlers/server transports | Backend, composition, domain, Services, config, and shared protocols/values |
| Renderer                                                  | Renderer, RPC client infrastructure, shared protocols/values                |
| RPC clients/client transport                              | Client infrastructure and shared protocols/values                           |
| RPC protocols                                             | Protocols and shared values                                                 |
| Preload                                                   | Shared transport/contracts only                                             |

Services never import Cake domain modules or composition adapters. `src/layers/`
joins capabilities to domain callbacks or backend listener wiring; Services receive
callbacks through their own interfaces. Backend code cannot import renderer/client/preload
implementations, and renderer code cannot import backend/domain/Service/preload
implementations. Shared modules cannot become a transitive route around this boundary.
Node builtins (including bare imports), Electron, and Effect Node platform packages
are forbidden in renderer, client, protocol, and shared modules. Pi packages terminate
beneath `services/pi`.

Review value and type-only imports, re-exports, static dynamic imports,
TypeScript import types/import-equals, and `require` against this matrix, including
relative paths, aliases, directory imports, and Vite query suffixes. Runtime-loaded
extension URLs remain an explicit external-module boundary, not statically
resolvable application imports. Named client/envelope transports are classified
explicitly; new transport implementations default to backend.

RPC payloads never expose raw Pi, Git, Electron, filesystem, Effect runtime, Store,
or Model objects. Extract shared values rather than granting type-only exceptions
or re-exporting backend declarations through a facade.

## Schema ownership

Schemas live beside the authority or boundary they describe. When both processes
or multiple architectural layers need the same value, its definition lives in a
feature-named shared contract rather than an implementation module:

```text
contracts/application/      application documents, configuration defaults, and catalog projections
contracts/conversations/    message envelope/reminder codecs and delivery projection vocabulary
contracts/pi/               Cake-owned Pi model, settings, and availability values
contracts/artifacts/        lineage values, projection metadata, and typed failures
contracts/worktrees/        Managed Worktree records, operation projections, and cleanup results
contracts/*/                other feature inputs, outputs, errors, and pure codecs shared across layers
services/*/                 internal capability values, storage migrations, and implementations
domain/                     internal Cake business values and workflow policies
ipc/                        protocol, client, server, and transport infrastructure only
ipc/protocol/               Effect RPC groups using shared contracts
renderer/models/            reactive projection schemas
```

Cross-process and persistence boundaries use Effect Schema. `contracts` does not
create a second authority: the originating subsystem still owns the facts. It is
not a generic `types` dumping ground or a place for Context Services, resource
ownership, workflow orchestration, or mutable application state. Shared pure
configuration defaults, projection derivations, and envelope codecs may accompany
their values; backend execution remains in domain/Services. Service-local schemas
need not move unless another layer consumes them. Data purity or a `-data.ts`
filename never justifies a reverse dependency into domain.

Shared cross-process inputs, projections, control schemas, and pure serialization
helpers live in feature-named `contracts/` modules. The application event and
request/success schema catalog lives in `contracts/application/cake-rpc-contract.ts`;
it contains shared data definitions, not RPC groups or transport code. `ipc/` has
no root data modules; the boundary lint rejects files outside its four
infrastructure directories and prevents Services/domain from importing protocols.

Pi message envelope codecs and exact presentation/response reminder formats
live in `contracts/conversations/`; coordination delivery workflows remain in
domain. Model selection tool schemas and preset input/projection/error schemas
live in `contracts/model-presets/` and preset
resolution remains domain policy supplied to Pi through a resolver callback.
The callback reads current application configuration at execution time. Artifact and widget workflow callbacks are composed in
`layers/ProjectSessionRuntimeHostLive.ts`; the Pi Service contract does not import
the composition implementation.

Application prompt schemas, current configuration wording, and override
normalization live in `contracts/application/`; non-chat model preference
references live in `contracts/models/`. Prompt rendering and the workflows that
choose when to use prompts remain in `domain/application/cake-prompts.ts` and
other domain modules. Storage migrations recognize a frozen snapshot of
historical wording; they never follow current prompt defaults. Pi consumes
preference references without owning their persistence or application mutation
policy. Filesystem persistence and versioned window migrations remain in storage
Services.

`resolveCakePaths` accepts the already-resolved Pi agent directory. Host composition
calls the Pi adapter, keeping process configuration independent of Service code.
The listener-scoped `EditorBrowserPort` is a VS Code capability, and desktop-sharing
listener assembly lives in `layers/DesktopSharingLive.ts` rather than a Service
that imports backend composition.

## Security and extensibility

The renderer remains sandboxed with no Node globals, raw Electron IPC, raw Pi,
filesystem, or credentials. The backend validates access, paths, and permissions
even when renderer input has already decoded. Model-presented artifacts remain
data and use validated or sandboxed protocols. Desktop sharing at an HTTPS address
always authenticates, with passkeys or Google accounts, before any application HTTP route or WebSocket
upgrade. `RemoteAccess` composes both ways to sign in over one `BrowserSessions`. Passkeys and account
bindings are durable; sessions are listener-owned, ephemeral, and revocable. Adding, renaming and
removing passkeys are desktop-only RPCs. The sign-in history and the
stop for new sign-ins are durable. `SignedInBrowsersAccess` gives network connections that history only
with a sign-in; allowing new sign-ins again is a desktop-only RPC. Approved clients
retain full host authority. Listeners without sign-in refuse requests that may come from the
internet and still require a private boundary; transport validation is not login.
See [remote access security](../development/headless-backend.md#security-and-data-isolation).

## Testing and observability

Domain tests execute real domain Effects with test Service Layers. Service
integration tests exercise real external boundaries where practical. Renderer
workflow tests start at the real feature UI with real Models and Stores and a
controlled Promise `Client`; follow the [renderer testing guide](../development/renderer-store-testing.md)
rather than duplicating those workflows in direct Store suites. Observer tests
use controlled current-first Streams and assert identity, ordering, retry, and
disposal; reducer tests assert focused Model updates and preserved child identity.
Focused Electron tests exercise the complete renderer/preload/RPC/main path.

Domain operations and service calls use named Effects and tracing annotations
such as Project ID, Cake Session kind, Pi Session ID, Managed Worktree ID,
Terminal ID, RPC request ID, and subscription ID. Expected failures remain typed
Effect failures; defects are handled and logged at application boundaries.

Every named Effect is recorded for a few minutes, and saved when it fails
unexpectedly or is unusually slow. See [diagnostics](../development/diagnostics.md)
for what counts as unexpected, which annotations are kept, and how to keep an
operation connected across Promise code.
