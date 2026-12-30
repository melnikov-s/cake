# Session Family contract

A Session Family is a Cake-owned recursive relationship among ordinary Project
Sessions. It is not a Cake Session kind and does not reuse Pi transcript
ancestry. Pi owns each member's transcript, messages, tools, compaction, and
branching. Cake owns only family identity, parentage, sibling order, fixed
per-member Working Directory bindings, routing correlation, and lifecycle
coordination.

## Membership invariants

- A family is a tree with one root. Every non-root member has exactly one
  immediate parent, and every parent's direct children retain stable creation
  order.
- A standalone Project Session is promoted when its first child reservation is
  persisted. Concurrent first-child requests serialize through family storage
  and produce one family.
- Every member may create children recursively. Members cannot detach, reparent,
  relocate, or replace themselves, and existing sessions cannot be attached.
- Every member belongs to the same Project. Each member's Working Directory is
  fixed at creation. A child either shares its immediate parent's Working
  Directory or receives a Cake-managed worktree branched from that parent's
  current checkout. Child creation cannot select an unrelated base.
- A parent may abort an immediate child's active turn. Aborting does not resolve,
  delete, or detach the child.
- Every member is a normal Project Session runtime and independently owns later
  model and thinking-level changes.

Child creation validates the effective model selection before durable creation.
An omitted model resolves the configured default preset's complete settings
(model, thinking level, and Fast mode), not the caller's current values; the
caller's current values apply only when no default preset is configured. Cake
persists request correlation and child identity, then an addressed Workboard
assignment, before admitting the initial child turn containing the full assignment and its board entry identity. `assignment: { description,
body }` is required; bootstrap-first `initialPrompt` callers fail validation. Family
creation defaults to resultDelivery notification; reply is selected for dependent
next actions or answers owed to the user, without fresh authorization for an already-authorized task.
Accepting that asynchronous turn completes creation; the parent never waits for
settlement. The returned assignment receipt proves persistence, not execution;
launch reports accepted, already-admitted with durable journal state, or failed
with its stage. Retrying the returned requestId with unchanged assignment reuses
the identity and entry; initial assignment topics are application-owned.

Assignment-first reservations and isolated worktrees survive preparation failure
and restart for explicit create-child retry. Startup does not auto-activate
pre-admission reservations. After admission, existing durable input recovery owns
restart, deduplication and cancellation. A runtime or transcript alone does not
prove admission. Any existing durable journal, including stopped/canceled or
settled work, prevents retry from relaunching the child. Every later board post uses one durable coalesced delivery cursor/batch per recipient:
explicit audiences plus the unique family root, excluding the author. Nested
immediate parents are not additional orchestrators. Broadcasts automatically
reach only the root; explicitly target other owners. Only necessary assignment/blocker
events permit automatic execution: idle recipients receive one stable input; active
recipients use supported context boundaries. Routine findings/completions are durably
deferred into the recipient's pending batch (see Batched delivery), never active steering.
No concurrent turn, abort, force-send-now or steering of unrelated user inputs occurs.

Completion continuation grants are removed, with v9 storage dropping their
metadata; budgets never gate or double-wake default delivery. Outbox IDs and board
request IDs deduplicate restart/retry; read receipts do not claim execution.
Entry receipts expose scheduled/admitted/notified/consumed/canceled/failed facts,
not understanding or completion. Stop pauses future delivery and withdraws pending
batches; real user input accounts for stopped-period posts before re-enabling
future ones. Queue cancellation and resolved pre-admission batches do not replay.
Creation's initial assignment is excluded from a second generic child wake.

The delivery worker discovers saved families once at startup, then drains coalesced
board-append changes and revisits only unfinished batches/backlogs. It never rescans
unchanged, settled historical boards on its one-second retry cadence. A persisted
per-family scan cursor advances only after relevant posts have durable batches;
creation-owned assignment sequence identities keep later same-topic updates eligible.
Entry reads select the unaccounted suffix plus exact pending batch sequences before
JSON/schema decoding. Idle recipients remain pending until normal admission is possible;
deferred routine posts keep the existing notification batch semantics. Restart rebuilds
the pending index from saved families/cursors/batches, including appends persisted before
the previous process could stage them. The in-memory index retains only outstanding board
IDs, not an ever-growing cache of entries. One backend owns board mutations.

