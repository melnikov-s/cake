# Cake CLI

Open Cake normally. On macOS the installed app includes a CLI at
`/Applications/Cake.app/Contents/Resources/bin/cake` (adjust the path if you moved the app).
It uses the app's bundled Electron runtime, so you don't need Node, a separate service,
tokens, a grant, or any Cake environment variables. Cake does not add itself to `PATH`
or edit shell configuration. For a built checkout, use `./bin/cake`.

```sh
cli=/Applications/Cake.app/Contents/Resources/bin/cake
"$cli" instances
"$cli" tools
"$cli" call sessions.info.help
"$cli" call sessions.info '{"sessionId":"…"}'
printf '%s\n' '{"sessionId":"…"}' | "$cli" call sessions.history -
```

`tools` lists the live full-control Cake Chat registry, with input and any declared
output JSON Schemas. `call help`, `call <topic>`, `call <operation>.help`, and
`call <operation>.output-schema` are the existing Cake discovery commands. Calls return
one JSON object on stdout: `{ "ok": true, "command": "…", "result": … }` with the
canonical programmatic result (and `images` when applicable), or
`{ "ok": false, "code": "…", "error": "…" }` if the call could not run or settle.
A handler result with `result.ok: false` is preserved and also exits nonzero.
Use stdin for input you don't want to put in command history or arguments. If no result
was confirmed, inspect Cake state before retrying a mutation.

With one live instance, the CLI selects it automatically. If multiple profiles are
running, `instances` lists their profile paths, launch modes, and instance IDs. Pass
`--instance <id>` before `tools` or `call`. IDs change on restart. An absent explicit
selection never falls back to another instance. Release, debug, and built preview
launches all use the same discovery. A remote-connected desktop is listed for
selection but cannot proxy this local authority to a remote backend.

## Authority

A process running as the same OS user can reach the local Unix socket. No network
listener is involved. The endpoint and discovery paths live inside owner-only
(`0700`) directories in the system's sticky `/tmp`; the CLI verifies their ownership
and rejects links in the discovery subtree. Same-user programs are inside this
transport boundary. The server does not accept a caller identity, browser origin,
Session context, or claims of human approval. Activity history's **CLI tool calls**
records registered operation names, not inputs, outputs, caller claims, or errors.

The CLI uses the registry's operation schemas, aliases, deadlines, and result
handling. It executes backend operations that support an unaffiliated caller through
the existing handlers. For example, listing sessions, reading eligible session
history, and editing a global session label work. Package and automation inspection
still work, but the CLI cannot install or remove widget packages, change automation
rules, manage runs, or switch a session's model (which can restart a turn). Use Cake's
controls to change executable-resource settings such as native MCP, Pi resources, and
worktree hooks. A CLI input such as `userApproved: true` never substitutes for approval.
Project access, protected task-input checks, settings scope, and caller-required
checks still apply.

Discovery is not authority. Session-relative tools (including messaging, report
inboxes, delegation, artifact publication, and nested `sessions.cake` execution)
require the actual owning Session and its grants. Window and device controls require
a genuinely originating Cake window. Worktree landing requires its existing
approval context. Registering a project requires user-selected project access; the CLI
cannot grant it. Some catalog entries have no reviewed unaffiliated handler. They fail
rather than falling back to Cake Chat's authority. Commands exclusive to a Project
Session are not in the full Cake Chat registry; they require that Session's own live
registry and authority. Use the corresponding Cake UI or Session workflow for these
operations. The separate opt-in Local MCP endpoint is unchanged.
