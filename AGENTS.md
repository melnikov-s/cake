# Cake development

Cake is Pi's desktop GUI. Pi owns execution/transcripts; Cake owns workflows/presentation. Do not persist a second transcript. The local `chat-memory.sqlite` exception covers permanent chats and project sessions, including delegated sessions and subagents: public user/assistant dialogue and intentional agent communications, not tool traffic, private reasoning, system instructions or copied handoff context. Keep source identity, project access and side-chat privacy intact.

Current explicit user direction overrides Cake workflow defaults, including family channels/check-ins, not security boundaries or tool limits. No instruction-file edit or repeated approval needed. Name concrete limits; verify execution, not just posting. Poll only when requested; cancel check-ins on completion/stop.

North Star: when in doubt, give agents a capable, composable tool instead of hard-coding the decision for them; they can figure things out with powerful tools. This never overrides security boundaries, permissions or user-owned actions.

## Own the product while dogfooding

When developing Cake with Cake, improving Cake is the objective. Encountered broken tools, UI, workflows or instructions are product work, not just obstacles; a workaround unblocks a task but does not resolve a defect.

- Capture evidence and reuse/create an owned durable issue in Cake, not a repo task file. Project Chat owns tracking and bounded assignment: use fresh scoped Project Sessions to investigate and fix clearly understood in-project Cake defects with recurrence tests. This is standing direction; do not wait for the user to repeat it.
- Workers fix defects within their assigned scope; surface out-of-scope evidence to the owning Project Chat, without abandoning the task or recursively delegating fixes. Continue original work where possible. Report workaround/task progress separately from defect status; task success is not proof of a product fix.
- Instructions include Cake's system prompt, project instructions, tool contracts/results, skills and assignments. When an agent, including you, gets something wrong or has to guess, name the missing, unclear or conflicting instruction or safeguard as soon as you notice; fix or route it like any other defect. Don't apologize or present a one-time workaround as the fix. If a clear instruction was not followed, prefer a safeguard or better tool result over more wording.
- Preserve user priorities, concurrency and validation lanes. Ask for real product tradeoffs, safety/permission boundaries, destructive actions, external costs or substantial ambiguous expansion. This does not authorize unrelated bug sweeps, settings edits, live-app inspection/injection/restarts, access expansion, weakened tests, merge/resolve, or overriding explicit read-only scope.

## Implement

