# Cake

Cake is a desktop app for working with coding agents: Pi, Claude Code and others run the sessions, and Cake shows and organizes them.

Never touch the user's running Cake or open windows on their screen. If you need the app, `pnpm dev:agent` starts a separate, hidden one.

Before you finish, run `pnpm check [test files]` and commit what it formats. It finds the tests you changed; name any others that cover your change.

Fix what your change broke. Report other defects to whoever assigned the work.

## Docs

Read only what the task needs:

- Architecture: `docs/architecture/cake-architecture.md`
- Checks, tests, builds and screenshots: `docs/development/agent-verification.md`
- UI: `DESIGN.md` and `docs/development/renderer-implementation.md`
- Prompts and agent tools: `docs/development/agent-architecture.md`
- Effect: `.agents/skills/effect-ts/SKILL.md`
