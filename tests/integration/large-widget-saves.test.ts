import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Layer, Queue, Schema } from "effect";
import { expect } from "vitest";
import { ArtifactLineageId } from "../../src/contracts/artifacts/artifact-lineage";
import { MAX_ARTIFACT_STATE_BYTES } from "../../src/contracts/artifacts/artifact-state";
import { MAX_BROWSER_SAVE_BYTES } from "../../src/contracts/artifacts/large-state-saves";
import * as cakeChatLocations from "../../src/domain/cake-chats/cakeChatLocations";
import { openNetworkListener } from "../../src/server/NetworkListener";
import { ArtifactStorage } from "../../src/services/storage/ArtifactStorage";
import { makeArtifactStorageLive } from "../../src/services/storage/ArtifactStorageLive";
import { makeNetworkTestBackend } from "./fixtures/network-backend";
import { connectClient, rawClient } from "./fixtures/network-client";
import { testRemoteAccess } from "./fixtures/sign-ins";

const secret = "signed-in-ipad";
const lineageId = Schema.decodeUnknownSync(ArtifactLineageId)("drawing-board");
const picture = (bytes: number) => "A".repeat(bytes);

/** A published board on the real listener and storage. `hold` delays what the storage replaces. */
const setup = Effect.fn("LargeWidgetSavesTest.setup")(function* (
  signIn: boolean,
  hold: Effect.Effect<void> = Effect.void,
) {
  const origin = "https://laptop.tailnet.ts.net";
  const directory = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "cake-large-saves-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  const artifacts = Layer.effect(
    ArtifactStorage,
    Effect.map(ArtifactStorage, (storage) =>
      ArtifactStorage.of({
        ...storage,
        replaceState: (input) => Effect.andThen(hold, storage.replaceState(input)),
      }),
    ),
  ).pipe(
    Layer.provide(makeArtifactStorageLive(join(directory, "artifacts"))),
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  );
  const backend = yield* makeNetworkTestBackend({ artifacts });
  const storage = Context.get(backend.context, ArtifactStorage);
  yield* storage.publish({
    lineageId,
    global: true,
    expectedLatestRevision: 0,
    workingDirectory: "/project",
    snapshot: {
      protocol: "cake.artifact/v1",
      id: lineageId,
      sessionId: "owner",
      revision: 1,
      kind: "widget",
      payload: {
        language: "html",
        source: "<p>Board</p>",
        brief: "Board",
        generationSessionId: "private",
        browser: { digest: "b".repeat(64) },
      },
      fallback: { markdown: "Board" },
    },
  });
  const access = signIn
    ? yield* testRemoteAccess({
        origin,
        sessions: [
          {
            key: createHash("sha256").update(secret).digest("base64url"),
            email: "owner@gmail.com",
            expires: Date.now() + 3_600_000,
          },
        ],
        google: {
          clientId: "test.apps.googleusercontent.com",
          allowedEmails: ["owner@gmail.com"],
          verifyIdentity: () => Promise.reject(new Error("Nobody signs in here")),
          bindAccount: async () => undefined,
        },
      })
    : undefined;
  const listener = yield* openNetworkListener(
    signIn
      ? { port: 0, allowedHosts: [new URL(origin).host], allowedOrigins: [origin] }
      : { port: 0, allowMissingOrigin: true },
    {
      homeDirectory: directory,
      cakeChat: {
        agentDirectory: directory,
        location: cakeChatLocations.make({ homeDirectory: directory, sessionDirectory: directory }),
      },
    },
    undefined,
    access?.auth,
  ).pipe(Effect.provideContext(backend.context));
  assert.equal(listener.address._tag, "InetAddressV4");
  const url = `ws://127.0.0.1:${listener.address.port}${listener.path}`;
  const headers = { Host: new URL(origin).host, Cookie: `__Host-cake-session=${secret}` };
  return {
    saved: storage.readState(lineageId),
    connect: () => connectClient(url, origin, headers),
    connectRaw: () => rawClient(url, signIn ? { origin, headers } : undefined),
  };
});

const request = (tag: string, payload: unknown, extra: object = {}) =>
  JSON.stringify({ _tag: "Request", id: "1", tag, payload, headers: [], ...extra });
const replace = (bytes: number, expectedVersion = 0) =>
  request("artifacts.stateReplace", { lineageId, expectedVersion, value: picture(bytes) });
const next = <A>(queue: Queue.Dequeue<A>) => Queue.take(queue).pipe(Effect.timeout("5 seconds"));

it.live("a signed-in browser saves pictures over 1 MB in every way that saves widget data", () =>
  Effect.gen(function* () {
    const board = yield* setup(true);
    const { client } = yield* board.connect();
    const first = { strokes: [], picture: picture(2_500_000) };
    yield* client["artifacts.stateReplace"]({ lineageId, expectedVersion: 0, value: first });
    expect((yield* board.saved).value).toEqual(first);
    yield* client["artifacts.stateUpdate"]({
      lineageId,
      expectedVersion: 1,
      edits: [{ op: "set", path: "/second", value: picture(3_000_000) }],
    });
    expect((yield* board.saved).value).toEqual({ ...first, second: picture(3_000_000) });
    // This backend has no chat commands, and it is the command that says so.
    const command = yield* client["artifacts.cakeCall"]({
      lineageId,
      command: "artifacts.state.update",
      input: {
        lineageId,
        expectedVersion: 2,
        edits: [{ op: "set", path: "/third", value: picture(1_500_000) }],
      },
    }).pipe(Effect.flip);
    expect(command.message).toContain("Unknown Cake command: artifacts.state.update");
    // As much as the Mac itself accepts. The quotation marks count.
    const whole = picture(MAX_ARTIFACT_STATE_BYTES - 2);
    yield* client["artifacts.stateReplace"]({ lineageId, expectedVersion: 2, value: whole });
    expect((yield* board.saved).value).toBe(whole);
  }).pipe(Effect.scoped),
);

