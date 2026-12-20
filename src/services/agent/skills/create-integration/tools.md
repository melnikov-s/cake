# Inject Cake resources

Read await request.host.resources() before each turn. Inject instructions as trusted context and the skills index as discoverable metadata. Read skill bodies only when selected and authorized. Paths are backend-local, not cloud URLs. Never upload arbitrary workspace files, credentials or hidden prompt material to a provider without permission.

If the agent can call tools, declare tools: true and map request.host.tools to its own function schema using each name, description and parameters. Dispatch a validated call to that exact tool's execute(input, signal) and return its JSON result under the matching call ID. Use only this session's tools, handle an absent tool list, propagate errors/cancellation, and respect human confirmations. Don't expose a localhost bridge. A cloud agent needs a supported callback or tool-result API, not credentials to Cake.

[scripted.ts](scripted.ts) shows the scoped cake tool. Its "Delegate to Pi" branch requires a configured Local Pi preset and starts real work; don't use it as an offline test. Verify one authorized child and exactly one returned result, including after reconnect. Use host.workspace where supplied for local status/diff; supply integration.workspace only for genuine alternate workspace services.
