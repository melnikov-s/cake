import { milestones } from "../../helpers/milestones";
import { sessionNotificationEntries } from "../../../src/contracts/cake-chats/session-digest-reminder";
import { AgentControlTestLive } from "../helpers/agentControlTestLayer";
import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe } from "vitest";
import * as batches from "../../../src/domain/session-families/updateBatches";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import * as chats from "../../../src/domain/conversations/sessionChats";
import { acquireOptions } from "../../../src/domain/project-sessions/projectSessionRuntime";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import {
  UPDATE_BATCH_CACHE_MARGIN_MS,
  UPDATE_BATCH_WINDOW_MS,
  splitUpdateBatchReminder,
  updateBatchDueAt,
} from "../../../src/contracts/conversations/update-batch";
import type { SessionContextMetadata } from "../../../src/contracts/conversations/session-context-metadata";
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
import { splitContextReminders } from "../../../src/services/pi/runtime/session-context-reminders";
import { encodeCrossSessionMessage } from "../../../src/contracts/conversations/cross-session-message";
import { withoutPassiveNotices } from "../../../src/contracts/conversations/internal-input";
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

const START = Date.parse("2026-03-01T12:00:00.000Z");
const location = {
  projectPath: "/project",
  projectName: "Project",
  workingDirectory: "/project",
  sessionDirectory: "/cake/sessions",
  resolvedSessionDirectory: "/cake/resolved",
};

/** An Anthropic 5-minute cache written `ageMs` before START. */
const warmCache = (ageMs: number): SessionContextMetadata => ({
  estimatedTokens: 1000,
  lastModelActivityAt: new Date(START - ageMs).toISOString(),
  cacheObservation: {
    provider: "anthropic",
    observedAt: new Date(START - ageMs).toISOString(),
    readTokens: 0,
    writeTokens: 100,
    write1hTokens: 0,
  },
});

