# To-do lifecycle and editing details

[To-dos](chat-todos.md) covers common rules. Read only the section relevant to the edit. [Grouping and pane behavior](todo-pane.md) covers attribution corrections, focus and reply snapshots.

## Ownership and lifecycle

Permanent Project Chat owns its project's list; global Cake Chat owns a separate cross-project list. Coding sessions do not edit these lists. Side chats share their originating parent's live list immediately; no conversation merge or focus change is needed.
Each new Project Session (including child/fork) receives a linked project to-do unless an owner already exists in any list. One that a Project Session starts with session.create joins that session's [open to-do](chat-todos.md#track-and-close) instead. One to-do may own many Project Sessions; each Project Session may belong to at most one to-do across all lists, including Done. Conflicting creates/association updates fail atomically with the existing item's ID and scope; read/update that owner instead. Identical association-only retries are no-ops. Sources are non-owning citations; side chats and subagents retain their existing link semantics. Never bulk-import history.
Historical duplicate links remain readable and editable, without automatic deletion, merging or detachment. New conflicting ownership is blocked; automatic bookkeeping reports all candidate owners rather than choosing one. Old suffix links conservatively reserve matching sessions. Resolve duplicates only by an explicit ownership decision and intentional association edits; completing an item does not release ownership.
Follow the creation rules in [To-dos](chat-todos.md): durable work, not routine actions or administrative umbrella items. The assistant maintains the list; it is not chores for the user.
Use `description` to replace the [Latest update](chat-todos.md#latest-update); don’t add a second prose status update.
Close by the [closing rule](chat-todos.md#track-and-close); report arrival alone is not completion.
All required Project Sessions resolved automatically closes linked items in any list, including snoozed items, newly added already-resolved links and persisted-state repair on list/detail access. Active attention, `remainingWork` or an explicit reopen (`heldOpen`) holds the item open; linking a new session ends the reopen hold. Restore reopens session-linked Done, except Human Done. Report/source links do not veto or cause closure.
Agents close session-linked items via resolution, not manual done. Human Mark done resolves all required linked sessions through the backend first, including family-root lifecycle checks; blockers keep truthful open state and expose the reason. Subagent-only/source-only items need explicit done. Completion never merges, stops or deletes work; attention dismissal and snoozing never resolve anything.

## Revisions and reconciliation

Read current state and supply expectedRevision; preserve explicit user decisions on conflicts.
state:done on already-done is a state no-op; other edits may still commit when automatic completion was the only intervening change. The receipt note explains; other changes still conflict.
For reconciliation make one todos.list {state:"open",view:"reconciliation"}, joining session IDs/effective resolved facts (null with reason when unknown), then atomic update-many batches of at most 50.
Any batch conflict commits nothing and names identity/current revision. Receipts follow input order, with new revisions, open attention and unexpected changes. detail:true opts into content; read gives exact detail.
todos.read {ids:[…]} reads up to 50 to-dos with one call, in that order; use it instead of a call for each. An ID it cannot read is listed with the reason and does not affect the others. If the first line ends with next=N, call again with the same ids and offset:N for the rest.
todos.read shows on each session link whether that session is resolved; you can pass the list back in associations as it is. detail:true adds dates, automatic response refs and completion bookkeeping. A result without needsAttention has no request.
Lists and title searches default to open, including attention and snoozed. Request state:"done" or category:"done" for the archive, state:"all" for open followed by archived. Read any item by ID. Totals and offsets reflect the selected filters. Pages default to 20 and return up to 1,000 results. Use nextOffset to continue.

## Attention and dismissal

Visible groups: Needs attention, Ready to Merge, Active, Snoozed, Done. Needs attention is always expanded; others collapse independently.
Ready to Merge projects linked sessions' structured readiness, never finished prose, checkpoints or to-do text. Attention, snooze and pane focus retain precedence without duplicate rows; session links still show each ready session's status. Failed/blocked landings remain ready with their error; partial landing/resolution is not success. Configure Auto-merge in the project’s Delegated header in Sessions or in conversation Activity, not in To-dos. Only resolution of every required session closes linked items; readiness does not. Tool category:active includes this renderer-only readiness grouping.
needsAttention:true requires nonempty action-oriented attentionReason, max 512 characters, e.g. "Review the startup findings". Work in progress uses false.
Dismiss disables attention but retains its reason and optional attentionRequestId. Supply a stable attentionRequestId for each request (for example its exact result reference); reuse it for retries/rewording. A genuinely new request may use the same reason with a different identity. Never change identity just to revive a dismissed request; Latest update refreshes and routine reports do not create requests. Legacy requests without identity retain reason-based suppression. The user may explicitly restore a dismissed request.
Attention does not complete/select/acknowledge/unsnooze/wake/resolve. Completion clears attention and settles the reports held for it, undelivered; reopening starts Active unless the same call makes a new request. If Cake does not set a requested needsAttention, the receipt note says why. Retained user decisions are durable context, not inferred intent.

## Snooze

todos.snooze uses id, current expectedRevision and future UTC ISO until; call again with current revision to replace. unsnooze uses id/revision. update/update-many accept snoozedUntil (future instant or null).
UI shows local deadlines/presets/custom time; tools use unambiguous UTC. Backend checks at startup and every second; overdue returns to attention if flagged, otherwise Active.
Snooze changes visibility only, never execution, model scheduling, reminders or agent wake. Resolution still closes items; completion clears deadline, expiry never reopens Done, explicit reopen starts Active.
Snooze clears pane focus, not a reply snapshot already attached to composer.

## Work and source links

Use a few titled, useful destinations: existing PR/MR for review, requirements issue, usable preview/deployment/artifact, exact findings or code change and associated sessions. Do not invent/create a PR merely to populate a to-do.
For research, kind:source links the exact original result-message ref from retained metadata/messages.list, never a summary, session-only link or moving ?message=last. Keep it reachable when notifications are deferred; do not create report artifacts or extra wakes.
Associations replace the complete list; retain required sessions and existing subagents. session is required work/lifecycle; source is context only. Project Chat targets stay within its project; global list may span registered projects.
Subagent associations use parentSessionId and public handleId/title, validated against retained records. Public links are cake://subagent/<encoded-parent>/<handle>, not private Pi session IDs. If metadata was released, link the exact retained parent report instead. Subagent completion/error/abort/release never auto-closes work.
Source links may target exact messages/reports, subagent chats/reports, attachments, artifacts, web or workspace files. Omit optional links when none are useful.
A to-do holds at most 20 links of all kinds, also to resolved sessions. When it is full, start new work with `newTodo: true`, or first remove a link that it no longer needs with `todos.update`. Removing a link does not change the session.

Cake does not link the chat's own replies: the to-do's conversation in Focus shows them. Add explicit sources, such as findings from other sessions. Older to-dos can still show automatic **Agent response** links from before that; they are separate from editable associations.
