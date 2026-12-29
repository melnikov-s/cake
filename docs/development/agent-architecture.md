## What Cake is

Cake is Pi expressed as a desktop GUI. Pi remains the coding-agent engine; Cake
does not reimplement its agent loop, providers, tools, extensions, skills,
compaction, or session format. Cake makes Pi's work navigable across projects
and sessions and uses the web platform for interactions that a terminal cannot
express well: rich transcripts, diffs, artifacts, forms, diagrams, and media.

Cake is also a layer above any one Pi Session. It presents the user's
collection of Projects and Cake Sessions, lets them move among and compare
those sessions, and provides application-level workflows such as Cake Chat. A
Cake Chat Session is a Pi-backed meta-session for reasoning about and navigating
Cake as a whole; it is not a replacement transcript authority for Project
Sessions.

The conversation remains primary. Rich surfaces should appear because they help
the current work, not because Cake is trying to become a general-purpose IDE.

See `docs/architecture/cake-architecture.md` for the process, authority, trust,
state, and development boundaries behind these principles. The documentation map
in `docs/architecture/README.md` distinguishes maintained contracts from task-specific
artifacts and explains their documentation responsibilities.

## Architecture and library guidance

Consult documentation proportionally while investigating and implementing; do
not treat exhaustive reading as a prerequisite to making the first focused
code change.

- For architecture or feature-ownership changes, consult the relevant sections
  of `docs/architecture/cake-architecture.md`,
  `docs/architecture/cake-vocabulary.md`, and
  `docs/architecture/effect-architecture.md` before finalizing the design.
