import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { Effect, Layer } from "effect";
import type { SignInReports } from "../../../src/services/remote-access/BrowserSessions";
import { makePasskeyRegistry } from "../../../src/services/remote-access/PasskeyRegistry";
import {
  makeRemoteAccess,
  type RemoteAccessOptions,
} from "../../../src/services/remote-access/RemoteAccess";

/** For tests of something else than the list of signed-in browsers. */
const forgottenSignIns: SignInReports = {
  newSignInsStopped: () => false,
  record: () => {},
  changed: () => {},
};

/** The sign-in of an HTTPS address, with an empty list of passkeys of its own. */
export const testRemoteAccess = Effect.fn("TestRemoteAccess.make")(function* (
  options: Omit<RemoteAccessOptions, "passkeys" | "signIns"> &
    Partial<Pick<RemoteAccessOptions, "signIns">>,
) {
  const directory = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "cake-passkeys-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  const access: { current?: ReturnType<typeof makeRemoteAccess> } = {};
  const registry = yield* makePasskeyRegistry(directory, {
    removed: () => access.current?.passkeyRemoved(),
    ...(options.now ? { now: options.now } : null),
  }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)));
  const auth = makeRemoteAccess({ signIns: forgottenSignIns, passkeys: registry, ...options });
  access.current = auth;
  return { auth, registry, directory };
});
