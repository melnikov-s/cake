# Global artifact tools and backend runtimes

For independent executable logic, not ordinary widget rendering or chat output.

## Identity and retention

Use `artifacts.globals` for retained identities and `artifacts.viewing` for visible/active references in the correct window, including fullscreen. Do not assume the creator's artifact is what "this" means.
Inspect with `artifacts.inspect`, discover typed handlers with `artifacts.tools`, invoke `artifacts.call({lineageId,name,input})`. A call fails if checking its input or result against the tool's JSON Schema takes longer than a second. Handlers work with the view closed. `artifacts.tools` also lists `views`: open views with [tools of their own](widget-sdk.md#tools-of-an-open-view) for live state. A runtime tool wins over a view's tool of the same name unless the call names a `view`. Private saved-state replacement is not a semantic API.
`artifacts.set-global({lineageId,global:true})` retains any artifact kind independently of creator deletion. Global does not mean installed app: use Library, pinning and fullscreen.
`artifacts.delete` stops execution, removes schedules and deletes Cake-owned artifact data, not arbitrary outside files. Titles/descriptions are metadata.

## Attachment is the run gate

Backend logic runs only for a widget attached to a slot (`widgets.attach`, any target/slot including `tab`), and only at the revision that attachment shows: the instance's current revision. Unattached instances, older revisions and freshly published or instantiated widgets that are not attached never start a runtime, run a schedule or reach the Cake bridge; `artifacts.call`/`artifacts.runtime.start` fail with a "not attached" error. Detach and delete stop the old worker, without overlap; a handler that is still running gets 5 seconds to finish. A newer revision replaces the worker once its running handler returns. Schedule configuration of an unattached widget stays dormant until it is attached again. `artifacts.runtime.status` reports `attachedRevision` (`null` when unattached).

## Runtime and command bridge

`artifacts.runtime.publish` publishes trusted independent QuickJS backend logic and typed tools. Disposable views do not own its lifetime; persistence is artifact-scoped and backend-owned.
View and runtime run every command of global Cake Chat, plus filesystem, network, shell and `chat.prompt`. [Commands a widget can run](widget-sdk.md#commands-a-widget-can-run) covers identity, memory, sessions and what needs a chat.
Discover schemas with `artifacts.commands`. An agent's own `artifacts.command` keeps that agent's identity and limits, so it does not show what the widget itself reaches. Not every Pi tool is a Cake command.
A handler must not synchronously invoke/control/publish its own runtime: those calls reject before changes to avoid waiting on itself. Use an external caller for lifecycle control. Read-only discovery and other artifacts remain usable.
Historical views must not activate duplicate effects.

## Save data in a handler

The user, other devices and agents can save while a handler waits. Read at the start of every call, and save only what the handler changed:

```js
const state = await data.read();
const prs = await load(state.repo);
await data.update([{ op: "set", path: "/prs", value: prs }]);
```

- `data.update(edits, expectedVersion?, initialValue?)` resolves to `{version}`. Edits and conflicts are [those of a view](widget-authoring.md#save-only-what-changed): changes by others to other places stay. Before the first save the value is `null`; pass the object that the edits belong to as `initialValue`.
- `data.write(value, expectedVersion?)` replaces the whole value. It is refused if anyone else saved since the read.
- Both are based on what the backend logic last read or wrote, also in an earlier call. Without a new `data.read()`, every save after someone else's change can be refused. For a value kept across calls or tasks that run at once, use `data.snapshot()`, which resolves to `{version, value}`, and pass that `version`.
- A refused save changes nothing and throws with `error.conflict`: `{path, version}`, `path: null` for the whole value. Read again and compute the change again, a few times at most; never send the old value with the new version. Uncaught, it fails the call or scheduled run.

## Shell-backed integrations

`shell.run({command,cwd,timeoutSeconds?,env?})` runs backend shell syntax, with required absolute cwd and inherited environment plus overlays. It needs no session/view.
Results separate bounded stdout/stderr, exit status and timeout/truncation flags. Check them before success claims. GUI PATH may require explicit env.PATH or absolute executable paths.
Use a timeout for shell work inside admitted semantic handlers. Discover the actual bridge schema before implementing; do not assume a Pi bash tool contract.

## Durable schedules and lifecycle

`artifacts.schedules.configure/list/remove` uses the durable automation worker to invoke handlers without an LLM or conversation message. Overdue work of attached widgets catches up once after restart or re-attachment; backend-off means no execution.
A handler may take as long as it needs; there is no deadline. It delays only the other schedules of its own widget, which stay due. A schedule never overlaps itself: occurrences missed meanwhile become one run. `runningSince` on a schedule means that its handler has not returned yet. Detach, runtime pause/restart and delete stop a running handler after a 5-second grace period; its receipt is then `failed`.
Runtime pause stops logic and pauses background until explicit resume. Opening/start/restart does not silently resume schedules; tools remain discoverable.
Inspect runtime/schedule receipts, not configuration alone. Deterministic examples with fake network/chat do not demonstrate a live PR integration.
Exact operation help supplies schemas. Repository developers can consult docs/development/global-artifact-authoring.md for source/lifecycle/SDK/persistence/schedule examples; that repository path is not part of the installed guide bundle.
