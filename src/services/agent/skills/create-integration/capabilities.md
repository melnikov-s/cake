# Map an SDK or hosted agent

Start with `CakeIntegration.open(request)` returning a session with `snapshot`, `submit`, `stop` and `close`. If the provider allocates a handle, implement `create({sessionId, workingDirectory, model})` separately; return its stable nonempty reference. Otherwise Cake uses its ID. Open the requested reference exactly, never silently create a replacement. Dispose per-session listeners in `close`; release shared clients in `dispose`.

For a private SDK, keep client construction lazy and map SDK objects to plain JSON. For a hosted agent use its authenticated session endpoint and stream or poll only the opened reference. Restrict destinations and send only approved input. Don't launch a Cake server. Avoid module-relative asset reads, native addons and dynamic requires in a single-file install.

Reject unsupported delivery modes before side effects. Resolve submit on durable acceptance; if a vendor call resolves only on completion, use its acceptance callback or a durable native outbox. Emit ordered snapshot events, then one settled event with the original turnId, outcome complete/failed/aborted, result text on success or safe message on error. Stop must cancel the actual work and fence late callbacks. Close detaches; it is not a substitute for stop.

Advertise only supported capabilities. Pair configure with configure(model), attachments with verified input mapping (images also need the active model's `input` to include `"image"`, see [models](models.md)), and fork with native branching. Treat explicit unsupported operations as errors. Use [typed rich messages](rich.md) for visible activity. Neither extensions nor invoke is required for rendering.
