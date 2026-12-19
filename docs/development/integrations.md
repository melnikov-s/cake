# Install a trusted integration

An integration runs inside the Cake backend, **not in a sandbox**. Review the code before approving it. It has the same file, network and credential access as the backend.

Write one standalone `.ts` module that default-exports a `CakeIntegration`. The [public SDK](../../src/integration-sdk.ts) is type-only. Use `import type { CakeIntegration } from "cake/integration-sdk"` where the Cake package is available, or copy that standalone contract into your project for local type checking. The packaged app includes `src/integration-sdk.ts`. Use `node:` specifiers for runtime imports; bundle other dependencies into your file before installing. Cake does not run package installers or resolve project-relative modules.

- Choose a permanent ID matching `[a-z][a-z0-9._-]{0,127}`. `pi` is reserved. Reusing an ID grants access to that integration's existing sessions.
- Export a static `id`, `name`, optional `capabilities` and an `open` method. Keep module initialization free of side effects: Cake loads descriptors on startup. Connect only on demand; never authenticate, fetch a catalog, read a transcript, or start a session at import time.
- Own the native transcript and treat `nativeRef` as the reference to it. Implement only supported optional capabilities. Close session resources in `close` and integration resources in `dispose`.

In Cake desktop, open **Settings → Integrations** and enter the absolute path on the backend, or ask an agent to invoke `settings.integrations.install` with `{ "path": "/absolute/path/to/example.ts" }`. Verify the path and SHA-256 fingerprint in the confirmation. No tool parameter can grant approval. Cake saves the approved source under Cake home in `state/integrations` and registers it immediately. Changes to the original file do not change what runs. On restart, only snapshots matching the separate records in `state/integration-approvals` load. Those approval records are trusted Cake state: this check does not defend against someone who can also rewrite the approvals or Cake itself.

Use `settings.integrations.list` to check the loaded descriptors and errors. To update, remove and reinstall using Settings or `settings.integrations.remove` with `{ "id": "example" }` followed by a new install. Removal requires a separate confirmation and retains session metadata. Sessions stay unavailable until the same ID is installed again. No rebuild or application restart is necessary.