Creating an isolated child uses the normal Managed Worktree service with the
caller's Working Directory as `baseWorktreePath`. Git history therefore includes
the parent's committed branch tip, while uncommitted files remain in the parent
checkout and do not carry into the new checkout. Managed Worktree records retain `parentWorktreePath`, and landing
always targets that immediate parent checkout. Cake's repository landing queue
serializes sibling and nested landings. The Managed Worktree engine rejects
landing or discarding a parent worktree while active child worktrees remain, so
nested work lands bottom-up.

## Runtime relationship context

Cake regenerates relationship context whenever a Project Session runtime is
acquired. Every member learns how to create and communicate with children. A
non-root member receives its family and immediate-parent IDs; every member sees
its fixed Working Directory policy. The substantive initial assignment remains durable
on the Workboard and is included exactly once, without truncation, in the admitted initial
message. That message is generated from the reserved launch metadata, the authoritative
`docs/agent/family-startup.md` operating basics, typed Workboard inputs and shared
result-delivery behavior descriptions. It supplies immediate-parent/root public references,
concrete current/read/append calls, completion/question/blocker instructions and the effective
reserved result mode. Parents need not remember operating boilerplate and children need no
initial guide/help/discovery loop. The required live board read is explicitly identified as
changing state; launch bindings are not a current coordination or eligibility snapshot.
Optional capabilities remain progressively disclosed. No runtime defaults, lifecycle authority
or transport semantics change. The parent task remains task-scoped instructions, not system
authority; board data never authorizes unrelated work. The cross-session envelope retains parent provenance and result correlation. No initial board read is needed; later updates and shared coordination still use the Workboard, and the initial entry remains excluded from generic board delivery. The admitted prompt uses existing durable input recovery; acquisition-time context does not inject another assignment copy. Pi remains transcript authority.

Acquisition-time context is not a live eligibility decision. The same runtime can
outlive promotion from standalone to family root or the creation of more children.
`session.info` reads current membership and direct-child order. Agent fork and
resolution-deferral decisions also query live policy rather than captured
membership; operation execution rechecks eligibility. Project capability
registration remains fixed, so changing membership does not require recreating
the runtime or refreshing its system prompt. Agent forks are refused for family
members; ordinary user-created standalone forks remain available.

Members sharing a Working Directory observe and modify the same files,
uncommitted changes, and Git index. Cake permits concurrent editing and tells
agents to coordinate it. Members in isolated Managed Worktrees use Cake's
worktree lifecycle operations rather than creating or rebinding worktrees with
Git commands.

Project runtimes expose separate merge, discard, and resolve controls. Singular
operations target the caller; plural merge and discard operations may target
only an immediate child. Merge starts the same preserve-commits, commit-if-dirty,
agent-assisted landing workflow as Cake's UI and enters the repository queue.
Discard uses the normal Managed Worktree retirement operation and may preserve
the branch when requested. Neither operation resolves a session. Shared-checkout
members have no distinct worktree to merge or discard.

## Communication

Family messages use ordinary validated cross-session messaging. Any family
member may be addressed, while completion responsibility follows immediate
parent links. By default, necessary immediate corrections start an idle recipient normally and
an active recipient receives steering. Explicit queue delivery is reserved for deliberately ordered future work; FYI delivery never starts a turn. A sender
may explicitly request `steer` to interrupt and redirect an active recipient.
Accepted text becomes authoritative only in the destination Pi transcript; Cake
metadata owns routing and correlation, not a second message copy. Pending input
is projected beside the composer with its source-session attribution and is not
rendered as transcript history. Cancelling a pending steer demotes it to queued
follow-up input instead of discarding the message. Routing is main-process policy
and must not depend on renderer visibility.

Session launch/send chooses one `resultDelivery: "reply" | "notification" | "ignore"`.
Global Cake Chat, every Project Chat, Project Session send/reply, independent agent
creation and family creation default to notification. Reply when the user is waiting on the
answer (questions, checks, investigations, diagnoses) or the parent acts on it next; ignore is supported. Stable request/message
correlation identifies the obligation; unrelated input never satisfies it. The envelope's
expectsResponse flag is derived routing metadata, not another caller-selectable mode.

