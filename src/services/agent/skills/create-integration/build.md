# Build and validate without Cake

Use a private, disposable workspace, Node 24, and reviewed local dependencies. Copy integration-sdk.ts beside your entry and use only type imports from "./integration-sdk". Cake does not install packages. If tools are missing, ask before installing TypeScript, @types/node and esbuild in the authoring workspace. Use your package manager's locked local binaries (shown for a POSIX shell).

```sh
./node_modules/.bin/tsc --noEmit --strict --skipLibCheck --target es2022 --module esnext --moduleResolution bundler --types node agent.ts
./node_modules/.bin/esbuild agent.ts --bundle --platform=node --format=esm --target=node22 --outfile=agent-bundle.ts
node check.mjs agent-bundle.ts
```

The output is ESM with a .ts suffix. Bundle vendor packages and local helpers; only node: imports may remain at runtime. Avoid external package imports, dynamic require, native binaries, sibling assets, import.meta.url file lookups and top-level network calls. A standalone TypeScript entry with only node: and erased type imports needs no bundling. Cake transforms TypeScript to ESM and loads it from a data URL, not the original project. A Node-only check cannot prove Cake compatibility.

check.mjs with a path executes that **trusted** bundle in the current process, checks the export and prints its digest. It does not open the service. It accepts plain ESM or erasable TypeScript. Adapt the offline exercise in [check.mjs](check.mjs) to your agent using a fake host and private SDK test double. Exercise the actual output from a directory without the source tree; verify event order, deduplication, cancellation, restored history and failures. Do not ship the mock SDK, tests or secrets. Review the final file, record its absolute backend path and SHA-256, and repeat validation after any change.