it.live("a save over the limit fails alone, and the same connection saves again", () =>
  Effect.gen(function* () {
    const board = yield* setup(true);
    const { client } = yield* board.connect();
    const small = { strokes: ["first"] };
    yield* client["artifacts.stateReplace"]({ lineageId, expectedVersion: 0, value: small });
    const half = picture(MAX_BROWSER_SAVE_BYTES / 2);
    const edits = [
      { op: "set", path: "/left", value: half },
      { op: "set", path: "/right", value: half },
    ] as const;
    const refused = yield* client["artifacts.stateUpdate"]({
      lineageId,
      expectedVersion: 1,
      edits,
    }).pipe(Effect.flip);
    expect(refused).toMatchObject({
      _tag: "ArtifactStateError",
      message:
        "This save is too large for a browser: 16.8 MB, and the limit is 16.8 MB. Nothing was saved. Smaller saves still work.",
    });
    const command = yield* client["artifacts.cakeCall"]({
      lineageId,
      command: "artifacts.state.update",
      input: { lineageId, expectedVersion: 1, edits },
    }).pipe(Effect.flip);
    expect(command).toMatchObject({ _tag: "ArtifactRuntimeError" });
    expect((yield* board.saved).value).toEqual(small);
    yield* client["artifacts.stateUpdate"]({
      lineageId,
      expectedVersion: 1,
      edits: [{ op: "set", path: "/strokes/-", value: "second" }],
    });
    expect((yield* board.saved).value).toEqual({ strokes: ["first", "second"] });
  }).pipe(Effect.scoped),
);

it.live("1 MB stays the limit for every other message of a signed-in browser", () =>
  Effect.gen(function* () {
    const board = yield* setup(true);
    const input = picture(1_100_000);
    for (const message of [
      request("artifacts.callTool", { lineageId, name: "import", input }),
      request("artifacts.cakeCall", { lineageId, command: "artifacts.call", input }),
      request("sessionChats.prompt", { sessionId: "chat", text: input }),
      // Nothing would say when it is done.
      request(
        "artifacts.stateReplace",
        { lineageId, expectedVersion: 0, value: input },
        { isNotification: true },
      ),
      input,
    ]) {
      const socket = yield* board.connectRaw();
      socket.ws.send(message);
      expect(yield* next(socket.closed)).toBe(1009);
    }
    expect((yield* board.saved).version).toBe(0);
  }).pipe(Effect.scoped),
);

it.live("a connection without a sign-in can't save over 1 MB", () =>
  Effect.gen(function* () {
    const board = yield* setup(false);
    const socket = yield* board.connectRaw();
    socket.ws.send(replace(1_100_000));
    expect(yield* next(socket.closed)).toBe(1009);
    expect((yield* board.saved).version).toBe(0);
    const small = yield* board.connectRaw();
    small.ws.send(replace(1_000));
    expect(yield* next(small.messages)).toMatchObject({ _tag: "Exit", exit: { _tag: "Success" } });
  }).pipe(Effect.scoped),
);

it.live("large saves of all browsers share bounded room and wait for it", () =>
  Effect.gen(function* () {
    const finish = yield* Deferred.make<void>();
    const started = yield* Queue.unbounded<void>();
    const board = yield* setup(
      true,
      Effect.andThen(Queue.offer(started, undefined), Deferred.await(finish)),
    );
    const size = MAX_ARTIFACT_STATE_BYTES - 2;
    const send = (ws: { send: (data: string, sent: () => void) => void }) =>
      Effect.callback<void>((resume) => ws.send(replace(size), () => resume(Effect.void)));
    // One that leaves while its save runs gives its room back.
    const gone = yield* board.connectRaw();
    yield* send(gone.ws);
    yield* next(started);
    gone.ws.terminate();
    yield* next(gone.closed);

    const sockets = yield* Effect.forEach([1, 2, 3, 4], () => board.connectRaw());
    yield* Effect.forEach(sockets, ({ ws }) => send(ws), { concurrency: "unbounded" });
    yield* next(started);
    yield* next(started);
    // Others are not held up, also not after everything above has arrived.
    const other = yield* board.connect();
    yield* other.client["models.list"]();
    expect(yield* Queue.size(started)).toBe(0);
    yield* Deferred.succeed(finish, undefined);
    const answers = yield* Effect.forEach(sockets, ({ messages }) => next(messages));
    // All four wrote for the same version, so one of them wins.
    expect(answers.map((answer) => answer._tag)).toEqual(["Exit", "Exit", "Exit", "Exit"]);
    expect((yield* board.saved).version).toBe(1);
  }).pipe(Effect.scoped),
);