Cake durably records an obligation at Pi input acceptance only when the message
selected reply or notification. Turns the user starts directly, and messages that
asked for no response, are never recorded and never produce completion,
stopped, or failure notices. When the turn that consumed a recorded message
stops, Cake delivers exactly one handoff and removes the record: the explicit
or implicit result when one exists, otherwise one factual failure, canceled, or
stopped notice. If an integration's turn is stopped and it hands over a reason or
the replies so far, the handoff is a `stopped` report with both; it never counts as
completed work. A requester that stopped the turn itself gets no notice, and such a
report only as a notification. Automatic handoffs go to the correlated requester, whether a Project Session, Project Chat or global Cake Chat. Generated notices carry no
response expectation and are never recorded as new obligations, so notification
chains terminate. Stop-all suppresses this reactivation path. Delivery intent
survives restart and is idempotent by request, recipient turn, and
notice-delivery turn IDs.

Pi input acceptance and execution settlement are separate boundaries. Queued
input retains its turn lease until Pi consumes the input and the run settles;
queue insertion alone never triggers a stopped-child notice. Explicit abort uses
the same outcome callback once, even if the original prompt subsequently
returns. Only consumed input IDs count when correlating a child's reply.

### Result delivery

When the task of a delegated session or subagent ends, whoever started it gets exactly one of
these: the session's own result, or a message from Cake that it stopped without completing, with
the reason if known and its last message. Nothing that happens afterwards (merge, Resolve, delete,
restart) cancels it. Delivery never holds up a merge either: the merge may finish first, and what is
owed is sent afterwards, also from a resolved session. `ignore` owes nothing, and neither does work
that the requester stopped or resolved itself. [How each ending is handled](#owed-results-after-the-session-ends).

- **Expect reply** (`reply`): application-confirmed completion transports the correlated result
  and automatically starts an idle parent or queues behind active work. No steering or concurrent
  parent turns. The app does not wait for a new user message.
- **Expect notification** (`notification`): retain a compact completion plus an application-generated
  exact source-result message link in the durable inbox. It joins the parent's pending batch
  (see Batched delivery); never start a completion-only parent turn per result.
- **Ignore** (`ignore`): no obligation, result notification or parent turn.

Pi's settled final assistant entry supplies the source entry ID, including restart reconciliation.
Cake generates the exact message reference and preserves it through classification,
result retention and notification admission. Artifact/link-only output never selects delivery mode.
Workers need not call sessions.reply to complete an obligation. A manual outcome can classify it;
the application still supplies its final entry link. A legacy already-settled result with no captured
entry identity retains its session link rather than inventing an exact message reference.

Direct questions remain immediate inputs. An explicit blocked report escalates even in notification
mode, after its executing turn settles; this is an actionable blocker, not an ordinary final completion.
Failures, unexpected interruption and result-less stops retain factual handling under the selected mode.
Requester stops, stop-all, queue withdrawal and bounded composer holds preserve existing behavior.
Reply delivery does not also enqueue a later notification; a retained result never authorizes
action. Only correlated accepted inputs create obligations,
so later local user turns never spuriously notify a creator.

Stable request/result/admission IDs, Pi consumption receipts and durable inbox receipts deduplicate
retry/restart transport. This guarantees durable delivery obligations, not exactly-once LLM prose
or a guarantee that the model mentions every delivered notification. Quiet admission and explanation
are distinct; explicit pending-report handling remains the separate private-worker contract below.
Private subagents retain continuation:none/resume and default to resume; Workboard grants remain independently authorized.

### Quiet worker report handling

A private worker with continuation:none transfers a compact result handoff to the durable
report inbox, not to a parent turn. Its worker `notified` disposition records that transfer,
not model delivery or user communication. Input admission only increments an intake counter;
it never drains the inbox. Five fairly rotated pending items are attached to each real user
input (up to 4,000 characters each initially, 300 on replay). Commands and cross-session
inputs do not drain or trigger the group. Overflow is discoverable via `sessions.reports`;
`sessions.reports.read` retrieves one exact handoff in bounded slices. Inline evidence and
unread linked originals are labelled separately; worker handle, Pi identity, task and status
remain attached. No report-only wakeup, timer or poll is introduced. Resume delivery is unchanged.

`sessions.reports.acknowledge` is an explicit agent attestation, not a semantic classifier.
One rule decides what it accepts: the user could see it in this conversation or on its to-do
list, and it is newer than every report it names. `communicatedText` is for the running turn:
exact assistant text already emitted in the requesting conversation after its
latest consumed user input, with a persisted Pi entry and complete text status. The input
boundary also requires a Pi entry identity: already-visible FYIs beside a queued input
are not consumed originals, even though their display rows have user role and no queue
badge. Consumed automatic updates retain their transport's Pi identity, so a newer
consumed update still invalidates older replies. Reasoning,
context, tools, queued inputs and planned final answers are not evidence. Pi appends the
assistant original before starting its tool round; a whole turn need not finish first.
Acknowledgment pages Pi-owned originals back to the latest consumed input when the bounded
GUI snapshot starts mid-turn. It stops at that boundary, never broadening eligibility to
older replies, and fails closed on missing or non-advancing history. No replay token or
second transcript is maintained. LiveDoc preview keys are not Pi original entry IDs; live
text carries no entry identity, including when cancellation freezes its display as complete.
`communicatedRef` is for what was said before: the conversation's own assistant message, or a
to-do on its list whose Latest update (`describedAt`) has the result. Chat memory dates the message
and the report, so nothing more is stored with a report. A subagent's report can count from when
it was written, and a report that memory does not know is refused. In a permanent chat, neither
form accepts a reply of a background turn that the chat shows only as one line.
A resolved session or a done to-do ends no delivered report: Auto-merge can close both
before the chat has told the user anything.
The agent emits
a grouped notice first, then acknowledges its IDs as communicated (or dismissed only on
the user's decision). Backend validation proves the evidence exists, not that the words
adequately summarize the report. Successful or unrelated answers never auto-acknowledge.
Omission, failure, abort and restart leave the workflow obligation intact. Handling atomically
removes pending payloads and retains small conversation-scoped ID/evidence receipts, so
retries cannot duplicate handled results. Reports held for a to-do's attention also leave when that
to-do is done; their receipt names no evidence. Exact conversation history remains solely Pi-owned.

A permanent chat gets its pending reports again with the next user message.
This does not reconstruct reports already removed by older admission-based delivery.

### Workboard delivery and retained results

Default board delivery is defined above: explicit audience plus the unique root.
Routine updates are passive; necessary assignments/blockers retain durable execution.
The retired completion-grant mechanism contributes neither a second wake nor an
execution budget. Board content and intake never expand user authorization.

Separately, `completionInbox` retains ready/blocked/investigation results, scoped to the
requesting conversation, for delivery and the workflow list. Typed board
results addressed to their parent participate even with no execution grant; broadcasts do not.
Implicit unclassified answers are investigations; explicit completed reports or resultKind classify
ready work.

Sidebar Resolve, `sessions.resolve`, fork-and-resolve, to-do Done, working-directory Resolve,
merge-and-resolve and auto-merge all use the same Project Session resolution authority. Only
executing work in the target, a Session Family descendant, or a private worker blocks Resolve.
Resolve never issues Stop. `sessions.resolve` runs in the backend, so Cake Chat and Project Chat
can use it with no desktop window connected. A Project Chat can only target its own Project.
Queue contents and incomplete handoffs do not
veto the archive. Only the family root may move the family; Git landing and checkout retirement
still have their separate admission and safety checks.

Resolve fences turn admission and automatic delivery, then parks queue inputs and the handoffs
between the resolved sessions durably before withdrawing runnable copies. What they owe to a
conversation outside them stays live; see
[Owed results after the session ends](#owed-results-after-the-session-ends). Pi keeps original transcript evidence;
withdrawn drafts, including attachments and commands, remain in the recovery journal, and
parked delivery records keep their original payloads. A verified withdrawal records a canceled
cross-session receipt, not delivery. If Pi saves an answer before withdrawal wins, settlement
attaches that evidence to the turn: a parked one stays parked, a live one is delivered. If the callback did not
survive a crash, retrying Resolve reads the saved Pi answer without opening the runtime. It writes
the parked report and coordination outcome before removing the provisional withdrawal record,
so another failure can safely retry from the same evidence. The write-ahead fence keeps a partially
withdrawn queue and its private workers from starting, in this process and after restart. The
family root archive commits the whole family; restore does not make parked work runnable again.

The archive also marks the retained results of the resolved sessions as `closed`, so that they are
not announced again. That does not cancel message delivery: lines that already wait in a batch
stay in it. Only the stall reminder about a resolved session is dropped. Restoring does not reopen those
results; new work reports with fresh identities. The auto-merge outcome line remains.

#### Owed results after the session ends

`fenceResolution` splits the obligations (`turns` and `coordinatorDigest`) of the resolved sessions.
Those between members of the same Resolve move to `retainedResolution` and are never sent: their
recipients are resolved too. Those owed to anyone else stay where they are, and the normal delivery
pass and batches send them once the fence is lifted. Existing `retainedResolution` records stay as
they are; Cake does not send old ones.

When the archive is committed, a request to the session that never got an answer settles as
`aborted` with a report that says so. If the requester resolved the session itself, it settles
without a notice. If Cake stops between the fence and the archive, the fence stays up until Resolve
is retried. If it stops after the archive, the next start lifts the fence and sends what is owed.

`withLastWords` reads the session's last message once, before a notice about a failed or
result-less end is sent, and saves it as `lastMessage` on the turn, so a retry sends the same text.
Results and declared outcomes speak for themselves and carry none.

`makeDeadTurns` finds turns that nothing will settle anymore: after a minute, those of a session
whose recovery is blocked or whose runtime is not open settle as `failed`. A queue that the user
paused is not one of these.
A session ends once, so each requester gets one report for all of its open requests. A request that
the session read before an answer that its requester already has settles with that answer, silently.

A session can finish with a request still open: a person's "continue" starts a new turn, and the
answer settles that one. Such sessions, resolved by a Cake that did not settle open requests yet, are
closed at startup without a report: `sessionFamilies.initialize` drops their turns, and
`runtimeRecovery.initialize` withdraws their saved inputs instead of continuing them.

Deleting a session keeps its owed results too. The transcript is gone, so the notice carries the
report text instead of a link. Removing a project keeps what its sessions owe to conversations
elsewhere.

If the recipient is resolved or deleted, or a handoff used up its delivery attempts,
`undeliveredResults` puts the result on the session's linked to-do as "Undelivered", once. A to-do
that the user marked Done stays done and shows it in its status only.

A report reaches its recipient once per answer, not once per request turn. One answer can settle
several request turns read into the same run (for example an assignment plus a steered "continue").
Each turn still settles by itself, with `answeredTurnIds` naming every turn the answer settles. Pi's
run capture supplies them; for integrations they are the `responseToTurnIds` of the reply. Without
them, an integration's requests are delivered one by one.

Before any delivery mode runs, `claimReportDelivery` takes the turns with the same answer (or the same
`resultMessageRef`), session and recipient together. It claims nothing until all of them have
settled, then atomically keeps one and settles the rest. The kept turn gets the strongest
`resultDelivery` among them (`reply` over `notification`). An outcome declared with `sessions.reply`
wins over the implicit final answer; different declared outcomes stay separate results. A turn whose
`resultMessageRef` an existing completion for that recipient already carries is settled as covered.
Settled turns and stale pass snapshots owe nothing. Other recipients, and messages the run did not
read, keep their own delivery. The group is saved with the turn, so a restart between settlement and
delivery changes nothing.

`recordCompletion` atomically deduplicates the retained result and, for notification mode or board results, its one-time coordinator
digest. Reply mode retains results without a second quiet notice. Both ordinary Project Sessions and permanent chats attach at most twenty new result
notices to the next real user input or batched turn. Linked reports retain exact references in the same group,
not duplicate private reminders. The shared renderer displays compact status and result links alongside that user input without
requiring an agent relay. Model-facing orientation asks it to answer the user first and explain
results only when useful. Results survive delivery without repeated nags.
Admission receipts prevent replay when accepted input outlives digest removal. No transcript
is copied: full reports remain Pi-owned. Execution continuation is independent of this inbox.

### Batched delivery

Notification results (coordinatorDigest) and never-admitted deferredReferences (quiet worker
reports) accumulate in one timed batch per recipient. Already admitted reports remain
discoverable but do not rearm a timer. Passive notices (FYIs and routine Workboard posts) have
no timer and only accompany a human message, never another automated input or an actionable
cross-session message.

- `updateBatches` holds one durable timer record per recipient: `openedAt`, `dueAt` and an
  optional admission `turnId`. The application delivery worker (`updateBatches.makePass`, run
  beside the session-result pass) opens the record when it first sees pending items, so a
  missing record is re-derived after restart.
- `dueAt` is the earlier of `openedAt + 5 minutes` and 30 seconds before the recipient's
  estimated prompt-cache expiry (`sessionContextCost`, the sessions.list estimate). An unknown or
  expired cache keeps the 5-minute window. Later items join without moving the deadline.
- A real user input carries every pending item as before and closes the record. It never waits for
  another delivery to the conversation, and still carries the items while one runs. Only a batch
  that is taking them at that moment leaves them out, since the batch delivers them itself.
- When due, the worker waits while the recipient streams, has active turns or queued input,
  holds a Cake Chat composer draft, or is explicitly stopped/blocked. Items for a recipient that is
  resolved or deleted go to the linked to-do instead. Items that arrive
  meanwhile join the waiting batch. It then admits one follow-up input with `internal: UpdateBatch`,
  the digest/reference reminders and a `Cake batched updates` reminder. There is no
  user text; the transcript shows only Cake context pills.
- Waiting never moves the saved `dueAt`: every pass checks a waiting recipient again without
  writing. A delivery that fails is retried after a minute, and that time stays in memory. One
  waiting batch must not write to `session-families.json` or its journal again and again.
- The admission `turnId` is recorded before submission. After a restart, an existing Pi input
  receipt settles exactly the notices marked with that turn and the journaled digest receipts;
  otherwise the batch is rebuilt. Items arriving during an in-flight batch open the next batch.

Reply mode, direct questions and blockers remain immediate and are not batched.

### Permanent chat delivery

Global Cake Chat and permanent Project Chat share the result-delivery mechanism above, scoped
to the requesting chat identity. Notification entries live in coordinatorDigest and are removed
only after the next real user input or batched turn is durably accepted; admission receipts prevent replay.
They carry compact status, classification and the exact resultMessageRef.
The shared transcript renders those lines as an application-owned Session results notice with
clickable result links at user-input admission, even if the model produces no explanation.
Only the model-facing orientation remains context; an agent relay is not required.
Reply admissions use the normal parent queue and stable automatic-report ID. Consumption or
cancellation receipts settle retries even after transcript compaction. Composer holds are bounded
by the existing two-minute presence timeout. A user input retains priority over a report-started run.

Each result handoff gets at most three failed automatic delivery attempts. Exhausted
handoffs show on the linked to-do, pause independently and retain their original result, journal IDs, admission
receipts and last error across restart; healthy handoffs and other worker lanes continue.
`sessions.deliveries` lists the calling conversation's failed handoffs and retrying/paused
status. After fixing the cause, `sessions.deliveries.retry {id}` re-arms that handoff's
delivery budget without restarting its original task or clearing admission receipts.
Older recovery records may use session addresses for correlation. Delivery maps these
to stable UUID envelope IDs while preserving valid correlation IDs and stored identities.

Launch records retain launchedAt and lastReport for activity/status surfaces, independently of
notification delivery. A lastReport describes only the turn that produced it: once a later turn
starts, status surfaces show that turn (running, then its own outcome) and neither the report's
status nor its summary describes the session. No initial obligation is recorded for ignore launches. Historical digest
records without a requester identity still belong to global Cake Chat.
Launch projections include requester identity; both sessions.list and the Activity menu filter
by that identity. The shared Activity menu also presents a regular Project Session's direct
family children and each conversation's own temporary subagents in separate groups. It is
hidden unless delegated work is running, queued, or needs attention; idle sessions alone do
not keep it visible. Sessions open through ordinary navigation; subagents use their owner's
existing side-chat surface.

Family storage version 13 drops the review decision on each retained result. A result that was
handled or dismissed loads as `closed`, so an upgrade announces none of them again.

Family storage version 11 adds optional delivery scan cursors and exact initial-assignment
sequence identities. Older documents start discovery at sequence zero without rewriting
saved delivery IDs or statuses. Version 8 migrates persisted report/continuation combinations to resultDelivery without dropping pending obligations, inboxes, correlations, delivery attempts or handled receipts. Explicit resume maps to reply, none to notification, otherwise digest maps to notification and immediate/default obligations to reply. Versions 1–7 remain readable; new writes contain only canonical modes. Persisted Pi envelopes decode their historical fields at the transcript boundary.

Family storage version 5 established recursive parentage, per-child Working
Directory bindings, sender/recipient request and reply correlation, response
expectations, and notice attempts. Version 6 extends the same journal to
coordinator-spawned independent sessions; the Cake Chat report policy above defines how its results are delivered.
Queue acceptance alone does not confirm result delivery. The journal has no
per-child resolution state or lifecycle synchronization journals. Version 4 journals are discarded on decode;
the root's Cake-owned resolution metadata determines the entire family's state. Version 1 and 2 documents
migrate their flat children into direct children of the root with the family's
shared Working Directory; version 3 recursive documents migrate legacy turns as
response-expected work. The delivery worker retries already-due notices; it does
not monitor assignments or decide what the sender should do. A notice is
acknowledged only when its correlated message is projected from the sender's
transcript. Live turn IDs and queued input prevent duplicate delivery before
that acknowledgement. Startup reports interrupted turns and removes reservations
that never materialized a Pi transcript.

### Shared Workboard

The first child reservation creates one **Workboard** (`message-board` artifact kind) linked to the family. Within the board, participating sessions are workgroup members rather than parent/child/sibling roles. Its title uses the originating session's title when available, otherwise `Workboard`; the type label stays `Workboard`. Append requires an explicit audience: target affected owners with session references, or choose `workgroup` for genuinely shared decisions. Canonical session IDs remain stored. Its deterministic identity and the family creation lock preserve one board across concurrent creation, retries, descendants and isolated Working Directories. Existing families acquire their board at normal runtime intake. Members append immutable entries containing a description, body, audience, author session, timestamp and increasing sequence, with optional stable `topic` and `supersedes` sequence references. Supersession requires a topic and existing earlier entries in that same topic (or untagged originals); storage validates this under the append lock. Cake stamps attribution and serializes appends. This is shared coordination data, not a replacement assignment scheduler or user authorization.

`boards.read-new` discovers bounded relevant unread, non-superseded descriptions (including previously notified but deferred entries); `boards.read` retrieves selected bodies. `boards.current` pages current relevant descriptions, optionally by topic, regardless of existing receipts. Neither discovery query records body reads. A relevant successor explicitly supersedes its referenced entries for its recipients only; narrower audiences cannot hide decisions from other recipients. Superseded originals remain available through explicit reads, receipts and human browsing. Current denotes explicit relationships, not semantic agreement, verification or a uniquely authoritative proposal. Family-wide and explicitly addressed descriptions are eligible for notifications; authors do not receive notices of their own posts. Audience is routing, not privacy: family members may explicitly browse any entry. Entry and session receipt queries expose independent first-notified and first-read timestamps. Read means content supplied to a tool caller, not comprehension, agreement, action or memory after compaction. Human artifact browsing never records agent receipts.

Necessary assignment/blocker events use Pi's supported context-only boundaries and durable idle fallback. Routine descriptions/completions are not injected at active boundaries: the durable passive inbox delivers them with the recipient's next human message with typed provenance. Notification/read receipts are not understanding or execution evidence. Explicit stop, queue withdrawal and resolution remain authoritative; no acknowledgment or private relay is required.

## Lifecycle

Only the family root owns resolution. Every child inherits its immediate parent's
resolution recursively, so every descendant derives the root's state. A child's
own transcript location never determines whether it is resolved. Resolve and
restore requests must address the root authority; requests addressed to a child
are rejected rather than silently redirected. Resolution
requires all members to be inactive and no family turn to have accepted delivery
pending consumption. Only an explicit human Resolve stops running Pi turns. It
joins tool cleanup and settlement before taking the family admission lock, then
withdraws verified requests. Requesters outside the family hear once that their request was
resolved unanswered. The same
rule applies to standalone sessions. Unconsumed text and attachments stay in
recovery metadata outside the replay queue. Restore never submits them. An answer,
delivery attempt or uncertain request blocks withdrawal. Agent resolution, landing
and To-do Done never stop turns to meet these conditions.

Before the first queue withdrawal, Cake records the affected session IDs in
`pendingWithdrawals` in the family document. While present, this fence blocks
restart replay, new admissions and interruption notices. The family retains its
obligations until all journal writes and live queue clears succeed. If a write
or clear fails, fix the reported storage/queue problem and retry **Resolve** on
the same root, even after restarting. Retry accepts an already withdrawn live
row only if the saved cancellation and draft match. A newly arrived result or
conflicting receipt still blocks withdrawal.

Draft recovery is currently manual, not a composer action. Use a read-only copy
of the session's recovery metadata under the Cake state directory:
`recovery-intents/<SHA-256 of the UTF-8 session ID>.json`. Verify
`data.sessionId` and the workspace first. Each `data.withdrawnInputs` entry keeps
the original `text`, `markdown` and `attachments`; for a user message with
reminders, use `internal.userText` rather than the transport envelope. Text
attachments admitted as files use the saved snapshot at the attachment's
`path`; inline images retain base64 data. File paths and input references
require the original file or referenced storage to remain accessible.
The collection can include withdrawn cross-session requests; do not forward
its contents or move entries back into `inputs`. Restore does not submit them.
Recovery metadata is private and is not a backup against permanent deletion.

A resolution deferred while
the caller was standalone is guarded at settlement: promotion into a family
rejects that intent rather than resolving the newly formed family.

Resolving updates only the root's Cake-owned resolution metadata and publishes the
authority change before attempting checkout cleanup. Every Pi transcript stays in
its normal directory. Catalogs, conversation observations, message admission, and
cleanup eligibility derive resolution from the root, including when older per-member
metadata disagrees.
There is no member-by-member lifecycle transition or synchronization journal.
Descendant worktrees, merged or not, retire child-first after their final effectively
active session is resolved. A cleanup failure cannot leave children unresolved.
Restoring recreates parent worktrees before child worktrees, normalizes any
archived child transcripts from older installations, and restores the root last.
Older archived children are also normalized when acquiring their runtime; this
storage operation never changes their inherited lifecycle state. An unrelated
active Project Session sharing a Working Directory prevents its retirement.

Individual member delete and relocation remain prohibited. Ordinary forks are
standalone and never inherit membership. `sessionFamilies` owns creation, turn
admission, and immediate-parent outcome delivery. `projectSessionLifecycle`
owns standalone and family-root archive/restore policy. Per-family admission
locks cover creation, turn acceptance, and root lifecycle work. Startup requires
no child-resolution replay.

## Projection

Catalog summaries project family ID, immediate-parent ID, direct-child IDs,
stable sibling order, depth, and resolution derived from the root. These
window-lifetime projections are not independent lifecycle authorities. The
caller-scoped `sessions.list-family` Cake operation exposes only the calling
Project Session's family in stable depth-first order; unlike `sessions.list`, it
never accepts a target ID or includes unrelated sessions. A root change refreshes
the entire family, including descendants in retired worktrees and transcripts
still physically in active storage. The sidebar derives contiguous depth-first
clusters, latest-descendant ordering, whole-family pagination, subtree collapse,
and aggregate attention. It keeps session titles aligned and renders nesting as
compact vertical depth rails instead of increasing indentation. Collapse state
is window-owned `SidebarSessionListStore` state beneath `SidebarStore`. Each
member continues to use the normal
session row, navigation, pane layout, `Chat`, and `ChatStore`.
