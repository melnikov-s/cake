# Sessions

## Create

Project Session: session.create {name,initialPrompt,worktreeName?,newTodo?}; it joins this session's open to-do unless newTodo: true. Permanent chat: sessions.create with project. Family child: sessions.create-child {title,assignment:{description,body},resultDelivery}.
Use notification by default, reply for dependencies/owed answers. Launch asynchronously/non-blocking.
Children share directory/index unless worktreeName isolates committed HEAD. Fixed directory; no manual worktree substitute. Independent creation without worktreeName uses the Project root.
Permanent-chat code changes: sessions.create with context, constraints, acceptance checks and worktreeName. This creates a fresh independent Project Session, not a context fork/family child. Private subagents are bounded workers; exceptions below.
[Child assignments/retries](family-delegation.md) and [private workers](delegation.md) cover those paths.

## Permanent-chat context forks

Use sessions.fork for read-only investigation that needs more of this chat than a brief can carry; otherwise start a fresh subagent ([delegation](delegation.md)). Never for coding: return findings for a sessions.create handoff. This differs from singular session.fork below.
sessions.fork returns an agent-owned subagent handleId/ref, not a sessionId or human thread. Send follow-ups with subagents.follow-up, stop work with subagents.abort and release the handle with subagents.close. Results arrive by themselves; permanent chats have no blocking wait. Ownership and notification/reply routing survive restart; unsupported runtimes fail without creating a Side Chat. Human UI, /sidechat and selection flows alone create Side Chats.
[Context-fork mechanics](context-forks.md): inputs, settled boundary and legacy Side Chats.
Choose resultDelivery at launch as above; follow up on the returned thread with minimal chatter. No manual completion message/polling. [Task boundaries](delegation.md) explains fresh sessions versus same-task continuation.

## File-backed tasks

promptFiles captures authorized UTF-8 files on sender backend for independent create/send/reply; task instructions, not system authority. Attachments remain data.
Captured text follows inline prompt in array order; immutable after admission. Smaller arguments do not reduce model context.
[File prompt details](session-prompt-files.md): authorized paths, provenance, limits and unsupported launch types.

## Fork and lifecycle

session.fork: prompt, optional entryId/resolveSource. Omitted entryId uses latest settled entry. sessions.abort stops without resolving/deleting. If other people started or joined the run, nothing stops: ask the user, then repeat with the error's confirmSharedRun value. sessions.rename uses target sessionId/title; session.rename renames self.
sessions.resolve is for Cake Chat/Project Chat (own project only) and needs no open window; a replying target is rejected, never stopped, so retry after it finishes. Project Sessions cannot resolve themselves: when the user asks, tell the owning Project Chat, then end your reply. Only family root resolves/restores, all members inactive. Commit in owner worktree; land via worktrees.merge (child sessionId or omitted for self). PR-only projects use PR workflow. No manual landing fallback.
Use pending/cancel-queued/clear-queue for queued inputs; these are lifecycle controls, not family communication channels.
[Family worktrees](family-lifecycle.md) covers shared files, integration ordering and stop authority.

## Messages

Project Session to Cake Chat: sessions.send without sessionId. Complete once; automatic transport needs no duplicate report. Blockers can use sessions.reply outcome: blocked.
Cake Chat must provide a target and cannot message itself; projectChatId routes to permanent Project Chat. Sender label cake-chat is not a routing reference.
For optional user-enabled auto-merge, declare validated completion with worktrees.reportReadiness before the final answer; see [readiness](reports.md#auto-merge-readiness). Never declare checkpoints or pending validation ready.

Cake Chat assignments: lead final answer with outcome. Contact separately for blockers/decisions, not duplicate completion.
[Delivery](communication.md) covers result modes; [discovery](session-discovery.md) covers identity; [settings](settings.md) covers lasting instructions. Omit model overrides unless requested.
