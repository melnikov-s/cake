import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Effect } from "effect";
import type { SignInEvent } from "../../../src/domain/remote-access/signInHistory";
import type { RemoteAccess } from "../../../src/services/remote-access/RemoteAccess";
import { testRemoteAccess } from "./sign-ins";

/** The real sign-in for an address without Google, in front of a page that needs it. The clock is
 * the test's. */
export const makePasskeyHost = Effect.fn("PasskeyHost.make")(function* (
  originFor: (port: number) => Promise<string> | string,
) {
  const clock = { now: Date.now() };
  const signIns = { stopped: false, events: [] as SignInEvent[] };
  let access: RemoteAccess | undefined;
  const server = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const server = createServer((request, response) => {
        void access?.handleHttp(request, response).then((handled) => {
          if (!handled) response.end("<!doctype html><body>Private Cake");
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
  const { auth, registry, directory } = yield* testRemoteAccess({
    origin,
    now: () => clock.now,
    signIns: {
      newSignInsStopped: () => signIns.stopped,
      record: (event) => signIns.events.push(event),
      changed: () => {},
    },
  });
  access = auth;
  return { directory, registry, clock, auth, signIns, origin, port };
});
export type PasskeyHost = Effect.Success<ReturnType<typeof makePasskeyHost>>;
