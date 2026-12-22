# Map an SDK or hosted agent

Start with `CakeIntegration.open(request)` returning a session with `snapshot`, `submit`, `stop` and `close`. If the provider allocates a handle, implement `create({sessionId, workingDirectory, model})` separately; return its stable nonempty reference. Otherwise Cake uses its ID. Open the requested reference exactly, never silently create a replacement. Dispose per-session listeners in `close`; release shared clients in `dispose`.

For a private SDK, keep client construction lazy and map SDK objects to plain JSON. For a hosted agent use its authenticated session endpoint and stream or poll only the opened reference. Restrict destinations and send only approved input. Don't launch a Cake server. Avoid module-relative asset reads, native addons and dynamic requires in a single-file install.

Reject unsupported delivery modes before side effects. Resolve submit on durable acceptance; if a vendor call resolves only on completion, use its acceptance callback or a durable native outbox. Emit ordered snapshot events, then one settled event with the original turnId, outcome complete/failed/aborted, result text on success or safe message on error. Stop must cancel the actual work and fence late callbacks. Close detaches; it is not a substitute for stop.

Declare an `icon` so users can tell your sessions from others at a glance: one of the `IntegrationIconName` values, such as `icon: "waves"`, or `{ mimeType, data }` with a small base64 PNG, JPEG, GIF or WebP. SVG and URLs are not accepted. The user can choose a different one in Settings, and that choice wins. Without an icon Cake shows a plug; an unusable one is ignored and Settings says why.

Advertise only supported capabilities. Pair configure with configure(model), attachments with verified input mapping (images also need the active model's `input` to include `"image"`, see [models](models.md)), and fork with native branching. Treat explicit unsupported operations as errors. Use [typed rich messages](rich.md) for visible activity. Neither extensions nor invoke is required for rendering.

Declare `remoteWorkspace: true` when the agent works in a cloud or remote workspace rather than the backend's local checkout. Implementing `workspace()` implies it. Remote sessions still belong to a Project for organization, but Cake creates no local worktree (`sessions.create` with `worktreeName` is rejected), passes no host-local paths (see [tools](tools.md)), and replaces the local branch, changes, Terminal and VS Code controls with a read-only `Cloud workspace · <name>` badge.
