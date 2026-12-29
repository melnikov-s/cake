import { AgentControlTestLive } from "../helpers/agentControlTestLayer";
import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe } from "vitest";
import {
  initialize,
  runPass,
  runWorker,
} from "../../../src/domain/session-families/sessionFamilies";
import { ensureSession, ofSession } from "../../../src/domain/projects/projectTodos";
import { MessageBoardStorage } from "../../../src/services/storage/MessageBoardStorage";
import { deliver } from "../../../src/domain/session-families/sessionFamilyCompletion";
import { makeTurnLifecycle } from "../../../src/domain/project-sessions/projectSessionTurnLifecycle";
import type { TurnStop } from "../../../src/contracts/conversations/turn-stop";
import type { IntegrationEvent } from "../../../src/integration-sdk";
import { openIntegrationSession } from "../../../src/services/integrations/session";
import { SessionCoordination } from "../../../src/services/session-catalogs/SessionCoordination";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import {
  encodeCrossSessionMessage,
  parseCrossSessionMessage,
} from "../../../src/contracts/conversations/cross-session-message";
import { makeCakeSessionRuntimesLayer } from "../../../src/services/pi/CakeSessionRuntimes";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { makeProjectSessionRuntimeMechanismTestLayer } from "./projectSessionRuntimeTestLayer";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { familyStorageHarness } from "../helpers/familyStorageHarness";
import { projectTodoLayer } from "../helpers/projectTodoHarness";
import {
  makeRuntimeRecoveryStorageTestLayer,
  fakeRuntime,
  options,
  snapshot,
} from "../helpers/piRuntimeFixture";
import { projectSessionEntries } from "../../../src/services/pi/runtime/session-projection";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { piSdkError } from "../../../src/services/pi/PiSdkError";