const fixture = Effect.fn("UpdateBatchTest.fixture")(function* (
  settings: {
    busy?: boolean;
    hold?: boolean;
    cache?: SessionContextMetadata;
    familyFiles?: Map<string, string>;
    records?: ReadonlyArray<RuntimeRecoveryRecord>;
    resolved?: boolean;
    unavailable?: () => boolean;
  } = {},
) {
  const family = familyStorageHarness(settings.familyFiles);
  const board = messageBoardHarness();
  const release = yield* Deferred.make<void>();
  const written = milestones();
  const started = yield* Deferred.make<void>();
  const admitted: Array<{
    text: string;
    lane: string;
    internal: RuntimeRecoveryRecord["inputs"][number]["internal"];
  }> = [];
  let busy = settings.busy ?? false;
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
        inspect: (target) =>
          Effect.succeed({
            workspacePath: target.workingDirectory,
            sessionId: target.sessionId ?? "parent",
            sessionFile: "/cake/sessions/parent.jsonl",
            parts: [],
            ...(settings.cache ? { contextMetadata: settings.cache } : null),
          }),
        changelog: () => Effect.succeed(""),
        createRuntime: (setup) => {
          if (settings.unavailable?.())
            return Effect.fail(
              new SessionRuntimeError({ operation: "create", message: "Runtime unavailable" }),
            );
          return Effect.succeed({
            ...fakeRuntime(setup, () => undefined),
            sessionId: setup.sessionId ?? "parent",
            get streaming() {
              return busy;
            },
            snapshot: async () => ({
              ...snapshot,
              sessionId: setup.sessionId ?? "parent",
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
              admitted.push({ text, lane, internal });
              Deferred.doneUnsafe(started, Effect.void);
              if (settings.hold) await Effect.runPromise(Deferred.await(release));
            },
          });
        },
      }).pipe(
        Layer.provideMerge(makeRuntimeRecoveryStorageTestLayer(settings.records, written.changed)),
      ),
    ),
  );
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.provide(core));
  const storage = Context.get(core, SessionFamilyStorage);
  yield* provide(
    Effect.gen(function* () {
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
          resultDelivery: "notification",
        });
    }),
  );
  const notice = (label: string) => {
    const id = crypto.randomUUID();
    return provide(
      storage.deferPassiveNotice({
        id,
        recipientSessionId: "parent",
        text: label,
        crossSession: {
          version: 1,
          messageId: id,
          threadId: id,
          sequence: 1,
          expectsResponse: false,
          resultDelivery: "ignore",
          sender: { sessionId: "other", title: "Other session", kind: "project-session" },
        },
      }),
    ).pipe(Effect.as(id));
  };
  /** A notification-mode child result settled into the parent's digest inbox. */
  const result = (summary: string) => {
    const turnId = crypto.randomUUID();
    return provide(
      Effect.gen(function* () {
        yield* storage.recordTurn({
          sessionId: "child",
          senderSessionId: "parent",
          turnId,
          requestMessageId: turnId,
          threadId: turnId,
          reported: false,
          outcome: "complete",
          resultDelivery: "notification",
        });
        yield* storage.digestNotice(turnId, {
          id: turnId,
          coordinatorSessionId: "parent",
          sessionId: "child",
          title: "Child task",
          status: "completed",
          summary,
          reportedAt: new Date(START).toISOString(),
        });
      }),
    ).pipe(Effect.as(turnId));
  };
  const deliver = yield* provide(batches.makePass());
  const pass = () => provide(deliver());
  const state = () => provide(storage.state());
  const batch = () =>
    state().pipe(
      Effect.map((document) =>
        document.updateBatches?.find((item) => item.recipientSessionId === "parent"),
      ),
    );
  const userMessage = (
    text: string,
    origin: "human" | "application" = "human",
    actionable = false,
  ) =>
    provide(
      Effect.scoped(
        Effect.gen(function* () {
          yield* (yield* CakeSessionRuntimes).acquire(
            yield* acquireOptions({ location, sessionId: "parent", newSession: false }),
          );
          yield* chats.deliver(
            {
              sessionId: "parent",
              text,
              attachments: [],
              renderUserMessageAsMarkdown: false,
              ...(actionable
                ? {
                    crossSession: {
                      version: 1 as const,
                      messageId: crypto.randomUUID(),
                      threadId: crypto.randomUUID(),
                      sequence: 1,
                      expectsResponse: true,
                      resultDelivery: "reply" as const,
                      sender: {
                        sessionId: "other",
                        title: "Other session",
                        kind: "project-session" as const,
                      },
                    },
                  }
                : null),
            },
            "prompt",
            origin,
          );
        }),
      ),
    );
  const records = () =>
    provide(
      Effect.gen(function* () {
        return yield* (yield* RuntimeRecoveryStorage).list();
      }),
    );
  return {
    provide,
    storage,
    notice,
    result,
    pass,
    state,
    batch,
    userMessage,
    records,
    admitted,
    release,
    written,
    started,
    familyFiles: family.files,
    familyWrites: family.writes,
    setRecord: (record: RuntimeRecoveryRecord) =>
      provide(Effect.flatMap(RuntimeRecoveryStorage, (recovery) => recovery.update(record))),
    setBusy: (value: boolean) => {
      busy = value;
    },
  };
});

const advance = (ms: number) => TestClock.adjust(`${ms} millis`);

describe("updateBatchDueAt", () => {
  it("uses the 5-minute window for unknown or expired caches", () => {
    assert.equal(updateBatchDueAt(START, undefined, START), Date.parse("2026-03-01T12:05:00.000Z"));
    assert.equal(updateBatchDueAt(START, START - 1, START), Date.parse("2026-03-01T12:05:00.000Z"));
  });
  it("delivers shortly before an earlier cache expiry", () => {
    const expiry = START + 2 * 60_000;
    assert.equal(updateBatchDueAt(START, expiry, START), Date.parse("2026-03-01T12:01:30.000Z"));
  });
  it("keeps the window when the cache outlives it", () => {
    assert.equal(
      updateBatchDueAt(START, START + 60 * 60_000, START),
      Date.parse("2026-03-01T12:05:00.000Z"),
    );
  });
  it("delivers immediately when the cache expires within the margin", () => {
    assert.equal(updateBatchDueAt(START, START + 10_000, START), START);
  });
});

