import { AgentControlTestLive } from "../helpers/agentControlTestLayer";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe } from "vitest";
import * as boards from "../../../src/domain/artifacts/messageBoards";
import * as deliveries from "../../../src/domain/session-families/workboardDeliveries";
import * as families from "../../../src/domain/session-families/sessionFamilies";
import * as chats from "../../../src/domain/conversations/sessionChats";
import { acquireOptions } from "../../../src/domain/project-sessions/projectSessionRuntime";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { makeCakeSessionRuntimesLayer } from "../../../src/services/pi/CakeSessionRuntimes";
import {
  CakeSessionRuntimes,
  SessionRuntimeError,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import {
  RuntimeRecoveryStorage,
  type RuntimeRecoveryRecord,
} from "../../../src/services/storage/RuntimeRecoveryStorage";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";
import { familyStorageHarness } from "../helpers/familyStorageHarness";
import { messageBoardHarness } from "../helpers/messageBoardHarness";
import { makeHeadlessProjectSessionRuntimeMechanismTestLayer } from "./projectSessionRuntimeTestLayer";
import {
  fakeRuntime,
  snapshot,
  makeRuntimeRecoveryStorageTestLayer,
} from "../helpers/piRuntimeFixture";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakePiModels } from "../../helpers/fakes/piModels";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";

const fixture = Effect.fn("BoardDeliveryTest.fixture")(function* (
  settings: {
    busy?: boolean;
    initialAssignment?: boolean;
    failFirstAcquire?: boolean;
    familyFiles?: Map<string, string>;
    boardFiles?: Map<string, string>;
    records?: ReadonlyArray<RuntimeRecoveryRecord>;
    resolved?: boolean;
  } = {},
) {
  const family = familyStorageHarness(settings.familyFiles);
  const board = messageBoardHarness(settings.boardFiles);
  const started = yield* Deferred.make<void>();
  const acquireFailed = yield* Deferred.make<void>();
  let acquireAttempts = 0;
  const release = yield* Deferred.make<void>();
  const lanes: string[] = [];
  const recipients: string[] = [];
  const admitted: Array<{
    text: string;
    internal: RuntimeRecoveryRecord["inputs"][number]["internal"];
  }> = [];
  let busy = settings.busy ?? false;
  let failAcquire = settings.failFirstAcquire ?? false;
  const core = yield* Layer.build(
    Layer.mergeAll(
      AgentControlTestLive,
      makeHeadlessProjectSessionRuntimeMechanismTestLayer(),
      family.layer,
      board.layer,
      SessionCatalogChanges.layer,
      fakeApplicationState({
        snapshot: () => defaultApplicationState(),
        current: () => Effect.succeed(defaultApplicationState()),
      }),
      fakePiModels({ resolve: (model) => Effect.succeed(model) }),
      fakeManagedWorktrees({
        records: () => Effect.succeed([]),
        awaitSetup: () => Effect.void,
      }),
      fakeSessionArchiveStorage({
        locate: () =>
          Effect.succeed(settings.resolved ? ("resolved" as const) : ("active" as const)),
        resolvedProjectEntry: () => Effect.succeed(undefined),
        resolvedProjects: () => Stream.empty,
      }),
      makeCakeSessionRuntimesLayer({
        sessionIds: () => Stream.empty,
        catalog: () => Stream.empty,
        catalogEntry: () => Effect.succeed(undefined),
        inspect: () => Effect.succeed(undefined),
        changelog: () => Effect.succeed(""),
        createRuntime: (setup) =>
          Effect.suspend(() => {
            acquireAttempts++;
            if (failAcquire) {
              failAcquire = false;
              return Deferred.succeed(acquireFailed, undefined).pipe(
                Effect.andThen(
                  Effect.fail(
                    new SessionRuntimeError({ operation: "acquire", message: "Temporary failure" }),
                  ),
                ),
              );
            }
            return Effect.succeed({
              ...fakeRuntime(setup, () => undefined),
              sessionId: setup.sessionId ?? "child",
              get streaming() {
                return busy;
              },
              snapshot: async () => ({
                ...snapshot,
                sessionId: setup.sessionId ?? "child",
                streaming: busy,
              }),
              prompt: async (
                text,
                lane,
                _attachments,
                _markdown,
                _turnId,
                _presentation,
                _title,
                _response,
                internal,
              ) => {
                admitted.push({ text, internal });
                lanes.push(lane);
                recipients.push(setup.sessionId ?? "missing");
                await Effect.runPromise(
                  Deferred.succeed(started, undefined).pipe(
                    Effect.andThen(Deferred.await(release)),
                  ),
                );
              },
            });
          }),
      }).pipe(Layer.provideMerge(makeRuntimeRecoveryStorageTestLayer(settings.records))),
    ),
  );
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.provide(core));
  yield* provide(
    Effect.gen(function* () {
      const storage = yield* SessionFamilyStorage;
      if (!(yield* storage.familyForMember("parent")))
        yield* storage.addChild({
          familyId: "family",
          parentSessionId: "parent",
          parentWorkingDirectory: "/project",
          childSessionId: "child",
          childWorkingDirectory: "/project",
          requestId: "child",
          projectPath: "/project",
          createdAt: "2026-01-01",
          resultDelivery: "ignore",
          ...(settings.initialAssignment ? { assignmentTopic: "child-child" } : null),
        });
      const current = yield* storage.familyForMember("parent");
      assert.ok(current);
      yield* boards.ensureBoard(current);
    }),
  );
  const post = (requestId = "assignment-1") =>
    provide(
      boards.append("parent", {
        requestId,
        event: "assignment",
        audience: ["child"],
        description: "Begin work",
        body: "Implement the agreed slice; report on this board.",
      }),
    );
  const state = () => provide(Context.get(core, SessionFamilyStorage).state());
  const runPass = yield* provide(deliveries.makePass());
  return {
    runPass: () => provide(runPass()),
    boardReads: board.reads,
    discoveryReads: board.discoveryReads,
    provide,
    post,
    state,
    lanes,
    recipients,
    admitted,
    setBusy: (value: boolean) => {
      busy = value;
    },
    started,
    acquireFailed,
    acquireAttempts: () => acquireAttempts,
    release,
    familyFiles: family.files,
    boardFiles: board.files,
  };
});