const location = {
  projectPath: "/project",
  projectName: "Project",
  workingDirectory: "/project",
  sessionDirectory: "/sessions",
  resolvedSessionDirectory: "/resolved",
};
const childId = "82fbeb9d-cced-4514-aa40-4b55db215375";
const turnId = "eb8dcb83-691b-4fbe-9a65-1ce8461e6c7d";
const reservation = {
  familyId: "family",
  parentSessionId: "session-1",
  parentWorkingDirectory: "/project",
  childSessionId: childId,
  childWorkingDirectory: "/project",
  requestId: "request",
  projectPath: "/project",
  createdAt: "2026-09-05",
};
const outcome = {
  sessionId: childId,
  senderSessionId: "session-1",
  turnId,
  requestMessageId: childId,
  threadId: turnId,
  reported: false,
  outcome: "complete" as const,
};
const environment = Layer.mergeAll(
  AgentControlTestLive,
  makeProjectSessionRuntimeMechanismTestLayer(),
  fakeApplicationState({
    snapshot: () => ({
      ...defaultApplicationState(),
      projects: [
        {
          path: location.projectPath,
          name: location.projectName,
          addedAt: "2026-01-01T00:00:00.000Z",
          lastOpenedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    }),
  }),
  fakeManagedWorktrees({
    records: () => Effect.succeed([]),
    proposeSquashMessage: () => Effect.void,
  }),
  SessionCatalogChanges.layer,
);

const user: TurnStop = { by: "user", reason: "changed plans" };
const parent: TurnStop = { by: "session", sessionId: "session-1", title: "Parent" };
type Settlement = Omit<Extract<IntegrationEvent, { type: "settled" }>, "type" | "turnId">;

/** A child on an integration works on its parent's request until someone stops it. Returns what
 * the parent's own session then received, and what waits in its inbox. */
const stopRequestedTurn = (
  settlement: Settlement,
  stop: TurnStop,
  resultDelivery: "reply" | "notification" = "reply",
) => {
  const received: string[] = [];
  return Effect.gen(function* () {
    const storage = yield* SessionFamilyStorage;
    const { outcome: _outcome, ...pending } = outcome;
    yield* storage.addChild(reservation);
    yield* storage.recordTurn({ ...pending, resultDelivery });
    const settled = yield* Deferred.make<void>();
    const hooks = yield* makeTurnLifecycle({ sessionId: childId, location });
    const { handle } = yield* openIntegrationSession({
      integration: {
        id: "cloud",
        name: "Cloud",
        open: async ({ emit }) => ({
          snapshot: async () => ({ messages: [], streaming: false }),
          submit: async () => {},
          stop: async () => emit({ type: "settled", turnId, ...settlement }),
          close: async () => {},
        }),
      },
      binding: { sessionId: childId, integrationId: "cloud", nativeRef: "cloud:1" },
      storage: yield* SessionBindingStorage,
      cleanupScope: yield* Scope.Scope,
      host: { resources: async () => ({ instructions: "test" }) },
      retain: () => Effect.void,
      options: {
        ...options({ sessionId: childId }),
        onTurnSettled: (event) =>
          hooks.onTurnSettled(event).pipe(Effect.ensuring(Deferred.succeed(settled, undefined))),
      },
    });
    yield* handle.submit({
      turnId,
      delivery: "prompt",
      text: encodeCrossSessionMessage("Why does the build fail?", {
        version: 1,
        messageId: turnId,
        threadId: turnId,
        sequence: 1,
        expectsResponse: true,
        resultDelivery,
        sender: { sessionId: "session-1", title: "Parent", kind: "project-session" },
      }),
      attachments: [],
      markdown: false,
    });
    yield* handle.abort(stop);
    yield* Deferred.await(settled);
    const [turn] = (yield* storage.state()).turns;
    assert.ok(turn);
    assert.equal(turn.outcome, "aborted");
    yield* Effect.scoped(deliver(turn));
    const { turns, completionInbox } = yield* storage.state();
    return {
      messages: received.map((text) => parseCrossSessionMessage(text)),
      inbox: completionInbox?.[0],
      owed: turns.length,
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        familyStorageHarness().layer,
        environment,
        fakeSessionArchiveStorage({ locate: () => Effect.succeed("active" as const) }),
        Layer.mock(SessionCoordination, {
          checkStorage: () => Effect.void,
          bindTurn: () => Effect.void,
          settleTurn: () => Effect.void,
        }),
        Layer.mock(SessionBindingStorage, {
          list: () => Effect.succeed([]),
          withAdmission: (_id, _mode, effect) => effect,
          get: () => Effect.succeed(undefined),
          updateMetadata: () => Effect.void,
        }),
        makeCakeSessionRuntimesLayer({
          sessionIds: () => Stream.empty,
          catalog: () => Stream.empty,
          catalogEntry: () => Effect.succeed(undefined),
          inspect: () => Effect.succeed(undefined),
          changelog: () => Effect.succeed(""),
          createRuntime: (runtimeOptions) =>
            Effect.succeed({
              ...fakeRuntime(runtimeOptions, () => undefined),
              snapshot: async () => snapshot,
              prompt: async (text: string) => {
                received.push(text);
              },
            }),
        }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
      ),
    ),
  );
};
const replies = "The build fails because the lockfile is stale.\n\nI have not tried a fix yet.";
const handedOver = {
  outcome: "aborted",
  message: "Ada Lee stopped this run on the web.",
  result: replies,
} as const;

describe("a stopped integration turn that owes a result", () => {
  it.effect("hands the caller the replies so far and the reason, as stopped", () =>
    Effect.gen(function* () {
      const { messages, inbox } = yield* stopRequestedTurn(handedOver, user);
      assert.equal(messages.length, 1);
      const text = messages[0]?.text ?? "";
      const metadata = messages[0]?.metadata;
      assert.ok(text.startsWith(`Session ${childId} — stopped\n`), text);
      assert.match(text, /stopped by the user \(changed plans\)/i);
      assert.ok(text.includes(handedOver.message), text);
      assert.ok(text.includes(replies), text);
      // It answers the request, and never reads as finished work.
      assert.equal(metadata?.replyToMessageId, childId);
      assert.equal(metadata?.expectsResponse, false);
      assert.equal(inbox?.kind, "blocked");
    }),
  );

  it.effect.each([
    { name: "only a reason", handover: { message: "Ada Lee stopped this run." } },
    { name: "only replies", handover: { result: "Fixed it." } },
  ])("hands over $name", ({ handover }) =>
    Effect.gen(function* () {
      const { messages } = yield* stopRequestedTurn({ outcome: "aborted", ...handover }, user);
      const text = messages[0]?.text ?? "";
      assert.ok(text.startsWith(`Session ${childId} — stopped\n`), text);
      for (const part of Object.values(handover)) assert.ok(text.includes(part), text);
    }),
  );

  it.effect("keeps the plain notice when the integration hands over nothing", () =>
    Effect.gen(function* () {
      const { messages } = yield* stopRequestedTurn({ outcome: "aborted" }, user);
      assert.equal(messages[0]?.metadata.generatedNotice, true);
      assert.equal(
        messages[0]?.text,
        `Session ${childId} was stopped by the user (changed plans) (not completed) while processing message ${childId}.`,
      );
    }),
  );

  it.effect.each([
    { name: "asked for a notification", stop: user, resultDelivery: "notification" },
    // It knows about the stop, so it is not interrupted, but it has not seen the replies.
    { name: "stopped the turn itself", stop: parent, resultDelivery: "reply" },
  ] as const)("keeps the replies in the inbox when the caller $name", ({ stop, resultDelivery }) =>
    Effect.gen(function* () {
      const { messages, inbox, owed } = yield* stopRequestedTurn(handedOver, stop, resultDelivery);
      assert.deepEqual(messages, []);
      assert.equal(owed, 0);
      assert.equal(inbox?.coordinatorSessionId, "session-1");
      assert.equal(inbox?.kind, "blocked");
      assert.ok(inbox?.resultText?.includes(replies));
      assert.ok(inbox?.resultText?.includes(handedOver.message));
      assert.match(inbox?.summary ?? "", /^Stopped by /);
    }),
  );
});

describe("Session Family outcome delivery", () => {
  it.effect("the worker retains results even while the independent Workboard lane is stuck", () => {
    const retained = Deferred.makeUnsafe<void>();
    return Effect.gen(function* () {
      const storage = yield* SessionFamilyStorage;
      yield* storage.recordTurn({
        ...outcome,
        senderSessionId: "ca4ec4a7-0000-4000-8000-000000000001",
        resultDelivery: "notification",
        report: { outcome: "completed", text: "Original completed task result." },
      });
      // Publishing the launch status is the final durable-retention step.
      yield* storage.registerSpawn({
        sessionId: outcome.sessionId,
        projectPath: "/project",
        workingDirectory: "/project",
        requester: {
          sessionId: "ca4ec4a7-0000-4000-8000-000000000001",
          kind: "cake-chat",
          title: "Requester",
        },
        reportDelivered: false,
        handoffSettled: false,
      });
      const worker = yield* runWorker.pipe(Effect.forkScoped);
      yield* Deferred.await(retained);
      assert.equal((yield* storage.state()).turns.length, 0);
      assert.equal(
        (yield* storage.state()).completionInbox?.[0]?.resultText,
        "Original completed task result.",
      );
      yield* Fiber.interrupt(worker);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          environment,
          familyStorageHarness().layer,
          makeRuntimeRecoveryStorageTestLayer(),
          fakeCakeSessionRuntimes(),
          fakeSessionArchiveStorage({ locate: () => Effect.succeed("active" as const) }),
          Layer.mock(MessageBoardStorage, { takeChangedBoards: () => Effect.never }),
          Layer.mock(SessionCatalogChanges, {
            publish: () => Deferred.succeed(retained, undefined).pipe(Effect.asVoid),
          }),
        ),
      ),
    );
  });

  it.effect(
    "a stuck old reply cannot block exact quiet results; cancellation and restart neither duplicate nor drop them",
    () =>
      Effect.gen(function* () {
        const files = new Map<string, string>();
        const started = yield* Deferred.make<void>();
        const retained = yield* Deferred.make<void>();
        const old = {
          ...outcome,
          turnId: "old-aborted-sidechat",
          sessionId: "old-sidechat",
          outcome: "aborted" as const,
          resultDelivery: "reply" as const,
        };
        const original = "Exact original handoff. ".repeat(100).trim();
        const quiet = {
          ...outcome,
          sessionId: "3f663722-58c0-46c5-9307-7e880c23cdab",
          turnId: "quiet-result",
          requestMessageId: "3f663722-58c0-46c5-9307-7e880c23cdab",
          senderSessionId: "ca4ec4a7-0000-4000-8000-000000000001",
          resultDelivery: "notification" as const,
          report: { outcome: "completed" as const, text: original },
        };
        const linked = {
          ...quiet,
          sessionId: "cbe23730-05cb-46d2-a1a2-e2b783e16257",
          turnId: "linked-result",
          requestMessageId: "cbe23730-05cb-46d2-a1a2-e2b783e16257",
          report: {
            outcome: "completed" as const,
            text: original,
            resultMessageRef: "cake://session/linked-source?message=original-entry",
          },
        };
        const makeLayer = () =>
          Layer.mergeAll(
            environment,
            Layer.mock(SessionCatalogChanges, {
              publish: () => Deferred.succeed(retained, undefined).pipe(Effect.asVoid),
            }),
            fakeSessionArchiveStorage({ locate: () => Effect.succeed("active" as const) }),
            fakeCakeSessionRuntimes(),
            Layer.effect(
              SessionFamilyStorage,
              Effect.gen(function* () {
                const storage = yield* SessionFamilyStorage;
                return SessionFamilyStorage.of({
                  ...storage,
                  familyForMember: (id) =>
                    id === "old-sidechat"
                      ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never))
                      : storage.familyForMember(id),
                });
              }),
            ).pipe(Layer.provide(familyStorageHarness(files).layer)),
          );
        yield* Effect.gen(function* () {
          const storage = yield* SessionFamilyStorage;
          yield* storage.recordTurn(old);
          for (const turn of [quiet, linked]) {
            yield* storage.registerSpawn({
              sessionId: turn.sessionId,
              projectPath: "/project",
              workingDirectory: "/project",
              requester: {
                sessionId: quiet.senderSessionId,
                kind: "cake-chat",
                title: "Requester",
              },
              reportDelivered: false,
              handoffSettled: false,
            });
            yield* storage.recordTurn(turn);
          }
          const pass = yield* runPass().pipe(Effect.forkScoped);
          yield* Deferred.await(started);
          yield* Deferred.await(retained);
          // Join the bounded attempt: even an unreachable first obligation cannot hold the pass forever.
          yield* TestClock.adjust("10 seconds");
          yield* Fiber.join(pass);
          const state = yield* storage.state();
          assert.equal(
            state.completionInbox?.find((item) => item.id === quiet.turnId)?.resultText,
            original,
          );
          assert.equal(
            state.completionInbox?.find((item) => item.id === linked.turnId)?.resultMessageRef,
            linked.report.resultMessageRef,
          );
          assert.equal(
            state.completionInbox?.find((item) => item.id === linked.turnId)?.resultText,
            undefined,
          );
          assert.deepEqual(
            state.turns.map((turn) => turn.turnId),
            [old.turnId],
          );
          assert.ok(
            state.spawnedSessions.every((spawn) => spawn.handoffSettled && spawn.reportDelivered),
          );
          assert.match(state.turns[0]?.deliveryError ?? "", /Timeout/);
          const retry = yield* runPass().pipe(Effect.forkScoped);
          yield* Effect.yieldNow;
          yield* Fiber.interrupt(retry);
          assert.equal((yield* storage.state()).turns[0]?.reported, false);
        }).pipe(Effect.provide(makeLayer()));
        // Recreate the storage service, not merely another pass against its in-memory cache.
        yield* Effect.gen(function* () {
          const storage = yield* SessionFamilyStorage;
          yield* Effect.scoped(deliver(quiet));
          yield* Effect.scoped(deliver(linked));
          const state = yield* storage.state();
          assert.equal(state.completionInbox?.length, 2);
          assert.equal(state.coordinatorDigest?.length, 2);
          assert.equal(state.completionInbox?.[0]?.resultText, original);
          assert.deepEqual(
            state.turns.map((turn) => turn.turnId),
            [old.turnId],
          );
        }).pipe(Effect.provide(makeLayer()));
      }),
  );

  describe("one report settling several request turns", () => {
    const report = {
      outcome: "completed" as const,
      text: "Delta PRs grouped by human approval.",
      resultMessageRef: `cake://session/${childId}?message=final-answer`,
    };
    const turns = [
      "5b1f3a52-8f0e-4d8a-9a51-1f8f2f6f0a01",
      "5b1f3a52-8f0e-4d8a-9a51-1f8f2f6f0a02",
      "5b1f3a52-8f0e-4d8a-9a51-1f8f2f6f0a03",
    ].map((id, index) => ({
      ...outcome,
      turnId: id,
      // The launch request, then follow-ups (e.g. "continue") Pi consumed into the same run.
      requestMessageId: index === 0 ? childId : id,
      threadId: id,
      report,
    }));

    it.effect("a quiet Project Chat result is retained once, however often it is retried", () => {
      const coordinator = "ca4ec4a7-0000-4000-8000-000000000001";
      const quiet = turns.map((turn) => ({
        ...turn,
        senderSessionId: coordinator,
        resultDelivery: "notification" as const,
      }));
      return Effect.gen(function* () {
        const storage = yield* SessionFamilyStorage;
        yield* storage.registerSpawn({
          sessionId: childId,
          projectPath: "/project",
          workingDirectory: "/project",
          requester: { sessionId: coordinator, kind: "cake-chat", title: "Requester" },
          reportDelivered: false,
          handoffSettled: false,
        });
        for (const turn of quiet) yield* storage.recordTurn(turn);
        // The worker delivers a pass concurrently; a later pass may retry a stale snapshot.
        yield* Effect.forEach(quiet, (turn) => Effect.scoped(deliver(turn)), {
          concurrency: "unbounded",
        });
        for (const turn of quiet) yield* Effect.scoped(deliver(turn));
        const state = yield* storage.state();
        assert.deepEqual(
          state.completionInbox?.map((item) => item.id),
          [quiet[0]!.turnId],
        );
        assert.deepEqual(
          state.coordinatorDigest?.map((item) => item.id),
          [quiet[0]!.turnId],
        );
        assert.deepEqual(state.turns, []);
        assert.ok(state.spawnedSessions[0]?.handoffSettled);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            environment,
            familyStorageHarness().layer,
            fakeCakeSessionRuntimes(),
            fakeSessionArchiveStorage({
              locate: () => Effect.succeed("active" as const),
            }),
          ),
        ),
      );
    });

    it.effect("an immediate parent report is prompted once, including on retry passes", () =>
      Effect.gen(function* () {
        const received: string[] = [];
        yield* Effect.gen(function* () {
          const storage = yield* SessionFamilyStorage;
          yield* storage.addChild(reservation);
          for (const turn of turns) yield* storage.recordTurn(turn);
          yield* Effect.forEach(turns, (turn) => Effect.scoped(deliver(turn)), {
            concurrency: "unbounded",
          });
          for (const turn of turns) yield* Effect.scoped(deliver(turn));
          assert.equal(received.length, 1);
          assert.match(received[0] ?? "", /Delta PRs grouped by human approval/);
          const state = yield* storage.state();
          assert.equal(state.completionInbox?.length, 1);
          // Only the delivered obligation awaits its transcript receipt.
          assert.deepEqual(
            state.turns.map((turn) => turn.turnId),
            [turns[0]!.turnId],
          );
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              familyStorageHarness().layer,
              environment,
              fakeSessionArchiveStorage({
                locate: () => Effect.succeed("active" as const),
              }),
              makeCakeSessionRuntimesLayer({
                sessionIds: () => Stream.empty,
                catalog: () => Stream.empty,
                catalogEntry: () => Effect.succeed(undefined),
                inspect: () => Effect.succeed(undefined),
                changelog: () => Effect.succeed(""),
                createRuntime: (runtimeOptions) =>
                  Effect.succeed({
                    ...fakeRuntime(runtimeOptions, () => undefined),
                    snapshot: async () => ({ ...snapshot, streaming: true }),
                    listQueuedMessages: async () => ({ steering: [], followUp: [...received] }),
                    prompt: async (text: string) => {
                      received.push(text);
                    },
                  }),
              }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
            ),
          ),
        );
      }),
    );
  });

  it.effect("an aborted turn with a pending obligation sends exactly one canceled notice", () =>
    Effect.gen(function* () {
      const received: string[] = [];
      const first = yield* Deferred.make<void>();
      const aborted = { ...outcome, outcome: "aborted" as const };
      yield* Effect.gen(function* () {
        const storage = yield* SessionFamilyStorage;
        yield* storage.addChild(reservation);
        yield* storage.recordTurn(aborted);
        yield* Effect.scoped(deliver(aborted));
        yield* Deferred.await(first);
        // Repeated worker passes while the notice is pending must not resend it.
        yield* Effect.scoped(deliver(aborted));
        assert.equal(received.length, 1);
        const notice = parseCrossSessionMessage(received[0] ?? "");
        assert.equal(notice?.metadata.expectsResponse, false);
        assert.equal(notice?.metadata.generatedNotice, true);
        assert.match(notice?.text ?? "", /canceled or interrupted/);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            familyStorageHarness().layer,
            environment,
            fakeSessionArchiveStorage({ locate: () => Effect.succeed("active" as const) }),
            makeCakeSessionRuntimesLayer({
              sessionIds: () => Stream.empty,
              catalog: () => Stream.empty,
              catalogEntry: () => Effect.succeed(undefined),
              inspect: () => Effect.succeed(undefined),
              changelog: () => Effect.succeed(""),
              createRuntime: (runtimeOptions) =>
                Effect.succeed({
                  ...fakeRuntime(runtimeOptions, () => undefined),
                  snapshot: async () => ({ ...snapshot, streaming: true }),
                  listQueuedMessages: async () => ({ steering: [], followUp: [...received] }),
                  prompt: async (text: string) => {
                    received.push(text);
                    Deferred.doneUnsafe(first, Effect.void);
                  },
                }),
            }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
          ),
        ),
      );
    }),
  );

  it.effect("settles silently when the parent itself stopped its child", () =>
    Effect.gen(function* () {
      const storage = yield* SessionFamilyStorage;
      const stopped = {
        ...outcome,
        outcome: "aborted" as const,
        stop: { by: "session" as const, sessionId: "session-1", title: "Parent" },
      };
      yield* storage.addChild(reservation);
      yield* storage.recordTurn(stopped);
      yield* Effect.scoped(deliver(stopped));
      assert.deepEqual((yield* storage.state()).turns, []);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          familyStorageHarness().layer,
          environment,
          fakeSessionArchiveStorage({ locate: () => Effect.succeed("active" as const) }),
          makeCakeSessionRuntimesLayer({
            sessionIds: () => Stream.empty,
            catalog: () => Stream.empty,
            catalogEntry: () => Effect.succeed(undefined),
            inspect: () => Effect.succeed(undefined),
            changelog: () => Effect.succeed(""),
            createRuntime: (runtimeOptions) =>
              Effect.succeed({
                ...fakeRuntime(runtimeOptions, () => undefined),
                prompt: async () => {
                  throw new Error("The parent must not be told about a stop it made");
                },
              }),
          }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
        ),
      ),
    ),
  );

  it.effect(
    "delivers a parent's failed requested turn to its child once without creating a reply loop",
    () =>
      Effect.gen(function* () {
        const received = yield* Deferred.make<void>();
        const transcript: string[] = [];
        yield* Effect.gen(function* () {
          const storage = yield* SessionFamilyStorage;
          // A root can owe a response to its child just as a child can owe its parent.
          const parentTurn = {
            sessionId: "session-1",
            senderSessionId: childId,
            turnId: "0a7d1e6c-3a8b-4d2e-9f11-6f2b7c1d9e01",
            requestMessageId: "a262d069-78f8-4c36-9118-1b4aec199bf3",
            threadId: "e648e33b-7192-499e-a471-3ee472e7d0a2",
            resultDelivery: "reply" as const,
            reported: false,
            outcome: "failed" as const,
          };
          yield* storage.addChild(reservation);
          yield* storage.recordTurn(parentTurn);
          yield* Effect.scoped(deliver(parentTurn));
          yield* Deferred.await(received);
          const notice = parseCrossSessionMessage(transcript[0] ?? "");
          assert.equal(notice?.metadata.sender.sessionId, "session-1");
          assert.equal(notice?.metadata.generatedNotice, true);
          assert.equal(notice?.metadata.resultDelivery, "ignore");
          assert.equal(notice?.metadata.expectsResponse, false);
          assert.ok(notice?.text.includes(parentTurn.requestMessageId));
          assert.match(notice?.text ?? "", /stopped with an error/);
          // Transcript acceptance settles the request. Further passes must not resend it.
          yield* Effect.scoped(deliver(parentTurn));
          yield* Effect.scoped(deliver(parentTurn));
          assert.equal(transcript.length, 1);
          assert.deepEqual((yield* storage.state()).turns, []);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              familyStorageHarness().layer,
              environment,
              fakeSessionArchiveStorage({
                locate: () => Effect.succeed("active" as const),
              }),
              makeCakeSessionRuntimesLayer({
                sessionIds: () => Stream.empty,
                catalog: () => Stream.empty,
                catalogEntry: () => Effect.succeed(undefined),
                inspect: () => Effect.succeed(undefined),
                changelog: () => Effect.succeed(""),
                createRuntime: (runtimeOptions) =>
                  Effect.succeed({
                    ...fakeRuntime(runtimeOptions, () => undefined),
                    snapshot: async () => ({
                      ...snapshot,
                      parts: projectSessionEntries(
                        transcript.map((content, index) => ({
                          type: "message",
                          id: String(index),
                          parentId: null,
                          timestamp: "2026-01-01T00:00:00.000Z",
                          message: { role: "user", content, timestamp: index },
                        })),
                      ),
                    }),
                    prompt: async (text: string) => {
                      assert.equal(runtimeOptions.sessionId, childId);
                      transcript.push(text);
                      Deferred.doneUnsafe(received, Effect.void);
                    },
                  }),
              }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
            ),
          ),
        );
      }),
  );

  it.effect("recovers an accepted reply when acknowledgement was interrupted", () => {
    const replyId = "367f6f87-5cc4-440f-b91f-28f6e722db81";
    const reply = encodeCrossSessionMessage("Finished", {
      version: 1,
      messageId: replyId,
      threadId: turnId,
      sequence: 1,
      expectsResponse: false,
      replyToMessageId: childId,
      sender: { sessionId: childId, title: "Child", kind: "project-session" },
    });
    let accepted = false;
    return Effect.gen(function* () {
      const storage = yield* SessionFamilyStorage;
      yield* storage.addChild(reservation);
      yield* storage.recordTurn(outcome);
      yield* storage.prepareResponse(childId, "session-1", childId, replyId, [turnId]);
      const pending = { ...outcome, replyMessageIds: [replyId] };
      assert.deepEqual((yield* storage.state()).turns, [pending]);
      // Queue admission is not transcript acceptance and must not acknowledge the outbox.
      yield* Effect.scoped(deliver(pending));
      assert.deepEqual((yield* storage.state()).turns, [pending]);
      accepted = true;
      yield* Effect.scoped(deliver(pending));
      assert.deepEqual((yield* storage.state()).turns, []);
      yield* Effect.scoped(deliver(pending));
      assert.deepEqual((yield* storage.state()).turns, []);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          familyStorageHarness().layer,
          environment,
          fakeSessionArchiveStorage({ locate: () => Effect.succeed("active" as const) }),
          makeCakeSessionRuntimesLayer({
            sessionIds: () => Stream.empty,
            catalog: () => Stream.empty,
            catalogEntry: () => Effect.succeed(undefined),
            inspect: () => Effect.succeed(undefined),
            changelog: () => Effect.succeed(""),
            createRuntime: (runtimeOptions) =>
              Effect.succeed({
                ...fakeRuntime(runtimeOptions, () => undefined),
                snapshot: async () => ({
                  ...snapshot,
                  parts: accepted
                    ? projectSessionEntries([
                        {
                          type: "message",
                          id: replyId,
                          parentId: null,
                          timestamp: "2026-01-01T00:00:00.000Z",
                          message: { role: "user", content: reply, timestamp: 1 },
                        },
                      ])
                    : [],
                }),
                listQueuedMessages: async () => ({
                  steering: [],
                  followUp: accepted ? [] : [reply],
                }),
                prompt: async () => {
                  throw new Error("Do not send a fallback for a delivered reply");
                },
              }),
          }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
        ),
      ),
    );
  });

  it.effect(
    "keeps a failed delivery durable and does not replay a persisted receipt after restart",
    () => {
      const harness = familyStorageHarness();
      const transcript: string[] = [];
      let unavailable = true;
      return Effect.gen(function* () {
        const received = yield* Deferred.make<void>();
        const pi = makeCakeSessionRuntimesLayer({
          sessionIds: () => Stream.empty,
          catalog: () => Stream.empty,
          catalogEntry: () => Effect.succeed(undefined),
          inspect: () => Effect.succeed(undefined),
          changelog: () => Effect.succeed(""),
          createRuntime: (runtimeOptions) =>
            Effect.gen(function* () {
              if (unavailable)
                return yield* piSdkError("createRuntime")("Parent temporarily unavailable");
              return {
                ...fakeRuntime(runtimeOptions, () => undefined),
                snapshot: async () => ({
                  ...snapshot,
                  parts: projectSessionEntries(
                    transcript.map((content, index) => ({
                      type: "message",
                      id: String(index),
                      parentId: null,
                      timestamp: "2026-01-01T00:00:00.000Z",
                      message: { role: "user", content, timestamp: index },
                    })),
                  ),
                }),
                prompt: async (text: string, delivery: string) => {
                  assert.equal(delivery, "prompt");
                  transcript.push(text);
                  Deferred.doneUnsafe(received, Effect.void);
                },
              };
            }),
        }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer()));
        const dependencies = Layer.mergeAll(
          environment,
          pi,
          fakeSessionArchiveStorage({ locate: () => Effect.succeed("active" as const) }),
        );
        return yield* Effect.gen(function* () {
          yield* Effect.gen(function* () {
            const storage = yield* SessionFamilyStorage;
            yield* storage.addChild(reservation);
            yield* storage.recordTurn(outcome);
            const result = yield* Effect.result(Effect.scoped(deliver(outcome)));
            assert.equal(result._tag, "Failure");
            assert.equal((yield* storage.state()).turns.length, 1);
            unavailable = false;
            yield* Effect.scoped(deliver(outcome));
            yield* Deferred.await(received);
            const notice = parseCrossSessionMessage(transcript[0] ?? "");
            assert.equal(notice?.metadata.expectsResponse, false);
            assert.equal(notice?.metadata.generatedNotice, true);
            assert.match(notice?.text ?? "", /stopped without replying/);
            // The receipt remains pending until the parent transcript proves delivery.
            assert.equal((yield* storage.state()).turns.length, 1);
          }).pipe(Effect.provide(harness.layer));
          yield* Effect.gen(function* () {
            const storage = yield* SessionFamilyStorage;
            const pending = (yield* storage.state()).turns[0];
            assert.ok(pending);
            yield* Effect.scoped(deliver(pending));
            assert.equal(transcript.length, 1);
            assert.deepEqual((yield* storage.state()).turns, []);
          }).pipe(Effect.provide(familyStorageHarness(harness.files).layer));
        }).pipe(Effect.provide(dependencies));
      });
    },
  );

  it.effect.each([false, true])(
    "replays a substantive family result when a restart lost its explicitly queued reply (legacy correlation: %s)",
    (legacy) =>
      Effect.gen(function* () {
        const received = yield* Deferred.make<string>();
        const restored = {
          ...outcome,
          ...(legacy ? { threadId: "legacy-family", requestMessageId: "legacy-request" } : null),
          replyMessageIds: ["803c90fa-d718-4ecd-97f4-31071609156b"],
          deliveryTurnId: "lost-queue-turn",
          report: {
            outcome: "result" as const,
            text: "The review is complete; the original queued response was not yet delivered.",
          },
        };
        yield* Effect.gen(function* () {
          const storage = yield* SessionFamilyStorage;
          yield* storage.addChild(reservation);
          yield* storage.recordTurn(restored);
          yield* Effect.scoped(deliver(restored));
          const message = parseCrossSessionMessage(yield* Deferred.await(received));
          assert.ok(message);
          assert.ok(message?.text.includes(restored.report.text));
          if (!legacy) {
            assert.equal(message.metadata.threadId, outcome.threadId);
            assert.equal(message.metadata.replyToMessageId, outcome.requestMessageId);
          }
          assert.equal(message?.metadata.expectsResponse, false);
          assert.equal(message?.metadata.generatedNotice, false);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              familyStorageHarness().layer,
              environment,
              fakeSessionArchiveStorage({
                locate: () => Effect.succeed("active" as const),
              }),
              makeCakeSessionRuntimesLayer({
                sessionIds: () => Stream.empty,
                catalog: () => Stream.empty,
                catalogEntry: () => Effect.succeed(undefined),
                inspect: () => Effect.succeed(undefined),
                changelog: () => Effect.succeed(""),
                createRuntime: (options) =>
                  Effect.succeed({
                    ...fakeRuntime(options, () => undefined),
                    prompt: async (text) => {
                      Deferred.doneUnsafe(received, Effect.succeed(text));
                    },
                  }),
              }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
            ),
          ),
        );
      }),
  );

  it.effect(
    "parks a result behind a busy queue-less integration, then admits it once with the report ID",
    () =>
      Effect.gen(function* () {
        const received = yield* Deferred.make<void>();
        let streaming = true;
        const messages: string[] = [];
        yield* Effect.gen(function* () {
          const storage = yield* SessionFamilyStorage;
          yield* storage.addChild(reservation);
          yield* storage.recordTurn(outcome);
          yield* Effect.scoped(deliver(outcome));
          assert.equal((yield* storage.state()).turns[0]?.deliveryTurnId, undefined);
          streaming = false;
          yield* Effect.scoped(deliver(outcome));
          yield* Deferred.await(received);
          const id = parseCrossSessionMessage(messages[0] ?? "")?.metadata.messageId;
          assert.ok(id);
          assert.equal((yield* storage.state()).turns[0]?.deliveryTurnId, id);
          yield* Effect.scoped(deliver(outcome));
          assert.equal(messages.length, 1);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              familyStorageHarness().layer,
              environment,
              fakeSessionArchiveStorage({ locate: () => Effect.succeed("active" as const) }),
              makeCakeSessionRuntimesLayer({
                sessionIds: () => Stream.empty,
                catalog: () => Stream.empty,
                catalogEntry: () => Effect.succeed(undefined),
                inspect: () => Effect.succeed(undefined),
                changelog: () => Effect.succeed(""),
                createRuntime: (runtimeOptions) =>
                  Effect.succeed({
                    ...fakeRuntime(runtimeOptions, () => undefined),
                    snapshot: async () => ({
                      ...snapshot,
                      streaming,
                      integration: "scripted",
                      integrationCapabilities: { receipts: true },
                    }),
                    hasConsumedInput: (id) =>
                      messages.some(
                        (text) => parseCrossSessionMessage(text)?.metadata.messageId === id,
                      ),
                    prompt: async (text: string, delivery: string) => {
                      messages.push(text);
                      assert.equal(delivery, "prompt");
                      Deferred.doneUnsafe(received, Effect.void);
                    },
                  }),
              }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
            ),
          ),
        );
      }),
  );
  it.effect("queues a notice behind active parent work without steering it", () =>
    Effect.gen(function* () {
      const received = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const storage = yield* SessionFamilyStorage;
        yield* storage.addChild(reservation);
        yield* storage.recordTurn(outcome);
        yield* Effect.scoped(deliver(outcome));
        yield* Deferred.await(received);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            familyStorageHarness().layer,
            environment,
            fakeSessionArchiveStorage({ locate: () => Effect.succeed("active" as const) }),
            makeCakeSessionRuntimesLayer({
              sessionIds: () => Stream.empty,
              catalog: () => Stream.empty,
              catalogEntry: () => Effect.succeed(undefined),
              inspect: () => Effect.succeed(undefined),
              changelog: () => Effect.succeed(""),
              createRuntime: (runtimeOptions) =>
                Effect.succeed({
                  ...fakeRuntime(runtimeOptions, () => undefined),
                  snapshot: async () => ({ ...snapshot, streaming: true }),
                  prompt: async (_text: string, delivery: string) => {
                    assert.equal(delivery, "follow-up");
                    Deferred.doneUnsafe(received, Effect.void);
                  },
                }),
            }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
          ),
        ),
      );
    }),
  );

  it.effect("recovers a reservation without a transcript and reports the failed launch", () =>
    Effect.gen(function* () {
      const storage = yield* SessionFamilyStorage;
      yield* storage.addChild(reservation);
      yield* initialize("/sessions", "/resolved", () => Effect.succeed(false));
      assert.deepEqual((yield* storage.list())[0]?.children, []);
      assert.equal((yield* storage.state()).turns[0]?.outcome, "failed");
      yield* initialize("/sessions", "/resolved", () => Effect.succeed(false));
      assert.equal((yield* storage.state()).turns.length, 1);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          familyStorageHarness().layer,
          environment,
          fakeCakeSessionRuntimes({ currentStatus: () => Effect.succeed(undefined) }),
          fakeSessionArchiveStorage({
            locateMany: (ids) => Effect.succeed(new Set(ids.filter((id) => id !== childId))),
          }),
        ),
      ),
    ),
  );

  it.effect("shows a result for a resolved parent on a to-do, without restoring the parent", () =>
    Effect.gen(function* () {
      const storage = yield* SessionFamilyStorage;
      yield* storage.addChild(reservation);
      yield* storage.recordTurn(outcome);
      yield* ensureSession("/project", outcome.sessionId, "Child task", "");
      yield* Effect.scoped(deliver(outcome));
      assert.equal((yield* storage.state()).turns.length, 0);
      const todo = yield* ofSession(outcome.sessionId);
      assert.equal(todo?.needsAttention, true);
      assert.match(todo?.attentionReason ?? "", /^Undelivered: /);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          familyStorageHarness().layer,
          environment,
          fakeSessionArchiveStorage({ locate: () => Effect.succeed("resolved" as const) }),
          fakeCakeSessionRuntimes(),
          projectTodoLayer(),
        ),
      ),
    ),
  );
});
