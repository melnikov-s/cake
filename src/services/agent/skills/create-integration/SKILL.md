---
name: create-integration
description: Build, test, install or update a Cake integration for a private SDK, local agent or cloud agent, including live tool activity and rich history.
---

# Create a Cake integration

Work in a separate authoring directory, not in Cake. Paths below are relative to this skill. Copy the files you need; Cake regenerates the originals. No Cake checkout, private imports, settings edits or app rebuild.

## Map the agent before coding

Ask which SDK/version or endpoint to use, where sessions live, how auth works, and which features matter. Read the vendor's actual types and examples. Identify native create/open, stable IDs, send acceptance versus completion, events, cancel, history and resume. Record missing features; don't invent methods. Use a local fake or test account first. Ask before contacting a paid service or transmitting private data.

## Implement the smallest useful session

Copy [integration-sdk.ts](integration-sdk.ts) and [minimal.ts](minimal.ts) side by side. Rename the example to `agent.ts`. Give it a permanent unique ID matching `^[a-z][a-z0-9._-]{0,127}$` except `pi`. Default-export a typed `CakeIntegration`. Keep imports and descriptors inert: Cake loads approved modules again at startup. Connect only on demand. The agent owns the transcript; Cake binds its session ID to your opaque native reference. Send `input.text` to the provider; show `input.displayText ?? input.text` in the transcript so Cake reminders stay out of the human row. Finish each accepted turn exactly once, including stop and failure.

For local state such as OIDC token caches, implement `initialize({ dataDir })`. Cake calls it after loading and before registering, on install, each start and each update. `dataDir` is a private (0700) backend directory, also passed as `dataDir` to `open` and `create`. It survives updates and removal. Throwing from `initialize` cancels the install or update.

Read only the relevant guides:

- [Capabilities](capabilities.md): required surface, delivery lifecycle, private SDK and cloud boundaries.
- [Models and authentication](models.md): presets, options, credentials, cancellation.
- [Native history and events](history.md): streaming, projection, reconnect and forks.
- [Rich messages](rich.md): live tools, reasoning, files, usage and errors, with [rich.ts](rich.ts).
- [Questions, visuals, widgets and slash commands](interactive.md): cards on tool rows, images to the model, suggestions.
- [Queue and steering](queue.md): owner operations and edits, with [queued.ts](queued.ts).
- [Sessions several people use](shared.md): who wrote what, and asking before a stop ends someone else's work.
- [Tools and resources](tools.md): inject instructions, scoped operations and workspace access.
- [Voices](voices.md): voices that Cake speaks with, also without an agent.
- [Image models](images.md): models that make images for any session, also without an agent.
- [Recovery](recovery.md): idempotency, receipts and restart, with [scripted.ts](scripted.ts).

## Test outside Cake

Copy this whole directory to an empty workspace to run `node check.mjs` on Node 24. It executes the four **bundled examples only** with temporary data. Adapt its assertions to your own agent; testing the examples does not validate your code. Write vendor-specific tests for duplicate IDs, connect errors, partial output, abort, close/reopen and every advertised optional capability.

Follow [Build and validate](build.md) for strict TypeScript, dependency bundling, and testing the exact single-file artifact in isolation. Review the code and dependencies before executing anything. Report what actually ran and what still requires credentials or a real backend.

## Install and verify

An approved module has **full backend privileges**, including files, credentials and network, now and on future starts. Show the user the reviewed artifact's absolute backend path, SHA-256, data destinations and permissions. Never grant approval or edit approval records. Search Settings for `integration` and choose **Installed integrations**, or use Cake tool `settings.integrations.install` with `{"path":"/absolute/path/to/agent-bundle.ts"}`. The user verifies the path and digest in Cake's confirmation. Check `settings.integrations.list` with `{}` for errors.

In a **new ordinary Project Session**, select the integration and its model or a preset for that integration. Plugin presets apply to ordinary sessions only. A bound session can change models only within its integration. Custom integrations are not available in Global Cake Chat or permanent Project Chats. Verify a distinctive reply, stop, reopen with the same history, and that unrelated sessions remain cold. Verify delegated results only when tools support them. Never claim installation from a standalone test.

## Update or roll back

Editing the source does not update Cake's approved copy. Retain the reviewed old artifact and check native data and `dataDir` compatibility. With user approval use **Update** in Settings or `settings.integrations.update` with `{"id":"your-id"}`; pass `"path"` if the artifact moved. The new file must export the same ID. The user confirms the path, the new SHA-256 and how many active sessions will reconnect. Cake initializes the new instance before swapping it in, so a failure leaves the old one running. Bound sessions stay available; live ones close on the old instance, which is then disposed, and reopen on the new one. Confirm earlier history and a new turn. Roll back by updating to the previous compatible artifact, never by switching the session to another integration.
