import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Queue, Stream } from "effect";
import * as cakeChatLocations from "../../src/domain/cake-chats/cakeChatLocations";
import { activate } from "../../src/domain/project-sessions/savedDrafts";
import { openNetworkListener } from "../../src/server/NetworkListener";
import { connectClient } from "./fixtures/network-client";
import { makeNetworkTestBackend } from "./fixtures/network-backend";

const networkApplication = {
  homeDirectory: "/home/test",
  cakeChat: {
    agentDirectory: "/agent",
    location: cakeChatLocations.make({ homeDirectory: "/home/test", sessionDirectory: "/chat" }),
  },
};

it.live("leaves a saved draft editable when its retired model blocks activation", () =>
  Effect.gen(function* () {
    const backend = yield* makeNetworkTestBackend();
    const listener = yield* openNetworkListener(
      { port: 0, allowMissingOrigin: true },
      networkApplication,
    ).pipe(Effect.provideContext(backend.context));
    assert.equal(listener.address._tag, "InetAddressV4");
    const { client } = yield* connectClient(
      `ws://127.0.0.1:${listener.address.port}${listener.path}`,
    );
    const sessionId = crypto.randomUUID();
    const stale = yield* client["savedDrafts.create"]({
      sessionId,
      projectPath: "/project",
      title: "Old draft",
      text: "Keep this input unchanged",
      attachments: [],
      configuration: {
        provider: "antigravity",
        modelId: "gemini",
        thinkingLevel: "off",
        fastMode: false,
      },
    });
    const rejected = yield* client["savedDrafts.activate"]({
      sessionId,
      expectedRevision: stale.revision,
    }).pipe(Effect.flip);
    assert.match(rejected.message, /choose another model/i);
    assert.deepEqual(
      (yield* client["savedDrafts.list"]({})).find((draft) => draft.sessionId === sessionId),
      stale,
    );
    const updated = yield* client["savedDrafts.update"]({
      record: {
        ...stale,
        configuration: {
          provider: "test",
          modelId: "controlled",
          thinkingLevel: "off",
          fastMode: false,
        },
      },
      expectedRevision: stale.revision,
    });
    const activated = yield* client["savedDrafts.activate"]({
      sessionId,
      expectedRevision: updated.revision,
    });
    assert.equal(activated.record.status, "activated");
    assert.equal(yield* Queue.take(backend.started), stale.text);
  }),
);

