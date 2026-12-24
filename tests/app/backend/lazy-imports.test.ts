import { spawnSync } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { serverBuildOptions } from "../../../scripts/build-server.mjs";

it("real module loading and listener acquisition follow demand, including cold first-use cost", async () => {
  const root = resolve(import.meta.dirname, "../../..");
  const directory = await mkdtemp(join(tmpdir(), "cake-lazy-imports-"));
  try {
    await symlink(join(root, "node_modules"), join(directory, "node_modules"), "dir");
    await build({
      absWorkingDir: root,
      stdin: {
        contents: `
        export { LocalMcpServer } from './src/services/local-mcp/LocalMcpServer';
      `,
        resolveDir: root,
      },
      outdir: directory,
      entryNames: "probe",
      outExtension: { ".js": ".mjs" },
      bundle: true,
      splitting: true,
      platform: "node",
      format: "esm",
      packages: "external",
      // Same `?raw` handling as the shipped server bundle.
      plugins: serverBuildOptions.plugins,
    });
    const runner = join(directory, "runner.mjs");
    await writeFile(
      runner,
      `
      import assert from 'node:assert/strict';
      import { registerHooks } from 'node:module';
      const loaded = [];
      registerHooks({ load(url, context, next) { loaded.push(url); return next(url, context); } });
      const graphStart = performance.now();
      const { LocalMcpServer } = await import('./probe.mjs');
      const graphMs = performance.now() - graphStart;
      const listenerLoaded = () => loaded.some(url => url.includes('LocalMcpListener-'));
      assert.equal(listenerLoaded(), false, 'MCP listener was imported eagerly');
      const { Effect } = await import('effect');
      const endpoint = { tools: [], call: async () => ({ content: [] }) };
      const samples = {};
      let url;
      await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
        const server = yield* LocalMcpServer;
        yield* server.configure(undefined);
        assert.equal((yield* server.get()).status, 'disabled');
        assert.equal(listenerLoaded(), false);
        const before = performance.now();
        const first = yield* server.configure({ port: 0, token: 'isolated-fixture', endpoint });
        samples.firstListenerMs = performance.now() - before;
        assert.equal(first.status, 'serving', JSON.stringify(first));
        url = first.url;
        assert.equal(listenerLoaded(), true);
        assert.equal((yield* Effect.promise(() => fetch(url))).status, 401);
        yield* server.configure(undefined);
        const again = performance.now();
        const second = yield* server.configure({ port: 0, token: 'isolated-fixture', endpoint });
        assert.equal(second.status, 'serving');
        url = second.url;
        samples.warmListenerMs = performance.now() - again;
      }).pipe(Effect.provide(LocalMcpServer.layer))));
      await assert.rejects(fetch(url));
      const moduleCounts = new Map();
      for (const url of loaded) moduleCounts.set(url, (moduleCounts.get(url) ?? 0) + 1);
      assert.ok([...moduleCounts].filter(([url]) => /LocalMcpListener-/.test(url)).every(([, count]) => count === 1), 'concurrent cold demand loaded a module more than once');
      console.log(JSON.stringify({ graphMs, ...samples }));
    `,
    );
    const result = spawnSync(process.execPath, [runner], {
      cwd: root,
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr + result.stdout).toBe(0);
    console.info(
      "Isolated real module/listener demand (not end-to-end desktop)",
      result.stdout.trim(),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 45_000);