describe("timed batch delivery", () => {
  it.effect(
    "held attention results neither schedule batches nor ride on unrelated user input",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.provide(
          f.storage.deferReferenceNotice({
            id: "held-report",
            recipientSessionId: "parent",
            attentionTodoId: "todo",
            text: "HELD_FINAL_RESULT",
          }),
        );
        yield* f.pass();
        yield* advance(10 * 60_000);
        yield* f.pass();
        assert.equal(yield* f.batch(), undefined);
        assert.equal(f.admitted.length, 0);
        yield* f.userMessage("Keep planning");
        assert.equal(f.admitted.length, 1);
        assert.ok(!f.admitted[0]?.text.includes("HELD_FINAL_RESULT"));
        assert.equal((yield* f.state()).deferredReferences?.[0]?.admissions, undefined);
        const reopened = yield* fixture({ familyFiles: f.familyFiles });
        yield* reopened.pass();
        assert.equal(yield* reopened.batch(), undefined);
        assert.equal(reopened.admitted.length, 0);
        assert.equal((yield* reopened.state()).deferredReferences?.[0]?.attentionTodoId, "todo");
      }),
  );

  it.effect(
    "keeps backend auto-merge outcomes quiet until user input and deduplicates their receipts",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const f = yield* fixture();
        yield* f.provide(
          Effect.gen(function* () {
            yield* f.storage.recordAutoMerge({
              id: "auto",
              sessionId: "child",
              coordinatorSessionId: "parent",
              workspacePath: "/project",
              epoch: "enabled",
              runId: "run",
              commit: "a".repeat(40),
              state: "landing",
              readyToMerge: true,
            });
            const outcome = {
              targetBranch: "main",
              landedCommit: "b".repeat(40),
              merged: true,
              resolutionSucceeded: true,
              message: "Confirmed merge and resolution",
            };
            yield* f.storage.updateAutoMerge("auto", "landed", outcome.message, outcome);
            yield* f.storage.discardUpdates("child");
          }),
        );
        yield* f.pass();
        yield* advance(10 * 60_000);
        yield* f.pass();
        assert.equal(f.admitted.length, 0);
        assert.equal(yield* f.batch(), undefined);
        yield* f.userMessage("What changed?");
        assert.equal(f.admitted.length, 1);
        assert.match(f.admitted[0]?.text ?? "", /<system-reminder>/);
        assert.match(f.admitted[0]?.text ?? "", /cake:\/\/session\/child/);
        const [entry] = sessionNotificationEntries(f.admitted[0]?.text ?? "");
        assert.equal(entry?.autoMergeOutcome?.targetBranch, "main");
        assert.equal(entry?.autoMergeOutcome?.landedCommit, "b".repeat(40));
        assert.equal(entry?.autoMergeOutcome?.resolutionSucceeded, true);
        assert.match(f.admitted[0]?.text ?? "", /Merged and resolved/);
        yield* f.pass();
        assert.equal((yield* f.state()).coordinatorDigest?.length, 0);
      }),
  );

  it.effect("delivers a passive message to an open Side Chat on its next human input", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const f = yield* fixture();
      yield* f.provide(
        Effect.gen(function* () {
          yield* (yield* CakeSessionRuntimes).acquire({
            profile: { _tag: "DiscussionSession" },
            runtime: {
              sessionId: "parent",
              cwd: "/project",
              agentDir: "/cake",
              sessionDir: "/cake/discussions",
              directSessionDir: true,
              requestUi: async () => undefined,
            },
          });
        }),
      );
      yield* f.notice("Parent FYI");
      yield* f.pass();
      assert.equal(yield* f.batch(), undefined);
      const handle = yield* f.provide(
        Effect.gen(function* () {
          return yield* (yield* CakeSessionRuntimes).acquireSession("parent");
        }),
      );
      assert.equal(handle.profile, "DiscussionSession");
      assert.equal((yield* handle.snapshot()).streaming, false);
      assert.deepEqual(yield* handle.currentTurnIds(), []);
      assert.equal(f.admitted.length, 0);
      yield* advance(UPDATE_BATCH_WINDOW_MS);
      yield* f.pass();
      assert.equal(f.admitted.length, 0);
      yield* f.provide(
        chats.deliver(
          {
            sessionId: "parent",
            text: "My Side Chat question",
            attachments: [],
            renderUserMessageAsMarkdown: false,
          },
          "prompt",
          "human",
        ),
      );
      yield* Deferred.await(f.started);
      assert.equal(f.admitted.length, 1);
      assert.equal(f.admitted[0]?.internal?._tag, "UserWithReminders");
      assert.ok(f.admitted[0]?.text.includes("Parent FYI"));
    }),
  );
  it.effect("batches results on their own deadline and carries FYIs only on human input", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const f = yield* fixture({ cache: warmCache(3 * 60_000) });
      yield* f.notice("First FYI");
      yield* f.pass();
      assert.equal(yield* f.batch(), undefined);
      yield* advance(5 * 60_000);
      yield* f.pass();
      assert.equal(f.admitted.length, 0);

      yield* f.result("Tests pass");
      yield* f.pass();
      const due = START + 10 * 60_000;
      assert.equal((yield* f.batch())?.dueAt, new Date(due).toISOString());
      yield* f.notice("Second FYI");
      yield* advance(UPDATE_BATCH_WINDOW_MS - 1);
      yield* f.pass();
      assert.equal(f.admitted.length, 0);
      yield* advance(1);
      yield* f.pass();
      const [turn] = f.admitted;
      assert.equal(turn?.lane, "follow-up");
      assert.equal(turn?.internal?._tag, "UpdateBatch");
      assert.deepEqual(turn?.internal?.notices, []);
      assert.match(turn.text, /Tests pass/);
      assert.ok(!turn.text.includes("FYI"));
      const shown = splitContextReminders(turn.text);
      assert.equal(shown.text, "");
      assert.deepEqual(
        shown.reminders.map((item) => item.title),
        ["Cake · session updates", "Cake · batched updates"],
      );
      assert.deepEqual((yield* f.state()).coordinatorDigest, []);
      assert.ok((yield* f.state()).passiveNotices?.every((item) => !item.delivered));

      yield* f.userMessage("Automated continuation", "application");
      yield* f.userMessage("Actionable cross-session message", "application", true);
      assert.equal(f.admitted.length, 3);
      assert.ok(f.admitted.slice(1).every((input) => !input.text.includes("FYI")));
      yield* f.userMessage("My human message");
      const origin = f.admitted[3]?.internal;
      assert.ok(origin?._tag === "UserWithReminders");
      assert.deepEqual(
        origin.notices.map((notice) => notice.text),
        ["First FYI", "Second FYI"],
      );
      yield* f.userMessage("Next human message");
      assert.ok(!f.admitted[4]?.text.includes("FYI"));
      assert.ok((yield* f.state()).passiveNotices?.every((item) => item.delivered));
      yield* f.pass();
      assert.equal(yield* f.batch(), undefined);
    }),
  );

  it.effect("fires shortly before a warm cache expires when that comes first", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      // Written 3 minutes ago: the 5-minute cache expires in 2 minutes.
      const f = yield* fixture({ cache: warmCache(3 * 60_000) });
      yield* f.result("Report");
      yield* f.pass();
      const due = START + 2 * 60_000 - UPDATE_BATCH_CACHE_MARGIN_MS;
      assert.equal((yield* f.batch())?.dueAt, new Date(due).toISOString());
      yield* advance(due - START - 1);
      yield* f.pass();
      assert.equal(f.admitted.length, 0);
      yield* advance(1);
      yield* f.pass();
      assert.equal(f.admitted.length, 1);
    }),
  );

  it.effect("falls back to the 5-minute window when the cache already expired", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const f = yield* fixture({ cache: warmCache(10 * 60_000) });
      yield* f.result("Report");
      yield* f.pass();
      assert.equal(
        (yield* f.batch())?.dueAt,
        new Date(START + UPDATE_BATCH_WINDOW_MS).toISOString(),
      );
    }),
  );

  it.effect("a user message carries the batch and cancels its timer", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const f = yield* fixture();
      yield* f.notice("FYI");
      yield* f.result("Ready for review");
      yield* f.pass();
      assert.ok(yield* f.batch());
      yield* advance(60_000);
      yield* f.userMessage("What changed?");
      assert.equal(f.admitted.length, 1);
      assert.match(f.admitted[0]!.text, /What changed\?/);
      assert.match(f.admitted[0]!.text, /Ready for review/);
      assert.equal(f.admitted[0]!.internal?._tag, "UserWithReminders");
      assert.equal(yield* f.batch(), undefined);
      yield* advance(UPDATE_BATCH_WINDOW_MS);
      yield* f.pass();
      assert.equal(f.admitted.length, 1);

      // A later item starts a fresh window rather than reusing the cancelled deadline.
      yield* f.notice("Later FYI");
      yield* f.pass();
      assert.equal(yield* f.batch(), undefined);
      yield* f.result("Later report");
      yield* f.pass();
      const now = START + 60_000 + UPDATE_BATCH_WINDOW_MS;
      assert.equal((yield* f.batch())?.openedAt, new Date(now).toISOString());
    }),
  );

  it.effect("waits behind active work, absorbs later items and never steers", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const f = yield* fixture({ busy: true });
      yield* f.result("Before");
      yield* f.pass();
      yield* advance(UPDATE_BATCH_WINDOW_MS);
      yield* f.pass();
      assert.equal(f.admitted.length, 0);
      yield* f.result("While busy");
      yield* advance(60_000);
      yield* f.pass();
      assert.equal(f.admitted.length, 0);
      f.setBusy(false);
      yield* f.pass();
      assert.equal(f.admitted.length, 1);
      assert.equal(f.admitted[0]!.lane, "follow-up");
      assert.match(f.admitted[0]!.text, /Before/);
      assert.match(f.admitted[0]!.text, /While busy/);
    }),
  );

  it.effect("items arriving during an in-flight batch open the next batch", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const f = yield* fixture({ hold: true });
      yield* f.result("First");
      yield* f.pass();
      yield* advance(UPDATE_BATCH_WINDOW_MS);
      yield* f.pass();
      assert.equal(f.admitted.length, 1);
      // The batch turn is still running.
      yield* f.result("During");
      yield* f.pass();
      const next = yield* f.batch();
      assert.equal(next?.turnId, undefined);
      assert.equal(next?.dueAt, new Date(START + 2 * UPDATE_BATCH_WINDOW_MS).toISOString());
      yield* advance(UPDATE_BATCH_WINDOW_MS);
      yield* f.pass();
      assert.equal(f.admitted.length, 1, "never runs beside the in-flight batch turn");
      yield* Deferred.succeed(f.release, undefined);
      yield* f.written.until(f.records(), (records) =>
        records.every((record) => !record.inputs.length),
      );
      yield* f.pass();
      assert.equal(f.admitted.length, 2);
      assert.match(f.admitted[1]!.text, /During/);
    }),
  );

  it.effect("an open timer survives restart and keeps its original deadline", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const f = yield* fixture();
      yield* f.result("Retained result");
      yield* f.pass();
      const opened = yield* f.batch();
      yield* advance(4 * 60_000);
      const restarted = yield* fixture({ familyFiles: f.familyFiles });
      yield* restarted.pass();
      assert.deepEqual(yield* restarted.batch(), opened);
      assert.equal(restarted.admitted.length, 0);
      yield* advance(60_000);
      yield* restarted.pass();
      assert.equal(restarted.admitted.length, 1);
    }),
  );

  it.effect("closes an obsolete FYI-only timer without losing or sending the notice", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const f = yield* fixture({ cache: warmCache(3 * 60_000) });
      yield* f.notice("Old FYI");
      yield* f.provide(
        f.storage.saveUpdateBatch({
          recipientSessionId: "parent",
          openedAt: new Date(START).toISOString(),
          dueAt: new Date(START + 90_000).toISOString(),
          turnId: crypto.randomUUID(),
        }),
      );
      yield* advance(90_000);
      yield* f.pass();
      assert.equal(yield* f.batch(), undefined);
      assert.equal(f.admitted.length, 0);
      assert.equal((yield* f.state()).passiveNotices?.[0]?.text, "Old FYI");
    }),
  );

  it.effect("a restart after admission reconciles the batch instead of sending it twice", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const f = yield* fixture({ hold: true });
      const id = yield* f.notice("FYI");
      yield* f.result("Done");
      yield* f.pass();
      yield* advance(UPDATE_BATCH_WINDOW_MS);
      yield* f.pass();
      assert.equal(f.admitted.length, 1);
      const turnId = (yield* f.records())[0]?.inputs[0]?.turnId;
      assert.ok(turnId);
      // Simulate a crash after Pi journaled the input but before Cake settled the batch.
      yield* f.provide(
        Effect.gen(function* () {
          yield* f.storage.saveUpdateBatch({
            recipientSessionId: "parent",
            openedAt: new Date(START).toISOString(),
            dueAt: new Date(START).toISOString(),
            turnId,
          });
          yield* f.storage.markPassiveNoticeAdmission([id], turnId);
        }),
      );
      const restarted = yield* fixture({
        familyFiles: f.familyFiles,
        records: yield* f.records(),
        busy: false,
      });
      yield* restarted.pass();
      assert.equal(restarted.admitted.length, 0);
      const state = yield* restarted.state();
      assert.equal(state.updateBatches?.length ?? 0, 0);
      assert.deepEqual(state.coordinatorDigest, []);
      // An old FYI-only attempt isn't a reason to open a runtime. Its durable
      // input receipt is reconciled at the next genuine human admission.
      yield* restarted.userMessage("My actual follow-up");
      assert.equal(restarted.admitted.length, 1);
      assert.ok(!restarted.admitted[0]?.text.includes("FYI"));
      assert.ok((yield* restarted.state()).passiveNotices?.every((item) => item.delivered));
    }),
  );

  it.effect("reconciles an accepted batch by exact page IDs without a native digest index", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const f = yield* fixture();
      const digest = yield* f.result("Finished before disconnect");
      yield* f.provide(
        f.storage.deferReferenceNotice({
          id: "report-a",
          recipientSessionId: "parent",
          text: "First report",
        }),
      );
      const turnId = crypto.randomUUID();
      yield* f.provide(
        f.storage.saveUpdateBatch({
          recipientSessionId: "parent",
          openedAt: new Date(START).toISOString(),
          dueAt: new Date(START).toISOString(),
          turnId,
          digestIds: [digest],
          reportIds: ["report-a"],
        }),
      );
      const restarted = yield* fixture({
        familyFiles: f.familyFiles,
        records: [
          {
            sessionId: "parent",
            workingDirectory: "/project",
            sessionDirectory: "/cake/sessions",
            profile: "ProjectSession",
            transcriptPersisted: true,
            state: "active",
            inputs: [
              { turnId, text: "accepted", delivery: "prompt", attachments: [], markdown: false },
            ],
          },
        ],
      });
      yield* restarted.pass();
      yield* restarted.pass();
      const state = yield* restarted.state();
      assert.equal(state.deferredReferences?.[0]?.admissions, 1);
      assert.deepEqual(state.coordinatorDigest, []);
      assert.equal(yield* restarted.batch(), undefined);
      assert.equal(restarted.admitted.length, 0);
    }),
  );
  it.effect("quiet worker reports join the batch once and stay pending until acknowledged", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const f = yield* fixture();
      yield* f.provide(
        f.storage.deferReferenceNotice({
          id: "report-1",
          recipientSessionId: "parent",
          text: "Worker finished the audit.",
        }),
      );
      yield* f.pass();
      yield* advance(UPDATE_BATCH_WINDOW_MS);
      yield* f.pass();
      assert.equal(f.admitted.length, 1);
      assert.match(f.admitted[0]!.text, /Worker finished the audit/);
      const state = yield* f.state();
      assert.equal(state.deferredReferences?.[0]?.admissions, 1);
      // Admitted once: the retained obligation does not rearm another timer.
      yield* f.pass();
      assert.equal(yield* f.batch(), undefined);
    }),
  );

  it.effect("a stopped conversation's batch waits without a write and leaves once it can", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const stopped: RuntimeRecoveryRecord = {
        sessionId: "parent",
        workingDirectory: "/project",
        sessionDirectory: "/cake/sessions",
        profile: "ProjectSession",
        transcriptPersisted: true,
        inputs: [],
        state: "stopped",
      };
      const f = yield* fixture({ records: [stopped] });
      yield* f.notice("FYI");
      yield* f.result("Waiting report");
      yield* f.pass();
      const opened = yield* f.batch();
      const writes = f.familyWrites();
      yield* advance(UPDATE_BATCH_WINDOW_MS);
      for (let minute = 0; minute < 10; minute++) {
        yield* f.pass();
        yield* advance(60_000);
      }
      assert.equal(f.admitted.length, 0);
      assert.deepEqual(yield* f.batch(), opened);
      assert.equal(f.familyWrites(), writes);

      yield* f.setRecord({ ...stopped, state: "complete" });
      yield* f.pass();
      assert.equal(f.admitted.length, 1);
      assert.match(f.admitted[0]!.text, /Waiting report/);
      assert.equal(yield* f.batch(), undefined);
    }),
  );

  it.effect("retries an unavailable conversation once a minute without a write", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      let attempts = 0;
      let unavailable = true;
      const f = yield* fixture({
        unavailable: () => {
          if (unavailable) attempts++;
          return unavailable;
        },
      });
      yield* f.result("Waiting report");
      yield* f.pass();
      const writes = f.familyWrites();
      yield* advance(UPDATE_BATCH_WINDOW_MS);
      yield* f.pass();
      const perDelivery = attempts;
      assert.ok(perDelivery > 0);
      yield* advance(59_999);
      yield* f.pass();
      assert.equal(attempts, perDelivery);
      yield* advance(1);
      yield* f.pass();
      assert.equal(attempts, 2 * perDelivery);
      assert.equal(f.familyWrites(), writes);

      unavailable = false;
      yield* advance(60_000);
      yield* f.pass();
      assert.equal(f.admitted.length, 1);
      assert.equal(yield* f.batch(), undefined);
    }),
  );
});

