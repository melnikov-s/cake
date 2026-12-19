import { it } from "@effect/vitest";
import { Deferred, Effect, Layer, Queue, Scope, Semaphore, Stream, SubscriptionRef } from "effect";
import { expect } from "vitest";
import { type CakeSessionRuntimeAcquireOptions } from "../../../src/services/integrations/CakeSessionRuntimes";
import {
  SubagentHandleId,
  type SubagentError,
  type SubagentMetadata,
  type SubagentResult,
} from "../../../src/contracts/subagents/subagent-data";
import * as subagentObservation from "../../../src/domain/subagents/subagentObservation";
import * as discussions from "../../../src/domain/discussion-sessions/discussionSessions";
import * as cakeChatMetadata from "../../../src/domain/cake-chats/cakeChatMetadata";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { projectRecord } from "../renderer/fixtures/catalog-fixtures";
import {
  SubagentCoordinator,
  SubagentCoordinatorLive,
  insertHandle,
  markMetadataChanged,
  removeHandle,
  updateHandle,
  type SubagentHandleState,
} from "../../../src/services/subagents/SubagentCoordinator";
import {
  DiscussionSessionEnvironment,
  type DiscussionSessionRecord,
} from "../../../src/services/discussion-sessions/DiscussionSessionEnvironment";
import { ReviewStorage } from "../../../src/services/storage/ReviewStorage";
import type { SubagentRecord } from "../../../src/services/storage/SubagentStorage";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";
import {
  makeSubagentStorageTestLayer,
  subagentHistoryFixture,
} from "../helpers/subagentStorageFixture";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";

it.effect(
  "Project Chat catalog reports running and idle without opening or inspecting its transcript",
  () => {
    let running = true;
    const location = { workingDirectory: "/cake", sessionDirectory: "/cake/chats" };
    return Effect.gen(function* () {
      const active = yield* cakeChatMetadata.catalog(location);
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({ projectPath: "/other", running: true });
      running = false;
      expect((yield* cakeChatMetadata.catalog(location))[0]).toMatchObject({
        projectPath: "/other",
        running: false,
      });
    }).pipe(
      Effect.provide(
        Layer.merge(
          fakeApplicationState({
            snapshot: () => ({
              ...defaultApplicationState(),
              projects: [projectRecord({ path: "/other" })],
            }),
          }),
          fakeCakeSessionRuntimes({
            catalogEntry: () => Effect.succeed(undefined),
            currentStatus: () =>
              Effect.succeed({ streaming: running, pending: false, persisted: false }),
            acquire: () => Effect.die("Catalog activity must not acquire a runtime"),
            inspect: () => Effect.die("Catalog activity must not inspect a transcript"),
          }),
        ),
      ),
    );
  },
);