describe("default board-driven execution", () => {
  it.effect(
    "does no recurring historical board I/O and reads only the appended delivery entry",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.provide(
          Effect.gen(function* () {
            const storage = yield* SessionFamilyStorage;
            for (let i = 1; i < 72; i++)
              yield* storage.addChild({
                familyId: `history-${i}`,
                parentSessionId: `parent-${i}`,
                parentWorkingDirectory: "/project",
                childSessionId: `child-${i}`,
                childWorkingDirectory: "/project",
                requestId: `history-${i}`,
                projectPath: "/project",
                createdAt: "2026-01-01",
              });
            const saved = yield* storage.list();
            let remaining = 1424;
            for (const [index, family] of saved.entries()) {
              const count = Math.ceil(remaining / (saved.length - index));
              remaining -= count;
              const hash = createHash("sha256")
                .update(boards.boardIdFor(family.familyId))
                .digest("hex");
              for (let sequence = 1; sequence <= count; sequence++)
                f.boardFiles.set(
                  `/artifacts/boards/${hash}/entries/${String(sequence).padStart(16, "0")}.json`,
                  JSON.stringify({
                    version: 1,
                    entry: {
                      sequence,
                      authorSessionId: family.parentSessionId,
                      audience: "workgroup",
                      description: "Historical note",
                      body: "Already inactive; no addressed recipient",
                      createdAt: "2026-01-01T00:00:00Z",
                    },
                  }),
                );
            }
          }),
        );
        const before = f.boardReads();
        yield* f.runPass();
        assert.equal(f.boardReads() - before, 1424); // one startup discovery
        const settledReads = f.boardReads();
        const settledDiscovery = f.discoveryReads();
        for (let pass = 0; pass < 10; pass++) yield* f.runPass();
        assert.equal(f.boardReads(), settledReads);
        assert.equal(f.discoveryReads(), settledDiscovery);
        yield* f.post("fresh-after-history");
        const postedReads = f.boardReads();
        yield* f.runPass();
        yield* Deferred.await(f.started);
        assert.equal(f.boardReads() - postedReads, 1);
        assert.deepEqual((yield* f.state()).boardDeliveries?.[0]?.sequences, [21]);
        assert.deepEqual(f.recipients, ["child"]);
      }).pipe(Effect.scoped),
  );

  it.effect("retains failed discovery without needing another append event", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.post();
      const entryPath = [...f.boardFiles.keys()].find((path) => path.includes("/entries/"));
      assert.ok(entryPath);
      const saved = f.boardFiles.get(entryPath);
      assert.ok(saved);
      f.boardFiles.set(entryPath, "invalid JSON");
      yield* f.runPass();
      assert.deepEqual(f.recipients, []);
      assert.equal((yield* f.state()).families[0]?.boardDeliveryThrough, undefined);
      f.boardFiles.set(entryPath, saved);
      yield* f.runPass();
      yield* Deferred.await(f.started);
      assert.deepEqual(f.recipients, ["child"]);
    }).pipe(Effect.scoped),
  );

  it.effect("paces failed delivery retries and keeps a stable batch until idle delivery", () =>
    Effect.gen(function* () {
      const f = yield* fixture({ failFirstAcquire: true });
      yield* f.post();
      yield* f.provide(families.runWorker).pipe(Effect.forkScoped);
      yield* Deferred.await(f.acquireFailed);
      yield* TestClock.adjust(0);
      const pending = (yield* f.state()).boardDeliveries?.[0];
      assert.equal(pending?.status, "pending");
      assert.equal(f.acquireAttempts(), 1);
      yield* TestClock.adjust("999 millis");
      assert.equal(f.acquireAttempts(), 1);
      yield* TestClock.adjust("1 millis");
      yield* Deferred.await(f.started);
      assert.equal(f.acquireAttempts(), 2);
      assert.equal((yield* f.state()).boardDeliveries?.[0]?.turnId, pending?.turnId);
      assert.deepEqual(f.recipients, ["child"]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "restart discovers an append before staging, skips settled history and excludes only the exact initial assignment",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture({ initialAssignment: true });
        yield* f.provide(
          boards.append("parent", {
            audience: ["child"],
            topic: "child-child",
            event: "assignment",
            description: "Initial",
            body: "Owned by creation",
          }),
        );
        yield* f.runPass();
        assert.deepEqual(f.recipients, []);
        assert.equal((yield* f.state()).families[0]?.children[0]?.assignmentSequence, 1);
        const restarted = yield* fixture({ familyFiles: f.familyFiles, boardFiles: f.boardFiles });
        const before = restarted.boardReads();
        yield* restarted.runPass();
        assert.equal(restarted.boardReads(), before);
        // A later correction can reuse the topic, but not creation's exact entry identity.
        yield* restarted.provide(
          boards.append("parent", {
            audience: ["child"],
            topic: "child-child",
            event: "assignment",
            description: "Correction",
            body: "New authorized follow-up",
          }),
        );
        const afterCrash = yield* fixture({ familyFiles: f.familyFiles, boardFiles: f.boardFiles });
        yield* afterCrash.runPass();
        yield* Deferred.await(afterCrash.started);
        assert.deepEqual((yield* afterCrash.state()).boardDeliveries?.[0]?.sequences, [2]);
        assert.deepEqual(afterCrash.recipients, ["child"]);
      }).pipe(Effect.scoped),
  );
  it.effect.each([false, true])(
    "routine family completions stay passive while preserving assignment delivery (busy=%s)",
    (busy) =>
      Effect.gen(function* () {
        const f = yield* fixture({ busy });
        yield* f.provide(
          boards.append("child", {
            audience: ["parent"],
            event: "completion",
            description: "Optional review ready",
            body: "No dependent work is waiting.",
          }),
        );
        yield* f.runPass();
        yield* f.runPass();
        assert.deepEqual(f.lanes, []);
        assert.deepEqual((yield* f.state()).boardDeliveries ?? [], []);
        assert.deepEqual((yield* f.state()).passiveNotices ?? [], []);
        assert.deepEqual((yield* f.state()).coordinatorDigest ?? [], []);
        assert.equal((yield* f.state()).completionInbox?.length, 1);
        const deferredReads = f.boardReads();
        const deferredDiscovery = f.discoveryReads();
        yield* f.runPass();
        assert.equal(f.boardReads(), deferredReads);
        assert.equal(f.discoveryReads(), deferredDiscovery);
        assert.equal(
          (yield* f.provide(boards.readNew("parent", {}, true))).entries[0]?.description,
          "Optional review ready",
        );
        assert.equal((yield* f.provide(boards.readNew("parent"))).entries.length, 1);
        yield* f.post("necessary-follow-up");
        yield* f.runPass();
        if (!busy) {
          yield* Deferred.await(f.started);
          assert.deepEqual(f.recipients, ["child"]);
        }
      }),
  );
  it.effect.each([false, true])(
    "reconciles passive admission and never replays a withdrawn board notice (stop=%s)",
    (stop) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.provide(
          boards.append("child", {
            audience: ["parent"],
            event: "completion",
            description: "Optional review",
            body: "Evidence.",
          }),
        );
        // Recreate the pre-upgrade passive batch, including its matched notice.
        const id = crypto.randomUUID();
        yield* f.provide(
          Effect.gen(function* () {
            const storage = yield* SessionFamilyStorage;
            yield* storage.recordBoardDelivery({
              turnId: id,
              boardId: boards.boardIdFor("family"),
              recipientSessionId: "parent",
              status: "deferred",
              sequences: [1],
              through: 1,
            });
            yield* storage.deferPassiveNotice({
              id,
              recipientSessionId: "parent",
              text: "Old batch",
              crossSession: {
                version: 1,
                messageId: id,
                threadId: id,
                sequence: 1,
                expectsResponse: false,
                sender: { sessionId: "child", title: "Family Workboard", kind: "project-session" },
              },
            });
          }),
        );
        yield* f.provide(
          Effect.gen(function* () {
            const storage = yield* SessionFamilyStorage;
            if (stop) {
              yield* storage.setBoardDeliveryPaused("parent", true);
              yield* deliveries.resumeAfterUserInput("parent");
            } else yield* storage.markPassiveNoticeAdmission([id], "actual-user-turn", true);
          }),
        );
        yield* f.runPass();
        const state = yield* f.state();
        assert.equal(state.boardDeliveries?.[0]?.status, stop ? "canceled" : "notified");
        assert.equal(state.passiveNotices?.[0]?.delivered, true);
        assert.equal(state.passiveNotices?.[0]?.text, "");
        assert.deepEqual((yield* f.provide(boards.readNew("parent", {}, true))).entries, []);
        assert.deepEqual(f.lanes, []);
      }),
  );
  it.effect(
    "preserves preexisting stopped journals across restart and future user resumption",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture({
          records: [
            {
              sessionId: "child",
              workingDirectory: "/project",
              sessionDirectory: "/cake/sessions",
              profile: "ProjectSession",
              transcriptPersisted: true,
              inputs: [],
              state: "stopped",
            },
          ],
        });
        yield* f.post();
        yield* f.runPass();
        assert.deepEqual(f.recipients, []);
        assert.equal((yield* f.state()).boardDeliveries?.[0]?.status, "canceled");
        assert.deepEqual((yield* f.state()).boardDeliveryPaused, ["child"]);
        yield* f.provide(deliveries.resumeAfterUserInput("child"));
        yield* f.runPass();
        assert.deepEqual(f.recipients, []);
      }).pipe(Effect.scoped),
  );
  it.effect(
    "rejects changed correction metadata on a retried append instead of silently dropping it",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.post("unchanged");
        const error = yield* Effect.flip(
          f.provide(
            boards.append("parent", {
              requestId: "unchanged",
              event: "assignment",
              audience: ["child"],
              description: "Begin work",
              body: "Implement the agreed slice; report on this board.",
              topic: "new-topic",
            }),
          ),
        );
        assert.match(error.message, /requestId already belongs/);
      }).pipe(Effect.scoped),
  );
  it.effect("leaves first child admission to create-child but delivers later assignments", () =>
    Effect.gen(function* () {
      const f = yield* fixture({ initialAssignment: true });
      yield* f.provide(
        boards.append("parent", {
          audience: ["child"],
          topic: "child-child",
          description: "Initial assignment",
          body: "Persisted before first admission",
        }),
      );
      yield* f.runPass();
      assert.deepEqual((yield* f.state()).boardDeliveries ?? [], []);
      assert.deepEqual(f.recipients, []);
      yield* f.post();
      yield* f.runPass();
      yield* Deferred.await(f.started);
      assert.deepEqual(f.recipients, ["child"]);
      assert.deepEqual((yield* f.state()).boardDeliveries?.[0]?.sequences, [2]);
    }).pipe(Effect.scoped),
  );
  it.effect(
    "recovers a failed runtime acquisition from the persisted batch without reposting",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture({ failFirstAcquire: true });
        yield* f.post();
        yield* f.runPass();
        const pending = (yield* f.state()).boardDeliveries?.[0];
        assert.equal(pending?.status, "pending");
        assert.ok(pending?.issue);
        assert.deepEqual(f.recipients, []);
        yield* f.runPass();
        yield* Deferred.await(f.started);
        assert.equal((yield* f.state()).boardDeliveries?.[0]?.turnId, pending?.turnId);
        assert.deepEqual(f.recipients, ["child"]);
      }).pipe(Effect.scoped),
  );
  it.effect("idle fallback carries only actions not already supplied during work", () =>
    Effect.gen(function* () {
      const f = yield* fixture({ busy: true });
      const post = yield* f.post("first");
      yield* f.post("second");
      yield* f.runPass();
      yield* f.provide(boards.recordIntake("child", post.boardId, [1], "notifiedAt"));
      f.setBusy(false);
      yield* f.runPass();
      yield* Deferred.await(f.started);
      assert.deepEqual(f.admitted[0]?.internal, {
        _tag: "WorkboardDelivery",
        boardId: post.boardId,
        sequences: [2],
      });
      assert.ok(f.admitted[0]?.text.includes('"sequences":[2]'));
    }),
  );

  it.effect("bounds active batches to twenty and carries newer posts into the next batch", () =>
    Effect.gen(function* () {
      const f = yield* fixture({ busy: true });
      for (let index = 0; index < 25; index++) yield* f.post(`post-${index}`);
      yield* f.runPass();
      const batch = (yield* f.state()).boardDeliveries?.[0];
      assert.equal(batch?.sequences.length, 20);
      assert.equal(batch?.through, 20);
      yield* f.post("newer");
      yield* f.provide(
        boards.recordIntake("child", batch!.boardId, batch!.sequences, "notifiedAt"),
      );
      yield* f.runPass();
      yield* f.runPass();
      const records = (yield* f.state()).boardDeliveries ?? [];
      assert.equal(records.length, 2);
      assert.equal(records[0]?.status, "notified");
      assert.deepEqual(records[1]?.sequences, [21, 22, 23, 24, 25, 26]);
      assert.deepEqual(f.recipients, []);
    }).pipe(Effect.scoped),
  );
  it.effect(
    "coalesces necessary addressed assignments into one durable idle wake and deduplicates append retries",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const a = yield* f.post("a");
        yield* f.post("b");
        yield* f.post("c");
        assert.deepEqual(a.scheduledRecipients, ["child"]);
        yield* f.runPass();
        const state = yield* f.state();
        assert.equal(
          state.boardDeliveries?.[0]?.status,
          "admitted",
          JSON.stringify(state.boardDeliveries),
        );
        yield* Deferred.await(f.started);
        assert.deepEqual(f.lanes, ["follow-up"]);
        assert.deepEqual(state.boardDeliveries?.[0]?.sequences, [1, 2, 3]);
        const origin = {
          _tag: "WorkboardDelivery",
          boardId: state.boardDeliveries?.[0]?.boardId,
          sequences: [1, 2, 3],
        };
        assert.deepEqual(f.admitted[0]?.internal, origin);
        assert.match(f.admitted[0]?.text ?? "", /<system-reminder>\nWorkboard delivery/);
        const journal = yield* f.provide(
          Effect.gen(function* () {
            return yield* (yield* RuntimeRecoveryStorage).get("child");
          }),
        );
        assert.deepEqual(journal?.inputs[0]?.internal, origin);
        assert.equal(journal?.inputs[0]?.turnId, state.boardDeliveries?.[0]?.turnId);
        const again = yield* f.post("a");
        assert.equal(again.entry.sequence, 1);
        yield* f.runPass();
        assert.equal(f.lanes.length, 1);
        const receipts = yield* f.provide(boards.entryReceipts("parent", 1));
        assert.equal(receipts.deliveries?.[0]?.status, "admitted");
        assert.equal(
          receipts.receipts.find((item) => item.sessionId === "child")?.readAt,
          undefined,
        );
      }),
  );

  it.effect(
    "routes every descendant post to the unique family root and explicit recipients once, never the author",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.provide(
          Effect.gen(function* () {
            yield* (yield* SessionFamilyStorage).addChild({
              familyId: "ignored",
              parentSessionId: "child",
              parentWorkingDirectory: "/project",
              childSessionId: "grandchild",
              childWorkingDirectory: "/project",
              requestId: "grandchild",
              projectPath: "/project",
              createdAt: "2026-01-01",
            });
            yield* boards.append("grandchild", {
              event: "assignment",
              audience: ["child", "parent"],
              description: "Update",
              body: "Evidence",
            });
            yield* boards.append("child", {
              audience: "workgroup",
              description: "Result",
              body: "Evidence",
              event: "completion",
            });
          }),
        );
        yield* f.runPass();
        assert.deepEqual(f.recipients.sort(), ["child", "parent"]);
        const records = (yield* f.state()).boardDeliveries;
        assert.deepEqual(
          records?.find((item) => item.recipientSessionId === "parent")?.sequences,
          [1],
        );
        assert.deepEqual(
          records?.find((item) => item.recipientSessionId === "child")?.sequences,
          [1],
        );
        const rootInbox = yield* f.provide(boards.readNew("parent", {}, true));
        assert.deepEqual(
          rootInbox.entries.map((entry) => entry.sequence),
          [1, 2],
        );
      }),
  );

  it.effect(
    "active recipients wait for a non-disruptive model boundary; confirmed inbox intake suppresses an extra wake",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture({ busy: true });
        yield* f.post("a");
        yield* f.post("b");
        yield* f.runPass();
        assert.deepEqual(f.lanes, []);
        assert.match(
          (yield* f.state()).boardDeliveries?.[0]?.issue ?? "",
          /before_agent_start\/turn_end/,
        );
        const inbox = yield* f.provide(boards.readNew("child", {}, true));
        assert.deepEqual(
          inbox.entries.map((entry) => entry.sequence),
          [1, 2],
        );
        // External boundary: observeMessageBoardRequests confirms these only after the
        // real outgoing model stream receives them (covered by message-board-runtime).
        yield* f.provide(boards.recordIntake("child", inbox.boardId, [1, 2], "notifiedAt"));
        yield* f.runPass();
        assert.equal((yield* f.state()).boardDeliveries?.[0]?.status, "notified");
        f.setBusy(false);
        yield* f.runPass();
        assert.deepEqual(f.lanes, []);
      }),
  );

  it.effect(
    "if no next request consumes a staged reminder, becoming idle admits one durable fallback",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture({ busy: true });
        yield* f.post();
        yield* f.runPass();
        assert.deepEqual(f.lanes, []);
        f.setBusy(false);
        yield* f.runPass();
        yield* Deferred.await(f.started);
        yield* f.runPass();
        assert.equal(f.lanes.length, 1);
      }),
  );

  it.effect(
    "coalesces 200 updates without a queue, wake or replay and recovers a later blocker",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        for (let n = 1; n <= 200; n++) {
          const post = yield* f.provide(
            boards.append("child", {
              audience: ["parent"],
              topic: "progress",
              description: "Update " + n,
              body: "Evidence " + n,
            }),
          );
          assert.deepEqual(post.scheduledRecipients, []);
        }
        yield* f.runPass();
        assert.equal(f.acquireAttempts(), 0);
        assert.deepEqual(f.lanes, []);
        const state = yield* f.state();
        assert.deepEqual(state.passiveNotices ?? [], []);
        assert.deepEqual(state.boardDeliveries ?? [], []);
        assert.deepEqual(state.coordinatorDigest ?? [], []);
        const page = yield* f.provide(boards.readNew("parent", {}, true));
        assert.deepEqual(
          page.entries.map((entry) => entry.sequence),
          [200],
        );
        assert.equal(
          (yield* f.provide(boards.current("parent", { view: "history" }))).hasMore,
          true,
        );
        yield* f.provide(boards.recordIntake("parent", page.boardId, [200], "notifiedAt"));
        yield* f.provide(
          boards.append("child", {
            audience: ["parent"],
            topic: "progress",
            description: "Update 200",
            body: "Evidence 200",
          }),
        );
        yield* f.provide(
          boards.append("child", {
            audience: ["parent"],
            event: "blocker",
            description: "Need decision",
            body: "Pick A or B",
          }),
        );
        const reopened = yield* fixture({ familyFiles: f.familyFiles, boardFiles: f.boardFiles });
        yield* reopened.runPass();
        yield* Deferred.await(reopened.started);
        assert.deepEqual(reopened.recipients, ["parent"]);
        assert.deepEqual(
          (yield* reopened.provide(boards.readNew("parent", {}, true))).entries.map(
            (entry) => entry.sequence,
          ),
          [202],
        );
        assert.deepEqual((yield* reopened.state()).boardDeliveries?.[0]?.sequences, [202]);
      }),
    30000,
  );

  it.effect("board/outbox crash gaps and restart keep one stable admitted batch", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.post();
      assert.equal((yield* f.state()).boardDeliveries?.length ?? 0, 0);
      yield* f.runPass();
      yield* Deferred.await(f.started);
      const records = yield* f.provide(
        Effect.gen(function* () {
          return yield* (yield* RuntimeRecoveryStorage).list();
        }),
      );
      const restarted = yield* fixture({
        familyFiles: f.familyFiles,
        boardFiles: f.boardFiles,
        records,
      });
      yield* restarted.runPass();
      assert.deepEqual(restarted.lanes, []);
      assert.equal(
        (yield* restarted.state()).boardDeliveries?.[0]?.turnId,
        (yield* f.state()).boardDeliveries?.[0]?.turnId,
      );
    }),
  );

  it.effect(
    "self posts and untargeted non-root members do not wake; broadcasts notify only the root",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.provide(
          boards.append("parent", {
            audience: ["parent"],
            description: "Own note",
            body: "No echo",
          }),
        );
        yield* f.provide(
          boards.append("parent", {
            audience: "workgroup",
            description: "Broadcast",
            body: "No herd",
          }),
        );
        yield* f.runPass();
        assert.deepEqual(f.lanes, []);
        yield* f.provide(
          boards.append("child", {
            audience: ["child"],
            event: "assignment",
            description: "Self note",
            body: "Root still sees all",
          }),
        );
        yield* f.runPass();
        assert.deepEqual(f.recipients, ["parent"]);
      }),
  );

  it.effect(
    "explicit stop remains authoritative; new user resumption permits future posts, not old canceled batches",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.post();
        yield* f.provide(
          Effect.gen(function* () {
            yield* (yield* CakeSessionRuntimes).acquire(
              yield* acquireOptions({
                sessionId: "child",
                newSession: false,
                location: {
                  projectPath: "/project",
                  projectName: "Project",
                  workingDirectory: "/project",
                  sessionDirectory: "/cake/sessions",
                  resolvedSessionDirectory: "/cake/resolved",
                },
              }),
            );
            yield* chats.abort({ sessionId: "child", stop: { by: "user" } });
          }),
        );
        yield* f.post("after-stop");
        yield* f.runPass();
        assert.deepEqual(f.lanes, []);
        assert.ok((yield* f.state()).boardDeliveries?.every((item) => item.status === "canceled"));
        yield* f.provide(deliveries.resumeAfterUserInput("child"));
        yield* f.runPass();
        assert.deepEqual(f.lanes, []);
        assert.deepEqual((yield* f.provide(boards.readNew("child", {}, true))).entries, []);
        assert.equal((yield* f.provide(boards.readNew("child"))).entries.length, 2);
        yield* f.post("future");
        yield* f.runPass();
        yield* Deferred.await(f.started);
        assert.equal(f.lanes.length, 1);
      }),
  );

  it.effect.each(["canceled", "resolved"] as const)("never resurrects %s board batches", (mode) =>
    Effect.gen(function* () {
      const f = yield* fixture({ resolved: mode === "resolved", busy: true });
      yield* f.post();
      yield* f.runPass();
      if (mode === "canceled")
        yield* f.provide(
          Effect.gen(function* () {
            const delivery = (yield* (yield* SessionFamilyStorage).state()).boardDeliveries?.[0];
            assert.ok(delivery);
            yield* (yield* RuntimeRecoveryStorage).update({
              sessionId: "child",
              workingDirectory: "/project",
              sessionDirectory: "/cake/sessions",
              profile: "ProjectSession",
              transcriptPersisted: true,
              inputs: [],
              state: "complete",
              canceledInputIds: [delivery.turnId],
            });
          }),
        );
      f.setBusy(false);
      yield* f.runPass();
      yield* f.runPass();
      assert.deepEqual(f.lanes, []);
      assert.equal((yield* f.state()).boardDeliveries?.[0]?.status, "canceled");
    }),
  );
});
