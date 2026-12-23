import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Queue } from "effect";
import { expect } from "vitest";
import { readSessionWebUrl } from "../../../../src/contracts/integrations/session-web-url";
import { IntegrationSessionsLive } from "../../../../src/layers/IntegrationSessions";
import { CakeSessionRuntimes } from "../../../../src/services/integrations/CakeSessionRuntimes";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../../src/services/integrations/IntegrationRegistry";
import { SessionBindingStorage } from "../../../../src/services/storage/SessionBindingStorage";
import { bob, Room } from "../../../fixtures/shared-integration";
import { makeIntegrationStorageLive } from "../../helpers/integrationStorage";
import { makeRuntimeRecoveryStorageTestLayer, options } from "../../helpers/piRuntimeFixture";

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const sessionId = "cloud-session";
const page = "https://agents.example.com/sessions/sess_1?team=a.example.com&q=a%20b+c&empty=";
/** What an integration without types can send. */
const unusable = [
  "http://agents.example.com/1",
  "javascript:alert(1)",
  "file:///etc/passwd",
  "cake://session/1",
  "agents.example.com/1",
  "https://",
  "https://[broken",
  "https:\\\\agents.example.com",
  " https://agents.example.com",
  "https://agents.example.com/a\nb",
  "https://agents.example.com/\u202Egpj.exe",
  `https://agents.example.com/${"a".repeat(2_048)}`,
  "",
  7,
  {},
  [page],
];

it("keeps a usable link character for character and refuses everything else", () => {
  for (const url of [page, "HTTPS://Agents.example.com?b=2&a=1&a=%2F#top"])
    expect(readSessionWebUrl(url)).toBe(url);
  for (const value of [...unusable, null, undefined])
    expect(readSessionWebUrl(JSON.parse(JSON.stringify(value ?? null)))).toBeUndefined();
});

/** One Cake process over `root`. A second one over the same root is a restarted Cake. */
const cake = <A, E, R>(root: string, room: Room, use: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const registry = makeIntegrationRegistry({
      id: "pi",
      name: "Pi",
      async open() {
        throw new Error("Do not open Pi");
      },
    });
    yield* registry.register(room.integration);
    const storage = makeIntegrationStorageLive(root).pipe(Layer.provide(platform));
    const services = Layer.mergeAll(
      Layer.succeed(IntegrationRegistry, registry),
      Layer.mock(CakeSessionRuntimes, { hasTranscript: () => Effect.succeed(false) }),
      makeRuntimeRecoveryStorageTestLayer(),
      storage,
    );
    return yield* use.pipe(
      Effect.scoped,
      Effect.provide(IntegrationSessionsLive.pipe(Layer.provideMerge(services))),
    );
  });

/** What Cake saved. Every window reads the session's link from here. */
const saved = Effect.gen(function* () {
  const record = yield* (yield* SessionBindingStorage).get(sessionId);
  if (!record) throw new Error("The session is not saved");
  return record;
});

/** Opens the session as its pane does, and waits for the first complete state. */
const open = Effect.fn("Test.open")(function* (root: string, room: Room) {
  const changes = yield* Queue.unbounded<void>();
  const known = yield* (yield* SessionBindingStorage).get(sessionId);
  const handle = yield* (yield* CakeSessionRuntimes).acquire({
    ...options({
      cwd: root,
      sessionId,
      sessionDir: `${root}/sessions`,
      newSession: !known,
      initialConfiguration: {
        integration: room.integration.id,
        provider: "fixture",
        modelId: "fixture-model",
        thinkingLevel: "off",
        fastMode: false,
      },
    }),
    onSessionChanged: Queue.offer(changes, undefined).pipe(Effect.asVoid),
  });
  yield* handle.snapshot();
  /** Follows the notices that make windows read the record again, until it matches. */
  const noticed = Effect.fn("Test.noticed")(function* (
    matches: (record: Effect.Success<typeof saved>) => boolean,
  ) {
    do yield* Queue.take(changes);
    while (!matches(yield* saved));
  });
  return { handle, noticed };
});
const temporaryRoot = Effect.gen(function* () {
  return yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
});

it.effect("a link that arrives during the first turn is saved at once and outlives a restart", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const room = new Room();
    yield* cake(
      root,
      room,
      Effect.gen(function* () {
        const { noticed } = yield* open(root, room);
        expect(yield* saved).not.toHaveProperty("webUrl");
        room.say(bob, "Fix the build");
        room.publish(page);
        yield* noticed(({ webUrl }) => webUrl === page);
        expect(room.run).toBeDefined();
      }),
    );
    // The integration may not know the page again before it has reconnected.
    const reopened = new Room();
    yield* cake(
      root,
      reopened,
      Effect.gen(function* () {
        expect(yield* saved).toMatchObject({ webUrl: page });
        yield* open(root, reopened);
        expect(yield* saved).toMatchObject({ webUrl: page });
      }),
    );
  }).pipe(Effect.provide(platform)),
);

it.effect("a session from before the integration had links gets one when it is opened", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const before = new Room();
    yield* cake(root, before, open(root, before));
    const updated = new Room();
    updated.webUrl = page;
    yield* cake(
      root,
      updated,
      Effect.gen(function* () {
        expect(yield* saved).not.toHaveProperty("webUrl");
        const { noticed } = yield* open(root, updated);
        yield* noticed(({ webUrl }) => webUrl === page);
      }),
    );
  }).pipe(Effect.provide(platform)),
);

it.effect("unusable links change nothing, and null removes the link", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const room = new Room();
    yield* cake(
      root,
      room,
      Effect.gen(function* () {
        const { handle, noticed } = yield* open(root, room);
        /** The conversation goes on after every unusable link. */
        const sendUnusable = Effect.gen(function* () {
          for (const value of unusable) room.publish(JSON.parse(JSON.stringify(value)));
          room.webUrl = undefined;
          room.say(bob, "Fix the build");
          room.finish("Fixed.");
          yield* noticed(({ messageCount }) => messageCount === room.messages.length);
          expect((yield* handle.snapshot()).parts.at(-1)).toMatchObject({ text: "Fixed." });
        });
        yield* sendUnusable;
        expect(yield* saved).not.toHaveProperty("webUrl");

        room.publish(page);
        yield* noticed(({ webUrl }) => webUrl === page);
        yield* sendUnusable;
        expect(yield* saved).toMatchObject({ webUrl: page });

        room.publish(null);
        yield* noticed(({ webUrl }) => webUrl === undefined);
      }),
    );
  }).pipe(Effect.provide(platform)),
);

it.effect("an attached session has its link before it is opened", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const room = new Room();
    room.webUrl = page;
    yield* cake(
      root,
      room,
      Effect.gen(function* () {
        const { sessionId } = yield* (yield* CakeSessionRuntimes).attach!({
          integration: room.integration.id,
          nativeRef: "cloud:1",
          workingDirectory: root,
          sessionDirectory: `${root}/sessions`,
        });
        expect(yield* (yield* SessionBindingStorage).get(sessionId)).toMatchObject({
          webUrl: page,
        });
      }),
    );
  }).pipe(Effect.provide(platform)),
);