it.effect(
  "cold Subagent metadata does not hydrate Pi; full observation still obtains the retained transcript",
  () =>
    Effect.gen(function* () {
      const coordinator = yield* SubagentCoordinator;
      const history = subagentHistoryFixture();
      const recovery: SubagentRecord = {
        ...history,
        parentProfile: "ProjectSession",
        parentSessionDirectory: "/primary",
        allowMutations: true,
        tools: [],
        inputReferences: [],
        messageReferences: [],
        notifyOnCompletion: false,
        completionId: "completion",
        completionDisposition: "notified",
        pendingInputs: [],
      };
      let hydrations = 0;
      let activityRevision = 1;
      let parts: SubagentHandleState["parts"] = [];
      const handle: SubagentHandleState = {
        handleId: history.handleId,
        recovery,
        parentSessionId: history.parentSessionId,
        anchorPartId: history.anchorPartId,
        workingDirectory: history.workingDirectory,
        task: history.task,
        resolvedModel: history.resolvedModel,
        tools: [],
        fastMode: false,
        scope: yield* Scope.make(),
        inputAdmission: yield* Semaphore.make(1),
        completion: yield* Deferred.make<SubagentResult, SubagentError>(),
        get runtimeOptions(): CakeSessionRuntimeAcquireOptions {
          throw new Error("Metadata must not construct runtime options");
        },
        inputReferences: [],
        messageReferences: [],
        status: "complete",
        get activityRevision() {
          return activityRevision;
        },
        streaming: false,
        get parts() {
          return parts;
        },
        waiters: 0,
        completionDisposition: "notified",
        hydrate: Effect.gen(function* () {
          hydrations++;
          activityRevision++;
          parts = [
            {
              id: "retained-original",
              kind: "text",
              role: "assistant",
              text: "Actual retained worker transcript",
              status: "complete",
            },
          ];
          yield* SubscriptionRef.update(coordinator.state, (state) => ({
            ...state,
            revision: state.revision + 1,
          }));
        }),
      };
      yield* SubscriptionRef.update(coordinator.state, (state) => ({
        ...state,
        handles: new Map([[history.handleId, handle]]),
      }));
      const metadata = yield* (yield* subagentObservation.observeMetadata(
        history.parentSessionId,
      )).pipe(Stream.runHead);
      expect(hydrations).toBe(0);
      expect(metadata._tag).toBe("Some");
      if (metadata._tag === "Some") {
        expect(metadata.value).toEqual([
          {
            parentSessionId: history.parentSessionId,
            handleId: history.handleId,
            anchorPartId: history.anchorPartId,
            task: history.task,
            status: "complete",
            resolvedModel: history.resolvedModel,
            fastMode: false,
            streaming: false,
            released: false,
            resolved: false,
          },
        ]);
        expect(JSON.stringify(metadata.value)).not.toContain(history.privateSessionId);
        expect(JSON.stringify(metadata.value)).not.toContain("parts");
      }
      const full = yield* Stream.runHead(yield* subagentObservation.observeWorker(history));
      expect(hydrations).toBe(1);
      expect(JSON.stringify(full)).toContain("Actual retained worker transcript");
    }).pipe(
      Effect.provide(
        Layer.merge(
          SubagentCoordinatorLive.pipe(Layer.provide(makeSubagentStorageTestLayer())),
          fakeCakeSessionRuntimes({
            inspect: () => Effect.die("Metadata must not inspect history"),
          }),
        ),
      ),
    ),
);

it.effect("released worker metadata reads ownership records, never historical Pi parts", () => {
  const record = subagentHistoryFixture();
  return Effect.gen(function* () {
    const value = yield* (yield* subagentObservation.observeMetadata(record.parentSessionId)).pipe(
      Stream.runHead,
    );
    expect(value._tag).toBe("Some");
    if (value._tag === "Some") {
      expect(value.value[0]).toMatchObject({
        handleId: record.handleId,
        task: record.task,
        released: true,
        resolved: true,
      });
      expect(JSON.stringify(value.value)).not.toContain("parts");
      expect(JSON.stringify(value.value)).not.toContain(record.privateSessionId);
    }
  }).pipe(
    Effect.provide(
      SubagentCoordinatorLive.pipe(Layer.provide(makeSubagentStorageTestLayer([], [record]))),
    ),
  );
});