describe("resolved recipients", () => {
  it.effect.each([
    { name: "a merge", merged: true },
    { name: "a failed merge", merged: false },
  ])("tells Project Chat quietly of $name that an ended automation run delegated", ({ merged }) =>
    Effect.gen(function* () {
      const f = yield* fixture({ resolved: true });
      const outcome = {
        targetBranch: "main",
        merged,
        resolutionSucceeded: merged,
        message: merged ? "Auto-merged and resolved" : "Target dirty",
      };
      yield* f.provide(
        Effect.gen(function* () {
          const storage = yield* SessionFamilyStorage;
          yield* storage.registerPurpose({
            sessionId: "worker",
            projectPath: "/project",
            purpose: "delegated",
            createdPurpose: "delegated",
          });
          yield* storage.recordAutoMerge({
            id: "turn",
            sessionId: "worker",
            workspacePath: "/worker",
            projectPath: "/project",
            commit: "a".repeat(40),
            runId: "run",
            epoch: "epoch",
            state: "ready",
            readyToMerge: true,
            title: "Update the changelog",
            coordinatorSessionId: "parent",
          });
          yield* storage.updateAutoMerge("turn", merged ? "landed" : "failed", "Done", outcome);
        }),
      );
      yield* f.pass();
      yield* advance(UPDATE_BATCH_WINDOW_MS);
      yield* f.pass();
      const state = yield* f.provide(Effect.flatMap(SessionFamilyStorage, (item) => item.state()));
      assert.deepEqual(
        state.coordinatorDigest?.map(({ coordinatorSessionId, title, userInputOnly }) => ({
          coordinatorSessionId,
          title,
          userInputOnly,
        })),
        [
          {
            coordinatorSessionId: projectChatSessionId("/project"),
            title: "Update the changelog",
            userInputOnly: true,
          },
        ],
      );
      assert.deepEqual(f.admitted, []);
      assert.deepEqual(state.updateBatches ?? [], []);
    }),
  );

  it.effect("drops a resolved conversation's waiting updates instead of holding them", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const f = yield* fixture({ resolved: true });
      yield* f.notice("FYI");
      yield* f.result("Child finished");
      yield* f.pass();
      assert.ok(yield* f.batch());
      yield* advance(UPDATE_BATCH_WINDOW_MS);
      yield* f.pass();
      assert.equal(f.admitted.length, 0);
      const state = yield* f.state();
      assert.equal(yield* f.batch(), undefined);
      assert.deepEqual(
        (state.passiveNotices ?? []).filter((notice) => !notice.delivered),
        [],
      );
      assert.deepEqual(state.coordinatorDigest ?? [], []);
      // Nothing is left to reopen a timer.
      yield* f.pass();
      assert.equal(yield* f.batch(), undefined);
    }),
  );
});

