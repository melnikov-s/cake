# Cake development

Cake is Pi's desktop GUI. Pi owns execution/transcripts; Cake owns workflows/presentation. Never persist a second transcript, except the dialogue of permanent chats, with what their agents and others said to each other, in `chat-memory.sqlite`.

Current explicit user direction overrides Cake workflow defaults, including family channels/check-ins, not security boundaries or tool limits. No instruction-file edit or repeated approval needed. Name concrete limits; verify execution, not just posting. Poll only when requested; cancel check-ins on completion/stop.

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
- Preserve unrelated changes. Don't add hypothetical race/security machinery: explain concrete risk and complexity simply, then wait for approval. Prefer the smallest observed fix.

## Verify

Choose acceptance checks up front by behavior/risk. Scope beyond the standing product-ownership direction needs explicit cost discussion. Defer validation (tests, typechecks, lint, builds) until implementation is complete; run required checks together at the end, not after each edit.

- Use canonical `pnpm` validation scripts: they share one local lane across Cake worktrees. `pnpm validation:queue status|capacity <n>` inspects/tunes admission. Wrap raw tools with `pnpm validation:run -- <command> ...` (including focused Oxfmt); use `pnpm test:electron:run ...` for built E2E. Never acquire `electron:run` before a gated validator. See `docs/development/agent-verification.md#shared-local-validation-lane`.
- Oxfmt changed files; `pnpm format:check`. Source: `pnpm lint:oxlint`, focused tests; prefer final `pnpm lint`.
- Behavior/state/contract/config changes: choose relevant checks by changed behavior/risk; use `pnpm typecheck` and broader `pnpm test` when warranted, not as unconditional merge gates. Batch warranted broad checks once; rerun only if invalidated.
- Copy/layout-only: focused checks, no full suite. Search tests for changed text and run matches. UI proof uses repository visual/Electron harnesses; focus/selection requires isolated Electron. Docs-only: formatting/links.
- Ordinary builds: `pnpm build:slim`. Full/native builds only when required/requested. Never inspect/debug/inject into the user's running Cake; launch an isolated instance. Never focus test windows without permission.
- Failures don't silently expand a worker's assignment. Fix attributable regressions; route encountered Cake defects through product ownership above. Report unrelated failures/timeouts separately, not as automatic readiness blockers. Triage unclassified failures enough to assess task relevance; don't presume baseline debt. Claim pre-existing only after reproducing on named base commit/test.
- After two failed hypotheses/repair cycles on one blocker, checkpoint and reassess the evidence and approach. Record failed hypotheses and the smallest next experiment; do not blindly repeat repairs or broaden abstractions. Continue evidence-backed, owned, in-scope repairs without asking the user to restart unfinished work. Escalate actual blockers, scope/authorization changes or decisions needing human input. Cycle count alone is not a reason to abandon work or declare completion. Never weaken tests.

Report implementation, scoped validation, unrelated validation debt and readiness separately. Scope complete + relevant checks passed = ready; `validationPassed` means task-scoped validation, not a globally green repository or completed full suite. Unfinished acceptance criteria, known relevant failures, or uncommitted/unvalidated task changes still block. Commit the validated work and bind readiness to that exact HEAD. Readiness grants no merge/resolve approval; explicit landing authorization or the user's actual Auto-merge opt-in and all managed-worktree/Git safety gates still apply.
