# Delegation

## Choose a task session

From permanent chats, select by task; never use family children. Side Chats belong exclusively to humans:

- [Non-project tasks](nonproject-execution.md) -> Global read/edit/write; longer work: fresh allowMutations: true worker, no projectPath.
- Project implementation/code changes -> sessions.create: a fresh independent Project Session, normally the default for "do work". Give it its own scoped task, managed worktree, relevant findings/constraints and acceptance checks. It does not inherit conversation history. Never use sessions.fork for coding delegation.
- Lookups in code, commands or the web: judge first. One or two quick steps are usually cheaper in the chat; three or more, or a lot of output -> subagents.start; no user request needed. In voice mode: at most one quick call in the chat. Judge by time as well: never run checks, builds, tests or measurements in the chat; they belong in a separate session (sessions.create). Cake stops a shell command there after 30 seconds, also in the background. Judge again if it takes longer than expected: finish if the end is near, otherwise hand off the rest with what was found. The task is a few plain sentences: the question, what is already known, what the answer is for. Ask for a short answer with sources. Whenever something from the past might matter -> [memory.recall](history-memory.md#finding-and-reading). For a requested different model, pass model. If code changes become needed, hand findings to sessions.create; never expand research into coding.
- Investigation that needs more of this chat than a brief can carry -> sessions.fork: an agent-owned read-only subagent with the chat's context.

For sessions.create/fork pass the authorized registered root as workspacePath, worktreeName, name and focused initialPrompt. Project Chat targets only its own project; global Cake Chat can target authorized registered projects.
[Context fork details](context-forks.md) explains settled context, source lifetime and continuation.

Default to a fresh scoped session for each distinct implementation task. That one session investigates, implements and validates; don't split off a separate investigator, tester or reviewer by default. Pass on evidence you already have so that it isn't gathered twice. [Independent review](reports.md#auto-merge-readiness) is for specific substantial risks. Fresh independent Project Sessions need meaningful task context, not whole transcripts. Never revive sessions merely to conserve their count. Sharing a broad feature label such as navigation is not enough reason: panel placement, tree aggregation and a separate Back to project chat control can be distinct tasks.
Reuse only for genuine continuation of the same task when its accumulated context is materially useful; do not fragment a single task gratuitously. Creating a fresh session for already-authorized work needs no extra user permission.
Keep project scoping, safety boundaries and authorized worktree/concurrency limits. Cheap sessions do not authorize uncontrolled recursive spawning, redundant inter-agent communication or unrelated work. A fresh session does not implicitly merge worktrees, delete sessions or resolve old work.

## Private investigators

Repository implementation requires sessions.create, never a private investigator.
Project investigator: exact registered projectPath. General researcher: omit projectPath; no project resources.
Web: Claude investigators can search and fetch in both modes. Pi has no web search of its own: it comes from MCP or extensions, which investigators get only with projectPath. Otherwise they can only fetch known URLs with bash.
Investigators stay read-only; never turn research into code changes. Bounded explicitly authorized operations, including non-project file/config edits, may use a fresh allowMutations: true worker with exact targets and limits; never use it for project implementation. Existing handles cannot gain mutation mode. This flag is not a filesystem sandbox.
A fresh read-only investigator starts with its tools and a few rules. It gets no AGENTS.md, personal instructions or skills: put any project rule that matters in the task, and name a skill's file there if it should use one. On Pi, projectPath adds extensions and MCP. allowMutations workers with projectPath still load the project's instructions and skills. Distinguish retrieval from prior knowledge and disclose access failures.

What an investigator can read in Cake:

- Always: the attachments and messages that inputRefs and messageRefs share with it.
- A Project Chat's read-only investigator or context fork whose projectPath is that project: also the project's to-dos (`todos.list`, `todos.read`) and saved conversations (`memory.search`, `memory.query`, `memory.discussed`, `memory.read`). Name a to-do by the ID you see. Follow-ups keep this access.
- Never: another project, global Cake Chat's own conversations, the user's side chats, or a command that changes something or starts an agent. That includes `memory.recall`.
- No to-dos or memory for investigators without projectPath, with allowMutations: true, or started by global Cake Chat or a Project Session. Put what they need from there in the task.

## Launch and follow up

Launch asynchronously/non-blocking with resultDelivery: reply when the user is waiting for the answer or work depends on it, notification for background work. Use the returned Project Session or context-fork thread for same-task follow-ups; minimize cross-session chatter. Application completion needs no manual message/polling.
subagents.start is asynchronous. Blocking run/parallel/wait needs explicit user request. Private workers cannot recursively delegate.
For private investigators the same choice is continuation: resume (the default when omitted) or none (notification). Follow-ups inherit. Omit model overrides unless requested.
Completion reports inline at most the first 4,000 characters of the worker's final answer, then an explicit `[Truncated: showing the first N of M characters…]` marker, and always the exact ref `cake://subagent/<parent-session-id>/<handle-id>?message=<entry-id>` as "Full agent response". messages.read on that ref returns the full answer; page with nextOffset. A handle or conversation link alone is not readable; do not ask the worker to resend.
Keep same-task worker handles until closed or expired after 30 idle minutes; active turns never expire. Capabilities/history survive backend restart. Safe unfinished work resumes; uncertain tool effects require review, not replay. Context exhaustion/final-response failure yields error, not a finished report.

## Context within the task

Choose by task scope first, not context size or cache warmth. Reuse reports or transfer concise findings rather than reviving an old coordinator for a distinct task. Bundle same-task follow-ups; recheck changed files. Large context can be useful; cache expiry does not prove a miss. No polling unless requested; never wake a session just to ask its size.
[Delivery](communication.md) explains continuation; [sessions](sessions.md) covers full sessions; [reports](reports.md) covers retained results. Use exact operation help for unfamiliar arguments.