it.effect(
  "cold Discussion metadata lists real saved owners without inspecting any sidecar parts",
  () => {
    const record: DiscussionSessionRecord = {
      id: "thread",
      workingDirectory: "/project",
      parentSessionId: "cold-parent",
      sidecarSessionId: "sidecar",
      pendingParts: [],
      anchor: {
        path: "message",
        view: "message",
        start: { diffLine: 0 },
        end: { diffLine: 0 },
        selectedText: "Review navigation",
        contextBefore: "",
        contextAfter: "",
        diff: "",
      },
      status: "open",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    return Effect.gen(function* () {
      const metadata = yield* (yield* discussions.observeMetadata({
        workingDirectory: "/project",
        parentSessionId: "cold-parent",
      })).pipe(Stream.runHead);
      expect(metadata._tag).toBe("Some");
      if (metadata._tag === "Some")
        expect(metadata.value).toEqual([
          {
            id: "thread",
            workingDirectory: "/project",
            parentSessionId: "cold-parent",
            sidecarSessionId: "sidecar",
            title: "Review navigation",
            running: true,
            status: "open",
            createdAt: record.createdAt,
            updatedAt: record.updatedAt,
          },
        ]);
      // Only lightweight current status is available: any transcript inspection/acquisition fails.
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(DiscussionSessionEnvironment, {
            location: () =>
              Effect.succeed({
                agentDirectory: "/agent",
                sessionDirectory: "/discussions",
                parentSessionDirectory: "/primary",
              }),
            list: (workingDirectory, parentSessionId) => {
              expect([workingDirectory, parentSessionId]).toEqual(["/project", "cold-parent"]);
              return Effect.succeed([record]);
            },
          }),
          Layer.mock(ReviewStorage, {
            subscribeChanges: () => Effect.succeed(Stream.empty),
            agentSessionDirectory: () => {
              throw new Error("Metadata must not create Pi sessions");
            },
            reviewContextPath: () => {
              throw new Error("Metadata must not generate transcript context");
            },
            discussionParentContextPath: () => {
              throw new Error("Metadata must not generate transcript context");
            },
          }),
          fakeCakeSessionRuntimes({
            currentStatus: () =>
              Effect.succeed({ streaming: true, pending: false, persisted: true }),
          }),
          Layer.mock(SessionCatalogChanges, { subscribe: () => Effect.succeed(Stream.empty) }),
        ),
      ),
    );
  },
);

