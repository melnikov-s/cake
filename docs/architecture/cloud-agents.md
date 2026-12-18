# Session authority and Cloud Agents

## Implementation status

Cake ships Pi-backed conversations. The [Local Pi adapter](../../src/adapters/local-pi/local-pi.ts)
borrows the Project Session's existing Pi 1.10 runtime. Pi owns JSONL history,
branches, execution and the native queue. Cake correlates its recovery intents
with native consumption and settlement. Permanent chats keep their separate
[Pi Durable contract](./cake-storage.md#permanent-cake-chat).

The [runtime types](../../src/contracts/agent-runtime.ts) distinguish two questions:

- **Agent kind** (local, remote Cake, external) describes how Cake integrates
  with the agent. It does not identify a writer, grant access or promise retry safety.
- **Authority** identifies who owns the session, originals, execution queue and
  recovery. Narrow on `authority` before using operations. `LocalPiRuntime` alone
  exposes native observation, consumption receipts, recovery inspection, queue
  insertion and session abort. The runtime union is not a registry of supported
  combinations. A new binding needs explicit backend routing and authorization.

A Cloud Agent is the proposed **External, provider-owned** case. Two people
attaching to the same provider session see authorized views of one conversation,
not independent runs or replicated Pi sessions. Choosing a hosted model for
local Pi does not change its authority. Connecting a desktop to a remote Cake
backend does not transfer the backend's authority to that desktop either.

The [provider port](../../src/contracts/cloud-agent.ts) and a
[pure feed decision function](../../src/control-plane/coordinator/provider-sync.ts)
exist for contract checks. Everything below specifies requirements for a future
adapter. There is **no** provider transport, wire decoder, enrollment UI, storage,
outbox worker, synchronization service or route into the shipping frontend.

## Configuration and binding

The backend registration fixes a stable provider ID, HTTPS endpoint and tenant.
It resolves an opaque `authRef` using user-authorized credential storage; the
reference is not a bearer token. Never put credentials in URLs, renderer state,
logs, checkpoints or prompts. Verify server identity and the expected account.
Changing origin, tenant or account creates a separate binding, not a redirect
of old requests. The project binding maps a Cake project ID to a provider
project ID; it grants neither local checkout access nor Cake tool permissions.

`open` authorizes the project and takes exactly one target:

- `create` uses a durable creation key. Retrying the same request returns the
  same provider session. An unknown outcome must not create a second session.
- `attach` resolves an existing provider session ID within the bound project.
  Missing or unauthorized targets never fall back to creation.

Bind the returned ID to a Cake navigation reference. Different accounts may
have different local references to the same provider session. The provider
owns membership, history, execution and lifetime; observing, closing a tab,
losing a connection or shutting down Cake must not start, cancel or delete a run.
An adapter must validate untrusted wire data and identities before exposing
these typed values. Display strings, author IDs and session references confer
no privileges. Local tools and filesystem access are not implied.

## Reading a shared conversation

1. `snapshot` returns a consistent authorized cut: ordered visible messages,
   turns, ordered queued turn IDs, current permissions and a checkpoint from
   the same revision. Verify it against the requested binding and authenticated
   subject. A checkpoint is scoped to provider registration, account, provider
   project, session and access revision. Never mix projections across scopes.
2. `changes(after)` resumes **exclusively after** that cut or the last committed
   checkpoint. The provider retains changes between snapshot and subscription,
   replays them in order, emits exactly one `caught-up` at a fixed high-water
   mark (also for an empty replay), then continues live without a gap. Only a
   matching committed checkpoint makes that subscription live. Silence, EOF,
   losing a socket, an empty queue or a successful submit does not. Disconnect
   marks the view stale; reconnect from the last committed position.
3. IDs for sessions, turns, messages, authors and events are stable within the
   provider namespace. Attribute each message to the provider-authenticated
   person, agent or system actor, not the viewing account. Names may change.
   Streamed revisions replace the same message by ID; removals identify the
   exact message. The execution update replaces the provider's execution view.
   Do not order by arrival time, rendered text or client clocks.
4. Within a visibility revision, each contiguous sequence position identifies
   one immutable event and opaque cursor. Validate the predecessor cursor and
   next sequence. Delivery is at least once. Ignore committed duplicates, never
   append a duplicate bubble or rerun an effect. A conflicting identity, gap,
   unexpected cursor or `cursor-expired` requires a fresh snapshot, not a guess.
   The adapter must detect conflicting event IDs where retained; the pure
   planner assumes validated immutable positions. The provider must not silently
   omit inaccessible events and leave gaps in a viewer's feed.
5. Commit the scoped projection mutation, deduplication metadata, matching
   outbox reconciliation and new checkpoint **in one transaction**, then publish.
   A crash before commit replays the change; a crash after it cannot apply the
   change twice. Atomically replace the projection and checkpoint on resnapshot.
   If there is no persistent cache, discard both on exit. A cache is disposable,
   never an editable transcript, a competing log or a source for execution.

Only the active subscription may publish or commit. On account switch, scope
mismatch or `access-changed`, invalidate the stream, hide the old view, suspend
writes and reauthorize before installing a fresh snapshot. Never display old
content under reduced access. On denial, purge the scoped view, cursor and
sensitive cached payloads; do not resend pending requests. Check authorization
on every read, feed, submission, lookup and cancellation. A provider must
signal changes to access even when there is no conversation activity.

## Submitting and canceling

Before sending, persist one **outbox intent** for the account, project and
session with a unique idempotency key and immutable payload. This is local
delivery state, not a runnable turn or a second execution queue. The provider
derives the author from authentication, checks current permissions and atomically
binds the key and payload to one message and turn. Duplicate same-key requests
return that receipt; a changed payload conflicts. The provider must retain this
mapping for the supported retry horizon. `accepted` means admitted, not started
or completed. An event may arrive before the response; reconcile by stable
provider IDs and key, never text. On lost response, query `lookupSubmission`.
Only authoritative `not-admitted` under a valid deduplication guarantee permits
resending the unchanged request with the same key. Unknown or expired proof
stays unresolved for explicit reconciliation. A definitive rejection is visible
and not retried automatically. Never transfer an outbox to a different account.

The provider serializes concurrent submissions across all clients and owns
queue order, start, interruption and terminal outcomes. Cake does not drain
that queue, auto-continue a missing reply or apply Pi restart heuristics.
`cancel(turnId)` targets only the specified queued or running turn. Enforce
ownership or explicit cancel-any rights on the server. A delayed or repeated
request for an already terminal or unknown turn cannot affect its successor.
`requested` is not terminal evidence; wait for the authoritative execution
change or snapshot. An `AbortSignal` only ends local I/O.

## Verification boundary

[Contract tests](../../tests/app/contracts/cloud-agent.test.ts) check type
separation and deterministic feed decisions. A real adapter also needs tests
with two principals, concurrent sends, reconnect across writes, lost replies,
crashes around commit, expired history, membership changes, and cancellation
racing the next turn. The existing Local Pi Electron test is not evidence of
multiplayer support.
