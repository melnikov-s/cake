import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { openNetworkListener } from "../../src/server/NetworkListener";
import { loadBrowserAssets } from "../../src/server/browserAssets";
import * as cakeChatLocations from "../../src/domain/cake-chats/cakeChatLocations";
import { makeNetworkTestBackend } from "./fixtures/network-backend";

it("serves only the bounded browser build with HTTP authority checks and correct content types", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-browser-assets-"));
  try {
    await mkdir(join(directory, "assets"));
    await writeFile(join(directory, "index.html"), "<!doctype html><title>Cake</title>");
    await writeFile(join(directory, "assets", "chat-123.js"), "export {};");
    const script = `export const text = ${JSON.stringify("Cake ".repeat(1000))};`;
    await writeFile(join(directory, "assets", "large-123.js"), script);
    await writeFile(join(directory, "assets", "jbig2_nowasm_fallback.js"), "export {};");
    await writeFile(join(directory, "assets", "chat-123.js.map"), "secret map");
    await writeFile(join(directory, "secret.json"), "secret data");
    await symlink(join(directory, "secret.json"), join(directory, "assets", "symlink.js"));
    await Effect.runPromise(
      Effect.gen(function* () {
        const backend = yield* makeNetworkTestBackend();
        const listener = yield* openNetworkListener(
          { port: 0, browserAssetsDirectory: directory },
          {
            homeDirectory: "/home/test",
            cakeChat: {
              agentDirectory: "/agent",
              location: cakeChatLocations.make({
                homeDirectory: "/home/test",
                sessionDirectory: "/chat",
              }),
            },
          },
        ).pipe(Effect.provideContext(backend.context));
        assert.equal(listener.address._tag, "InetAddressV4");
        const port = listener.address.port;
        assert.ok(listener.editorPort);
        const get = (
          path: string,
          headers: Record<string, string> | string[] = {},
          method = "GET",
        ) =>
          new Promise<{
            status: number | undefined;
            type: string | undefined;
            body: string;
            csp: string | string[] | undefined;
            caching: string | undefined;
            encoding: string | undefined;
            bytes: Buffer;
          }>((resolve, reject) => {
            const req = request({ hostname: "127.0.0.1", port, path, method, headers }, (res) => {
              const chunks: Buffer[] = [];
              res.on("data", (chunk: Buffer) => chunks.push(chunk));
              res.on("end", () => {
                const bytes = Buffer.concat(chunks);
                resolve({
                  bytes,
                  body: bytes.toString(),
                  caching: res.headers["cache-control"],
                  encoding: res.headers["content-encoding"],
                  status: res.statusCode,
                  type: res.headers["content-type"],
                  csp: res.headers["content-security-policy"],
                });
              });
            });
            req.on("error", reject);
            req.end();
          });
        yield* Effect.promise(async () => {
          expect(await get("/")).toMatchObject({
            status: 200,
            type: "text/html; charset=utf-8",
            body: "<!doctype html><title>Cake</title>",
            csp: expect.stringContaining(
              `frame-src 'self' blob: http://127.0.0.1:${listener.editorPort};`,
            ),
          });
          expect(await get("/assets/chat-123.js")).toMatchObject({
            status: 200,
            type: "text/javascript; charset=utf-8",
            body: "export {};",
          });
          // Its name stays the same when its content changes.
          expect(await get("/assets/jbig2_nowasm_fallback.js")).toMatchObject({
            status: 200,
            caching: "no-store",
          });
          expect(await get("/", {}, "HEAD")).toMatchObject({ status: 200, body: "" });
          expect((await get("/", {}, "POST")).status).toBe(405);
          // A page address gets the entry, which reads it. It is always asked for again.
          for (const path of ["/cake-chat", "/session/abc-1?panel=to-dos", "/settings/models"])
            expect(await get(path), path).toMatchObject({
              status: 200,
              type: "text/html; charset=utf-8",
              body: "<!doctype html><title>Cake</title>",
              caching: "no-store",
            });
          const accept = (encoding: string) =>
            get("/assets/large-123.js", { "Accept-Encoding": encoding });
          for (const [encoding, expected, decode] of [
            ["gzip, deflate, br", "br", brotliDecompressSync],
            ["gzip;q=0.5, br;q=0", "gzip", gunzipSync],
            ["identity", undefined, (bytes: Buffer) => bytes],
          ] as const) {
            const reply = await accept(encoding);
            expect(reply, encoding).toMatchObject({
              status: 200,
              encoding: expected,
              caching: "private, max-age=31536000, immutable",
            });
            expect(decode(reply.bytes).toString()).toBe(script);
            if (expected) expect(reply.bytes.length).toBeLessThan(script.length / 10);
          }
          for (const path of [
            "/../secret.json",
            "/assets/../secret.json",
            "/assets/%2e%2e/secret.json",
            "/assets/%2fsecret.json",
            "/secret.json",
            "/assets/chat-123.js.map",
            "/assets/symlink.js",
            "/missing",
            "/session/",
            "/session/../secret.json",
            "/session/%2e%2e",
            "/session/abc?next=//evil.example",
            "/settings/unknown",
            "/assets/missing-123.js",
            "//cake-chat",
            "/?file=secret.json",
          ])
            expect((await get(path)).status, path).toBe(404);
          expect((await get("/", { Host: "evil.example" })).status).toBe(403);
          expect((await get("/", { Origin: "https://evil.example" })).status).toBe(403);
          expect((await get("/", { Origin: `http://127.0.0.1:${port}` })).status).toBe(200);
          expect(
            (
              await get("/", [
                "Host",
                `127.0.0.1:${port}`,
                "Origin",
                `http://127.0.0.1:${port}`,
                "Origin",
                "https://evil.example",
              ])
            ).status,
          ).toBe(403);
          expect(
            (await get("/", ["Host", `127.0.0.1:${port}`, "Host", "evil.example"])).status,
          ).toBe(403);
        });
        yield* listener.close();
        expect(backend.stats.backendClosed).toBe(false);
      }).pipe(Effect.scoped),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("missing entry/build fails explicitly rather than exposing another directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-browser-missing-"));
  try {
    await expect(Effect.runPromise(loadBrowserAssets(directory))).rejects.toThrow(
      "Cannot load browser build",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