it.effect(
  "only rebuilds the owning parent's catalog on metadata changes, not worker content",
  () => {
    const history = Array.from({ length: 64 }, (_, index) =>
      subagentHistoryFixture({
        handleId: SubagentHandleId.make(
          `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        ),
        parentSessionId: `parent-${index % 8}`,
      }),
    );
    const record = subagentHistoryFixture({
      parentSessionId: "parent-0",
      handleId: SubagentHandleId.make("00000000-0000-4000-8000-000000000065"),
    });
    return Effect.gen(function* () {
      const coordinator = yield* SubagentCoordinator;
      const recovery: SubagentRecord = {
        ...record,
        parentProfile: "ProjectSession",
        parentSessionDirectory: "/primary",
        allowMutations: true,
        tools: [],
        inputReferences: [],
        messageReferences: [],
        notifyOnCompletion: false,
        completionId: "completion",
        completionDisposition: "waited",
        pendingInputs: [],
      };
      const handle: SubagentHandleState = {
        ...record,
        recovery,
        tools: [],
        scope: yield* Scope.fork(yield* Effect.scope),
        inputAdmission: yield* Semaphore.make(1),
        completion: yield* Deferred.make<SubagentResult, SubagentError>(),
        runtimeOptions: {
          profile: { _tag: "SubagentSession" },
          runtime: {
            cwd: record.workingDirectory,
            agentDir: "/agent",
            sessionDir: record.sessionDirectory,
            requestUi: async () => undefined,
          },
        },
        inputReferences: [],
        messageReferences: [],
        status: "running",
        activityRevision: 0,
        streaming: false,
        parts: [],
        waiters: 0,
        completionDisposition: "waited",
      };
      const observers = yield* Effect.forEach(history.slice(0, 8), (saved) =>
        Effect.gen(function* () {
          let lists = 0;
          const output = yield* Queue.unbounded<readonly SubagentMetadata[]>();
          const stream = yield* subagentObservation.observeMetadata(saved.parentSessionId).pipe(
            Effect.provideService(SubagentCoordinator, {
              ...coordinator,
              storage: {
                ...coordinator.storage,
                history: {
                  ...coordinator.storage.history,
                  list: () =>
                    Effect.sync(() => {
                      lists++;
                    }).pipe(Effect.andThen(coordinator.storage.history.list())),
                },
              },
            }),
          );
          yield* stream.pipe(
            Stream.runForEach((value) => Queue.offer(output, value)),
            Effect.forkScoped,
          );
          expect(yield* Queue.take(output)).toHaveLength(8);
          return { saved, output, lists: () => lists };
        }),
      );
      const owner = observers[0]!;
      const nextWorker = Queue.take(owner.output).pipe(
        Effect.map((value) => value.find((item) => item.handleId === handle.handleId)),
      );
      yield* SubscriptionRef.update(coordinator.state, (state) => insertHandle(state, handle));
      expect(yield* nextWorker).toMatchObject({ status: "running", released: false });

      for (let revision = 1; revision <= 16; revision++) {
        yield* SubscriptionRef.update(coordinator.state, (state) =>
          updateHandle(state, handle.handleId, (current) => ({
            ...current,
            activityRevision: revision,
            parts: [{ id: "reply", kind: "text", role: "assistant", text: "a".repeat(revision) }],
          })),
        );
      }
      yield* SubscriptionRef.update(coordinator.state, (state) =>
        updateHandle(state, handle.handleId, (current) => ({
          ...current,
          recovery: { ...current.recovery, title: "Worker title" },
          streaming: true,
        })),
      );
      expect(yield* nextWorker).toMatchObject({ streaming: true, title: "Worker title" });
      yield* SubscriptionRef.update(coordinator.state, (state) =>
        updateHandle(state, handle.handleId, (current) => ({
          ...current,
          status: "error",
          streaming: false,
          error: "Provider failed",
        })),
      );
      expect(yield* nextWorker).toMatchObject({
        status: "error",
        streaming: false,
        error: "Provider failed",
      });
      yield* coordinator.storage.history.update({
        ...record,
        status: "error",
        error: "Provider failed",
      });
      yield* SubscriptionRef.update(coordinator.state, (state) =>
        removeHandle(state, handle.handleId),
      );
      expect(yield* nextWorker).toMatchObject({ released: true, resolved: true });

      // A saved-title change also acts as a processing barrier for every observer.
      for (const observer of observers) {
        const { saved, output } = observer;
        yield* coordinator.storage.history.update({ ...saved, title: "Saved title" });
        yield* SubscriptionRef.update(coordinator.state, (state) =>
          markMetadataChanged(state, saved.parentSessionId),
        );
        expect(
          (yield* Queue.take(output)).find((item) => item.handleId === saved.handleId)?.title,
        ).toBe("Saved title");
      }
      expect(observers.map((observer) => observer.lists())).toEqual([6, 2, 2, 2, 2, 2, 2, 2]);
    }).pipe(
      Effect.provide(
        SubagentCoordinatorLive.pipe(Layer.provide(makeSubagentStorageTestLayer([], history))),
      ),
    );
  },
);

it.effect("does not republish unchanged discussion metadata on resync", () =>
  Effect.gen(function* () {
    const stream = yield* discussions.observeMetadata({
      workingDirectory: "/project",
      parentSessionId: "owner",
    });
    expect(yield* stream.pipe(Stream.runCollect)).toEqual([[]]);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(DiscussionSessionEnvironment, { list: () => Effect.succeed([]) }),
        Layer.mock(ReviewStorage, {
          subscribeChanges: () =>
            Effect.succeed(Stream.make({ _tag: "Resync" }, { _tag: "Resync" })),
          agentSessionDirectory: () => {
            throw new Error("Metadata must not request session paths");
          },
          reviewContextPath: () => {
            throw new Error("Metadata must not request review context");
          },
          discussionParentContextPath: () => {
            throw new Error("Metadata must not request parent context");
          },
        }),
        fakeCakeSessionRuntimes(),
        Layer.mock(SessionCatalogChanges, { subscribe: () => Effect.succeed(Stream.empty) }),
      ),
    ),
  ),
);
