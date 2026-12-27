import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { Effect, Layer } from "effect";
import { makePasskeyRegistry } from "../../../src/services/remote-access/PasskeyRegistry";
import { makePasskeySignIn } from "../../../src/services/remote-access/PasskeySignIn";
import { httpOnlyCookie, readCookie } from "../../../src/services/remote-access/signInCookies";

const sessionCookie = "__Host-cake-session";

/** Passkey sign-in in front of a page that needs it, with the smallest possible sessions. */
export const makePasskeyHost = Effect.fn("PasskeyHost.make")(function* (
  originFor: (port: number) => Promise<string> | string,
) {
  const directory = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "cake-passkeys-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  const clock = { now: Date.now() };
  const sessions = new Map<string, string>();
  const refusal: { message?: string } = {};
  const registry = yield* makePasskeyRegistry(directory, {
    now: () => clock.now,
    removed: (id) => {
      for (const [session, passkey] of sessions) if (passkey === id) sessions.delete(session);
    },
  }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)));
  let signIn: ReturnType<typeof makePasskeySignIn> | undefined;
  const server = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const server = createServer((request, response) => {
        void signIn?.handleHttp(request, response).then((handled) => {
          if (handled) return;
          const allowed = sessions.has(readCookie(request, sessionCookie) ?? "");
          response.writeHead(allowed ? 200 : 401, { "Content-Type": "text/html" });
          response.end(allowed ? "<!doctype html><body>Private Cake" : "Sign-in required");
        });
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      return server;
    }),
    (server) =>
      Effect.promise(async () => {
        server.closeAllConnections();
        await new Promise<void>((done) => server.close(() => done()));
      }),
  );
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const { port } = address;
  const origin = yield* Effect.promise(async () => originFor(port));
  signIn = makePasskeySignIn({
    origin,
    registry,
    now: () => clock.now,
    deviceName: (userAgent) => (/iPhone/.test(userAgent ?? "") ? "iPhone" : "Mac"),
    admit: (_request, response, passkey) => {
      if (refusal.message) return refusal.message;
      const session = randomBytes(32).toString("base64url");
      sessions.set(session, passkey.id);
      response.appendHeader("Set-Cookie", httpOnlyCookie(sessionCookie, session, 600, "Lax"));
      return undefined;
    },
  });
  return { directory, registry, clock, sessions, refusal, origin, port };
});
export type PasskeyHost = Effect.Success<ReturnType<typeof makePasskeyHost>>;