describe("worker report presentation", () => {
  it.effect.each(["next-user", "timer"] as const)(
    "records sender content once without changing admission policy (%s)",
    (timing) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const f = yield* fixture();
        yield* f.provide(
          f.storage.deferReferenceNotice({
            id: "report-1",
            recipientSessionId: "parent",
            text: "## Findings\n\n**Exact evidence**",
            source: {
              kind: "subagent",
              handleId: "worker-1",
              sessionId: "private-pi",
              task: "Investigate attribution",
              status: "complete",
              messageId: "answer",
            },
          }),
        );
        const reportId = crypto.randomUUID();
        yield* f.provide(
          f.storage.deferReferenceNotice({
            id: reportId,
            recipientSessionId: "parent",
            text: encodeCrossSessionMessage("Session report", {
              version: 1,
              messageId: reportId,
              threadId: reportId,
              sequence: 1,
              expectsResponse: false,
              resultDelivery: "ignore",
              sender: { sessionId: "other", title: "Other session", kind: "project-session" },
            }),
          }),
        );
        yield* f.notice("Passive FYI");
        yield* f.pass();
        assert.equal(f.admitted.length, 0);
        if (timing === "next-user") yield* f.userMessage("My actual question");
        else {
          yield* advance(UPDATE_BATCH_WINDOW_MS);
          yield* f.pass();
        }
        assert.equal(f.admitted.length, 1);
        const origin = f.admitted[0]?.internal;
        assert.equal(origin?._tag, timing === "next-user" ? "UserWithReminders" : "UpdateBatch");
        assert.ok(origin?._tag === "UserWithReminders" || origin?._tag === "UpdateBatch");
        assert.equal(origin.updates?.[0]?.text, "## Findings\n\n**Exact evidence**");
        assert.equal(origin.updates?.[0]?.source.title, "Investigate attribution");
        assert.ok(origin.updates?.[0]?.source.href.includes("?message=answer"));
        assert.equal(origin.notices.length, timing === "next-user" ? 1 : 0);
        assert.equal(origin.reportNotices?.[0]?.text, "Session report");
        assert.equal(
          splitContextReminders(withoutPassiveNotices(f.admitted[0]!.text, origin)).text,
          timing === "next-user" ? "My actual question" : "",
        );
        if (origin._tag === "UserWithReminders")
          assert.equal(origin.userText, "My actual question");
        assert.equal((yield* f.state()).deferredReferences?.[0]?.admissions, 1);
        yield* f.pass();
        assert.equal(yield* f.batch(), undefined);
        yield* f.userMessage("Another question");
        const second = f.admitted[1]?.internal;
        assert.ok(second?._tag === "UserWithReminders");
        assert.deepEqual(second.updates, []);
        assert.equal(second.notices.length, timing === "timer" ? 1 : 0);
        assert.equal((yield* f.state()).deferredReferences?.length, 2);
      }),
  );
});

describe("batch reminder", () => {
  it("is split from model text as a Cake context block", () => {
    const split = splitUpdateBatchReminder(
      "<system-reminder>\nCake batched updates\nBody\n</system-reminder>",
    );
    assert.equal(split.text, "");
    assert.ok(split.reminder);
  });
});