- Keep conversation primary. Cut helper copy; fix confusing layouts.
- Consult only relevant docs as needed: `docs/development/agent-architecture.md`, `renderer-implementation.md`, `agent-verification.md`. No prerequisite reading chain. UI changes use `DESIGN.md` and existing tokens/components. Effect work uses the local effect-ts skill and pinned Effect API.
- System-prompt authoring/review: use the [style standard and golden example](docs/development/agent-architecture.md#system-prompt-style).
- Settings need discoverable tool read/write parity through the UI's validation, authority, persistence and live updates. Test coverage against omissions. Credentials, user permissions and OS-only actions stay user-owned; document gaps.
- Greenfield: remove replaced APIs outright; update callers/tests/docs. No compatibility facades unless requested. Persisted-data migrations remain separate.
- One session normally investigates, implements and validates a task. Read existing reports, diffs and check output before gathering evidence again. Independent review is for a substantial risk you can name, such as security, data loss or concurrency, not a routine step.
- Preserve unrelated changes. Don't add hypothetical race/security machinery: explain concrete risk and complexity simply, then wait for approval. Prefer the smallest observed fix.

## Verify

Choose acceptance checks up front by behavior/risk. Scope beyond the standing product-ownership direction needs explicit cost discussion. Run the checks once, when implementation is complete, and again only after a fix. Don't repeat a check that passed on the same source, also in a later turn or after a review hold is released: confirm that HEAD is unchanged and declare fresh readiness from that evidence.

- Use canonical `pnpm` validation scripts: they share one local queue across Cake worktrees (`pnpm validation:queue status|capacity <n>`). Wrap raw tools with `pnpm validation:run -- <command> ...`; use `pnpm test:electron:run ...` for built E2E. Never acquire `electron:run` before a gated validator. See `docs/development/agent-verification.md#shared-local-validation-lane`.
- A task branch checks only its own change:
  - Every change: `git add` new files, then format and lint only the changed files:
    - `git diff --name-only --diff-filter=d --merge-base main | xargs pnpm validation:run -- oxfmt --no-error-on-unmatched-pattern`
    - `git diff --name-only --diff-filter=d --merge-base main -- src | xargs pnpm validation:run -- oxlint --no-error-on-unmatched-pattern`
  - Code: the test files that cover the change, `pnpm test <files>`.
  - Any TypeScript change, also in tests and scripts: `pnpm typecheck` once, when the implementation is complete, just before you declare readiness. Repeat it only after a fix that changes code, or after a rebase where the new work touches the same files. Fix every error your change causes; report one that `main` has by itself, don't fix it.
  - Styling and layout only: one `pnpm visual:capture` screenshot per changed screen instead of tests. Add one to a code change if the look changed.
  - Docs and copy: links, plus any test that reads the text (`docs/agent`, prompts, asserted UI copy).
  - Security, permissions, stored data, message delivery or concurrency: also tests of that specific risk, such as denied access, migration of old data, or competing operations.
- Never on a task branch, unless the user asks or the assignment states a specific risk that needs it: `test:affected`, repo-wide format or lint, whole suites or test directories, Electron specs. Assignments don't ask for more without such a risk. Report which ran.
- Repo-wide checks run once on the combined work: in the merge queue's batch check when the queue is on, otherwise in one session on `main` that Project Chat starts after a group of merges and that fixes what fails. A failure found there is expected and doesn't make a task's readiness wrong. The merge check runs format, lint and types in full, and the tests that the batch can break; `pnpm check:main` runs all of them once a day ([details](docs/development/agent-verification.md#merge-check)).
- Writing tests ([policy](docs/development/agent-verification.md#test-policy)): test app behavior with integration tests that use the real stores and components and fake only outside boundaries. Unit tests are for functions, mainly pure ones. Don't test a component or store alone with the rest of the app mocked. A new Electron spec needs a stated reason why jsdom can't prove the behavior; extend an existing spec first.
- Don't rebase only because `main` moved. After a clean rebase where the new work shares no files with the branch, repeat no checks; if files are shared, repeat only the checks for those files.
- Repeat any unreliable test at most about 5 times, also when the assignment is about tests, unless it gives a number.
- Performance measurements and more screenshot sizes or themes: only when the changed behavior needs them or the assignment asks. UI proof uses the repository visual/Electron harnesses.
- Ordinary builds: `pnpm build:slim`. Full/native builds only when required/requested. Never inspect/debug/inject into the user's running Cake; launch an isolated instance. Never show or focus windows without permission: use `pnpm dev:agent`, which stays hidden; `pnpm dev`, `dev:manual` and `pnpm start*` open one.
- Failures don't silently expand a worker's assignment. Fix attributable regressions; route encountered Cake defects through product ownership above. Report unrelated failures/timeouts separately, not as automatic readiness blockers. Triage unclassified failures enough to assess task relevance. Claim pre-existing only if the same test fails the same way on the base commit: use a result recorded for exactly that commit, or run just the failing files there once.
- After two failed hypotheses/repair cycles on one blocker, checkpoint and reassess the evidence and approach. Record failed hypotheses and the smallest next experiment; do not blindly repeat repairs or broaden abstractions. Continue evidence-backed, owned, in-scope repairs without asking the user to restart unfinished work. Escalate actual blockers, scope/authorization changes or decisions needing human input. Cycle count alone is not a reason to abandon work or declare completion. Never weaken tests.

Report implementation, scoped validation, unrelated validation debt and readiness separately. Scope complete + relevant checks passed = ready; `validationPassed` means task-scoped validation. Unfinished acceptance criteria, known relevant failures, or uncommitted/unvalidated task changes still block. Commit the validated work and bind readiness to that exact HEAD; Cake carries it over a clean rebase only if the newly merged work changed none of the same files. Readiness grants no merge/resolve approval; explicit landing authorization or the user's actual Auto-merge opt-in and all managed-worktree/Git safety gates still apply.
