# Explicit session compaction

Only on user request. One exception: the agent of a running [merge batch](auto-merge.md#when-a-check-fails) may tool-prune the sessions of that batch before it sends work back. Cake refuses it every other session, and every session once the batch has ended or a newer agent has it.

sessions.compact generates a model summary for one target, sessions.compact-batch for up to 100; instructions is optional. For tool prune use sessions.tool-prune instead; never substitute model compaction.
Project Chat/Project Sessions stay in their project; authorized global Cake Chat may span projects. context.compact still applies to the invoking conversation.

Codex uses native thread compaction. It does not accept custom compaction instructions or support Tool Prune.

## Permanent chats

Project Chat and global Cake Chat have no manual compaction. Cake starts a new session for them when the model changes, the prompt cache expires, a reply ended over the Active context limit, the model can hold no more, the user closed a [skill or temporary instruction](ephemeral-instructions.md), or they turned voice mode on in Project Chat, or typed again after it. It begins with the ones still active and not kept only until this compaction, the open to-dos, the recent subjects and the latest messages between you and the user, about 2,000 tokens, or 6,000 in voice mode. You have already handled those messages: do not answer them or carry them out again.
Tool calls, reasoning and other agents' reports are not among them. A cut message names its ID: memory.read {messageId} has all of it. For a vague message check these first, then [memory](history-memory.md).

## Outcomes and lifetime

Results preserve input order: compacted = Pi completed/persisted; unchanged = already compacted/too small; busy/invalid/unauthorized/unavailable/failed explain non-completion.
Batch continues after failures, but a short ID that matches no session or several stops it before it starts; aliases canonicalize/deduplicate and duplicateOf points to the first zero-based result. Inspect every outcome.
Busy targets are not aborted or queued. Resolved history can work if its checkout exists; retired or missing worktrees are unavailable, never restored implicitly.
Started compaction retains runtime ownership until Pi settles even after caller disconnect. No durable request replay/automatic retry. New history can be compacted on another explicit request.
sessions.queue-command is a separate window-scoped queued workflow, unavailable in permanent chats; admission is not compaction completion.

## Tool prune (no model call)

sessions.tool-prune is deterministic: no model call or summary. The UI command is /toolprune; an optional first instruction starts a normal turn after pruning. Queued /toolprune takes no arguments. It replays human input and assistant text through the latest completed assistant response on the current branch.
Tool calls/results, reasoning, injected reminders and coordination are omitted from the continuation. Session identity and original inspectable tree/history remain intact; [search the transcript](session-history.md#searching-a-pi-transcript) for the earlier tool activity.
compacted means persistence, Pi navigation and snapshot publication completed, not queue intake. Missing completed responses/navigation errors fail.
Same scope/checkout/busy rules apply. Repeated explicit calls create another branch; no automatic retry/compaction.
Claude sessions continue in a new native Claude session holding only the active dialogue; the original stays unchanged and its ID is shown at the prune. Coordination messages stay too. Nothing to remove = unchanged. Agents and shell commands that Claude left running count as busy.
Other agents need the toolPrune capability; without it the target reports failed and is unchanged.

## To-do-associated request

For "compact sessions associated with these completed to-dos", inspect exact item state/associations with todos.list/read. Collect session associations and session IDs in cake://session source/message/report links; call compact-batch.
Report items without sessions and every busy/failed/unavailable target. Done never triggers compaction. Human Mark done resolves required linked sessions first; agent to-do edits do not. Do not change to-do state, resolve work or compact automatically merely because an item is done.
