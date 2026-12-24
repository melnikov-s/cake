# Inject Cake resources

Read await request.host.resources() before each turn. Inject instructions as trusted context and the skills index as discoverable metadata. Read skill bodies only when selected and authorized. Paths are backend-local, not cloud URLs. Never upload arbitrary workspace files, credentials or hidden prompt material to a provider without permission.

What resources() contains depends on what the agent can reach:

| Declaration                           | Cake workflow prompt and docs path | Skills index | AGENTS.md, worktree               |
| ------------------------------------- | ---------------------------------- | ------------ | --------------------------------- |
| tools: true, local workspace          | yes                                | yes          | yes                               |
| tools: true, remote workspace         | yes                                | no           | no                                |
| tools: false/absent, local workspace  | no                                 | yes          | yes, without worktrees.\* landing |
| tools: false/absent, remote workspace | no                                 | no           | no                                |

Without tools, the workflow prompt (sessions, worktrees, Workboard, docs path) and message_parent/cake guidance are omitted because the agent cannot call them. A local tool-less agent may still read skill paths with its own file tools. A remote workspace (capabilities.remoteWorkspace, implied by supplying integration.workspace) omits host-local paths and host.workspace's local git status/diff. Session, personal and preset instructions are always kept. Tool-less workers report blockers in their final reply; delegations with inputRefs or messageRefs are rejected because only the cake tool can read them.

If the agent can call tools, declare tools: true and map request.host.tools to its own function schema using each name, description and parameters. Dispatch a validated call to that exact tool's `call(input, { callId, signal })`, where callId is the id of the row showing the call, and return its `content` (text and images) under the matching call ID. That is what puts questions, visuals and widgets on the row; see [interactive](interactive.md). `execute(input, signal)` returns data only, for agents that cannot take images or name their rows. Use only this session's tools, handle an absent tool list, propagate errors/cancellation, and respect human confirmations. Don't expose a localhost bridge. A cloud agent needs a supported callback or tool-result API, not credentials to Cake.

[scripted.ts](scripted.ts) shows the scoped cake tool. Its "Delegate to Pi" branch requires a configured Local Pi preset and starts real work; don't use it as an offline test. Verify one authorized child and exactly one returned result, including after reconnect. Use host.workspace where supplied for local status/diff; supply integration.workspace only for genuine alternate workspace services.

Use `request.host.input` (`frame`, `wrapContext`, `unwrap`, `isCrossSession`) to separate Cake's reminders and non-image attachments into a `<cake_context>` block ahead of the user's words and strip it cleanly when reading saved transcripts back.
