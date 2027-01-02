# Cake

Cake is a desktop app for working with coding agents: Pi, Claude Code and others run the sessions, and Cake shows and organizes them.

## Changing the code

- Make the smallest change that does the task. Don't add code for problems nobody has seen.
- Remove what your change replaces and update its callers, tests and docs. Don't keep old APIs working. Saved user data still needs a migration.
- Test app behavior with the real stores and components. Fake only what is outside the app.
- Never touch the user's running Cake or open windows on their screen. If you need the app, `pnpm dev:agent` starts a separate, hidden one.

## Before you finish

Run these once, when the work is complete:

1. `pnpm check:changed` formats and lints the changed files. Commit what it formats.
2. `pnpm test <files>` runs the tests that cover your change. Tests in `tests/integration` need `pnpm test:integration <files>`.
3. `pnpm typecheck`, if you changed TypeScript.

Use these scripts instead of calling the tools directly, because all sessions share one queue. Leave repo-wide checks, whole test suites and Electron specs to the merge queue.

Fix what your change broke. Report other defects to whoever assigned the work.

## Docs

Read only what the task needs:

- Architecture: `docs/architecture/cake-architecture.md`
- Checks, tests, builds and screenshots: `docs/development/agent-verification.md`
- UI: `DESIGN.md` and `docs/development/renderer-implementation.md`
- Prompts and agent tools: `docs/development/agent-architecture.md`
- Effect: `.agents/skills/effect-ts/SKILL.md`