it.live.each(["active", "interrupted"] as const)(
  "two network clients share revisions and send exactly one Pi turn (%s claim)",
  (mode) =>
    Effect.gen(function* () {
      const releaseRename = yield* Deferred.make<void>();
      const renaming = yield* Deferred.make<void>();
      const backend = yield* makeNetworkTestBackend({
        onSessionRename: () =>
          Effect.runPromise(
            Deferred.succeed(renaming, undefined).pipe(
              Effect.andThen(Deferred.await(releaseRename)),
            ),
          ),
      });
      const listener = yield* openNetworkListener(
        { port: 0, allowMissingOrigin: true },
        networkApplication,
      ).pipe(Effect.provideContext(backend.context));
      assert.equal(listener.address._tag, "InetAddressV4");
      const url = `ws://127.0.0.1:${listener.address.port}${listener.path}`;
      const first = yield* connectClient(url);
      const second = yield* connectClient(url);
      const observed =
        yield* Queue.unbounded<
          ReadonlyArray<{ sessionId: string; text: string; status: string }>
        >();
      yield* second.client["savedDrafts.observe"]({}).pipe(
        Stream.runForEach((records) => Queue.offer(observed, records)),
        Effect.forkScoped,
      );
      assert.deepEqual(yield* Queue.take(observed), []);
      const sessionId = crypto.randomUUID();
      const original = yield* first.client["savedDrafts.create"]({
        sessionId,
        projectPath: "/project",
        title: "Shared saved task",
        text: "First prompt",
        attachments: [],
        configuration: {
          provider: "test",
          modelId: "controlled",
          thinkingLevel: "off",
          fastMode: false,
        },
      });
      assert.equal(original.status, "saved");
      assert.equal(
        (yield* Queue.take(observed)).find((item) => item.sessionId === sessionId)?.text,
        "First prompt",
      );
      const bSnapshot = yield* second.client["savedDrafts.list"]({});
      assert.equal(bSnapshot.find((draft) => draft.sessionId === sessionId)?.text, "First prompt");
      const updated = yield* first.client["savedDrafts.update"]({
        record: { ...original, text: "Updated prompt" },
        expectedRevision: original.revision,
      });
      assert.equal(
        (yield* Queue.take(observed)).find((item) => item.sessionId === sessionId)?.text,
        "Updated prompt",
      );
      const stale = yield* Effect.result(
        second.client["savedDrafts.update"]({
          record: {
            ...bSnapshot.find((draft) => draft.sessionId === sessionId)!,
            text: "Stale prompt",
          },
          expectedRevision: original.revision,
        }),
      );
      assert.equal(stale._tag, "Failure");
      const input = { sessionId, expectedRevision: updated.revision, workingDirectory: "/project" };
      const begin =
        mode === "interrupted"
          ? activate(input).pipe(Effect.provideContext(backend.context))
          : first.client["savedDrafts.activate"](input);
      const activation = yield* begin.pipe(Effect.forkScoped);
      yield* Deferred.await(renaming);
      const claim = (yield* Queue.take(observed)).find((item) => item.sessionId === sessionId);
      assert.equal(claim?.status, "activating");
      assert.equal(claim?.text, "Updated prompt");
      // The claim is visible to the second client before the runtime admits the input.
      const [duplicate, earlyRecovery] = yield* Effect.all(
        [
          second.client["savedDrafts.activate"]({
            sessionId,
            expectedRevision: updated.revision,
          }).pipe(Effect.result),
          second.client["savedDrafts.recoverUncertain"]({
            sessionId,
            expectedRevision: updated.revision + 1,
            confirmedNoTurn: true,
          }).pipe(Effect.result),
        ],
        { concurrency: "unbounded" },
      );
      assert.equal(duplicate._tag, "Failure");
      assert.equal(earlyRecovery._tag, "Failure");
      if (earlyRecovery._tag === "Failure")
        assert.match(earlyRecovery.failure.message, /activation is still running/i);
      assert.equal(backend.stats.turns, 0);
      if (mode === "interrupted") {
        // Interrupt the backend request itself while it is still before Pi admission.
        yield* Fiber.interrupt(activation);
        const recovered = yield* second.client["savedDrafts.recoverUncertain"]({
          sessionId,
          expectedRevision: updated.revision + 1,
          confirmedNoTurn: true,
        });
        assert.equal(recovered.status, "saved");
        assert.equal(recovered.text, "Updated prompt");
        assert.equal(
          (yield* Queue.take(observed)).find((item) => item.sessionId === sessionId)?.status,
          "saved",
        );
        yield* Deferred.succeed(releaseRename, undefined);
        const retry = yield* first.client["savedDrafts.activate"]({
          ...input,
          expectedRevision: recovered.revision,
        });
        assert.equal(retry.record.status, "activated");
        assert.equal(
          (yield* Queue.take(observed)).find((item) => item.sessionId === sessionId)?.status,
          "activating",
        );
      } else {
        yield* Deferred.succeed(releaseRename, undefined);
        assert.equal((yield* Fiber.join(activation)).record.status, "activated");
      }
      const receipt = (yield* Queue.take(observed)).find((item) => item.sessionId === sessionId);
      assert.equal(receipt?.status, "activated");
      assert.equal(receipt?.text, "");
      assert.equal(yield* Queue.take(backend.started), "Updated prompt");
      assert.equal(backend.stats.turns, 1);
      const records = yield* second.client["savedDrafts.list"]({});
      assert.equal(records.find((draft) => draft.sessionId === sessionId)?.status, "activated");
      assert.equal(
        records.find((draft) => draft.sessionId === sessionId)?.workingDirectory,
        "/project",
      );
      yield* Deferred.succeed(backend.finish, undefined);
      yield* Queue.take(backend.settled);
    }).pipe(Effect.scoped),
);