- For renderer-state or chat changes, read the authoritative
  [renderer state ownership](../architecture/cake-architecture.md#renderer-state-ownership)
  and [conversation invariants](../architecture/cake-architecture.md#conversation-invariants).
  Inspect the existing Models/Stores and relevant r-state-tree `README.md`, skill,
  or API references. Keep these contracts in the architecture doc, not duplicated here.
- For Effect code, use `.agents/skills/effect-ts/SKILL.md`, the installed
  `node_modules/effect/AGENTS.md`, and their relevant linked references as
  targeted guidance. Cake architecture decides ownership and process boundaries;
  the installed Effect package is the API authority; the local skill defines
  Cake's Effect coding conventions within those boundaries.
- When guides do not answer a particular Effect API question, inspect the pinned
  implementation in `node_modules/effect/src`.

## System-prompt style

Use the [approved core-workflow preview](cake://session/project-chat%3Ab8b476e4e1a070acad3fc4d543ea5c22e0098187c34347f866cefbf715743f2b?message=41127)
as the golden style example when authoring or reviewing system prompts. It is a
preview, not evidence that its operations or behavior have shipped; current
registered contracts remain authoritative. Apply the style, not a frozen copy of
its APIs.

Review criteria:

- Put the role, essential rules, and everyday controls first. Routine work should
  not require discovery calls to learn basic calling contracts.
- Make instructions obvious, terse, and directly actionable: say what to do, when,
  and with which operation. Prefer short, task-named sections to explanatory prose.
- Show concrete common calls: exact operation names, required arguments, common
  optional arguments, and consequential defaults. Derive signatures from registered
  tool contracts rather than maintaining independent schemas; keep full schemas
  behind help.
- Retain critical semantics and security boundaries even when shortening: authority,
  permissions, identifier/revision handling, lifecycle distinctions, and verification
  of outcomes. Accepted delivery, reported completion, and verified success are
  different facts.
- Treat tokens as a cost. Remove fluff, repetition, redundant examples, and helper
  copy that does not change an action or decision. Brevity must not erase a necessary
  contract or safety rule.
- Progressively disclose specialist capabilities, advanced options, and uncertain
  contracts through focused help. Do not hide ordinary coordination behind repeated
  discovery or make exhaustive documentation reading a prerequisite.

Minimal verbatim excerpt from the approved preview:

```text
REPORTS
messages.read {ref, offset?, maxChars?}
Known report reference: read it directly.
Continue with nextOffset when necessary.
Link the exact original as "Full agent response".
Verify evidence before claiming success.

DISCOVERY
Use <operation>.help only for unfamiliar operations, omitted advanced
options, or contract errors. Keep specialist tools progressively disclosed.
```

For each review, check that an author can identify the next common action and
construct its call from the prompt alone, while still knowing what requires help,
authorization, or outcome verification. Use the full preview for the broader
workflow example; do not copy its entire reference into unrelated prompts.

## Cake-development instruction delivery

The root [`AGENTS.md`](../../AGENTS.md#own-the-product-while-dogfooding) is the
versioned source of Cake's standing dogfooding/product-ownership direction.
Regular Project Sessions load applicable instruction files from their checkout.
Context forks that could not copy their parent's session load them afresh, and so do
project workers with `allowMutations`; inherited conversation history is not current
instruction authority. A fresh read-only subagent gets none of them: see
[what a read-only subagent starts with](#what-a-read-only-subagent-starts-with). Existing
worktrees need the updated file before newly loaded prompts can include it.

Permanent Project Chat is not told to follow `AGENTS.md`. `src/layers/PermanentChats.ts`
composes everything Cake tells its session, including the registered project's
**Project Chat instructions** setting, once when the session starts. Changing the setting
therefore takes effect with the chat's next session.

To cover Cake's permanent Project Chat without changing other projects, a user
must append the **Own the product while dogfooding** section from `AGENTS.md` to
Cake's project settings → **Project Chat instructions**, preserving existing text.
Do not put it in shared **Application → Cake Chat** instructions or other projects.
That setting is a separate persisted copy, not an automatic file include. This
repository change leaves settings untouched. No Cake-development authority belongs in
the shared prompts of subagents.

The instruction-loading integration tests verify outbound prompt delivery for
fresh Project Sessions and context forks without history,
and absence in unrelated projects. They also cover the permanent-chat file-loading
gap. Delivered instructions are not a guarantee of model compliance.

## What a read-only subagent starts with

A permanent chat starts one with `subagents.start` for each lookup it hands off, so every
token here is paid for each time. `subagentExecution.ts` gives it only what it needs to
answer and report back:

| It gets                                                | Task that fails without it                                             |
| ------------------------------------------------------ | ---------------------------------------------------------------------- |
| `read-only-subagent.md`, its whole system prompt       | Any: how to answer, what not to change or send out, how to ask         |
| Shell and file reading                                 | Any question about code, Git history, a log or a screenshot            |
| `message_parent`                                       | One with a question that only the parent can answer                    |
| Web search and fetch, on Claude Code loaded on demand  | "What does the current version of this library do?"                    |
| MCP servers, called through `ToolSearch` or `codemode` | One about something only a server can see. Pi needs a project for them |
| `cake`, once something was shared for it to read       | "Compare the attached log with the code"                               |
| `cake` with to-do and memory reads, in a Project Chat  | "Which open to-dos are already done in the code?"                      |

It gets no `AGENTS.md`, `CLAUDE.md`, personal instructions, skills, editing tools or
Cake workflow. The parent puts what matters in the task. An integration is told with
`OpenSessionRequest.minimalContext`; Pi goes by `isolatedSystemPrompt`. Before you add
something, name the task that fails without it. Tests in
`cake-session-runtime-characterization.test.ts` and `claude-session.test.ts` fail when
Cake's part grows well past its size.

The to-do and memory reads are a control of their own, `subagentProjectReads.ts`, made for one
project and without any function that writes. The worker finds the commands through `cake` help,
so only one sentence of its prompt is about them. Its Project Chat has to be the chat of that
project: a chat can read other projects' memory by name, but its workers can't.

Context forks, `allowMutations` workers and the subagents of Project Sessions start with
what they had before. A Project Chat's context forks can also read its to-dos and memory.

## Personal instruction scopes

Settings → Prompts separates universal Global instructions from permanent-chat,
User-session and Delegated-session instructions. A permanent chat reads Global guidance when
it starts a session. It is read at each turn for normal sessions, automation runs and
private subagents, except [read-only ones that start fresh](#what-a-read-only-subagent-starts-with). Normal sessions select scope from persisted
`SessionPurpose`, not parentage; takeover selects User-session guidance on the next
turn. Private subagents that read any select Delegated-session guidance, including context
forks without history. Automations receive global guidance plus their own role-specific instructions, not normal-session guidance. Utility completions
such as titles, summaries and classifiers are not conversational sessions.

Permanent-chat instructions reuse `cakeChatPreferences.instructions` and the existing
`settings.cake-chat.*` controls without copying or moving saved text. They apply to
Global Cake Chat, permanent Project Chats and their side chats. Normal Project Session side chats select User-session guidance, even
when branching delegated work. Global and project-specific settings remain in
their existing fields; new user/delegated fields decode to empty for old documents.
No live-settings rewrite is needed. Project Chat guidance and coding-project
guidance retain their distinct existing routing.

## Core ownership rules

- Pi, or another integration, owns agent sessions, transcript history, model/provider
  state, and execution. Permanent chats run on such sessions, one after another.
- Cake owns the desktop application model, project/session navigation, renderer
  projections, window and workflow state, artifacts, reviews, and other
  GUI-specific persistence. Never create a second Cake-owned copy of
  a transcript. The one exception is [local dialogue memory](../architecture/cake-storage.md#permanent-chat-memory)
  for permanent chats, project sessions and their workers. Keep public dialogue and intentional
  agent communications, never tools, reasoning, system messages or copied handoff context.
- `src/services/pi` is the Pi Service boundary. Other Cake modules use
  Cake-owned values and domain operations rather than raw SDK objects.
- The shared backend owns Pi runtimes, filesystem access, and persistence.
  Electron main hosts it locally and adds native capabilities; remote Electron
  does not acquire a shadow backend. Preload exposes one narrow validated bridge.
  The sandboxed renderer owns React presentation and window-scoped Stores; it has
  no Node globals or raw Electron IPC.
- Services never import Cake domain, composition, or renderer modules, even for types.
  Backend and renderer implementations never import one another. Shared schemas,
  errors, values, and pure codecs consumed across layers belong in feature-named
  `src/contracts/` modules, not IPC infrastructure, implementation files, or
  forwarding facades. These directions remain architecture requirements reviewed in code;
  see `docs/architecture/effect-architecture.md` for the matrix. ESLint-only
  enforcement was removed with the migration to Oxlint.
- Cross-process data is untrusted until parsed by the shared runtime schemas.
- A Cake Chat Session is an application-level Cake Session backed by Pi. Keep
  it separate from Project Session lists and use curated Cake control intents
  for application navigation and coordination.
- Artifact content remains validated and views sandboxed. Explicit backend artifact
  logic is trusted for host functionality through canonical Cake commands; independent
  runtime lifetime is separate from disposable views and from Pi sessions. See the
  [artifact protocol](../architecture/s4-artifact-protocol.md).
