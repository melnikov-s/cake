import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it, expect } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { CAKE_CHAT_TODO_SCOPE } from "../../../src/contracts/projects/project-todos";
import {
  prepareOwnership,
  finishOwnership,
  recoverOwnership,
} from "../../../src/domain/project-sessions/handoffOwnership";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import * as todos from "../../../src/domain/projects/projectTodos";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import {
  SessionBindingStorage,
  makeSessionBindingStorageLive,
} from "../../../src/services/storage/SessionBindingStorage";
import { WorktreeLandingCoordinatorLive } from "../../../src/services/worktrees/WorktreeLandingCoordinator";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeTaskInputStorage } from "../../helpers/fakes/taskInputStorage";
import { familyStorageHarness } from "../helpers/familyStorageHarness";

const sessionId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const successor = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const projectPath = "/project";
const workingDirectory = "/worktree";
const parentSessionId = projectChatSessionId(projectPath);
const source = {
  sessionId,
  projectPath,
  workingDirectory,
  title: "Work",
  createdAt: "",
  modifiedAt: "",
  projectName: "Project",
  messageCount: 1,
  running: false,
  resolved: false,
  unread: false,
  purpose: "delegated" as const,
};

it.effect(
  "a failed post-bind write leaves both IDs fenced until restart finishes the same delegated assignment",
  () =>
    Effect.gen(function* () {
      const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      let fail = false;
      const protectedIds = new Set([sessionId]);
      const { files, layer } = familyStorageHarness(undefined, { failWrites: () => fail });
      yield* Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const storage = yield* SessionFamilyStorage;
          const bindings = yield* SessionBindingStorage;
          const item = yield* todos.create(CAKE_CHAT_TODO_SCOPE, {
            title: "Work",
            description: "",
            associations: [{ kind: "session", sessionId, title: "Work" }],
          });
          yield* storage.registerParent({ sessionId, parentSessionId, projectPath });
          yield* storage.registerPurpose({
            sessionId,
            projectPath,
            createdPurpose: "user",
            purpose: "delegated",
            delegatedBySessionId: parentSessionId,
            taskCompletion: {
              turnId: "previous",
              workspacePath: workingDirectory,
              settledAt: "yesterday",
            },
          });
          yield* storage.registerSpawn({
            sessionId,
            projectPath,
            workingDirectory,
            requester: { sessionId: parentSessionId, kind: "cake-chat", title: "Project" },
            landingHold: "agent-review",
            handoffSettled: true,
            reportDelivered: true,
            resultDelivery: "reply",
          });
          yield* prepareOwnership(source, successor);
          expect(protectedIds.has(successor)).toBe(true);
          expect((yield* todos.ofSession(sessionId))?.id).toBe(item.id);
          expect((yield* storage.state()).spawnedSessions[0]?.sessionId).toBe(sessionId);
          yield* bindings.bindUnique({
            sessionId: successor,
            handoffFrom: sessionId,
            handoffPending: true,
            nativeRef: "new",
            integration: "scripted",
            sessionDirectory: "/sessions",
            workingDirectory,
            createdAt: 1,
          });
          fail = true;
          yield* Effect.flip(finishOwnership(sessionId, successor));
          for (const id of [sessionId, successor])
            yield* Effect.flip(bindings.withAdmission(id, "write", Effect.void));
          expect((yield* todos.ofSession(successor))?.revision).toBe(1);
        }).pipe(Effect.provide(Layer.merge(layer, makeSessionBindingStorageLive(root))));
        yield* Effect.gen(function* () {
          yield* recoverOwnership();
          yield* recoverOwnership();
          const storage = yield* SessionFamilyStorage;
          const state = yield* storage.state();
          expect(
            state.sessionParents?.find((item) => item.sessionId === successor)?.parentSessionId,
          ).toBe(parentSessionId);
          expect(state.sessionPurposes?.find((item) => item.sessionId === successor)).toEqual({
            sessionId: successor,
            projectPath,
            createdPurpose: "user",
            purpose: "delegated",
            delegatedBySessionId: parentSessionId,
          });
          expect(state.spawnedSessions).toMatchObject([
            {
              sessionId: successor,
              landingHold: "agent-review",
              requester: { sessionId: parentSessionId },
              resultDelivery: "reply",
            },
          ]);
          expect(yield* storage.releaseAgentReview(successor, parentSessionId)).toBe(true);
          expect(yield* todos.ofSession(sessionId)).toBeUndefined();
          expect((yield* todos.ofSession(successor))?.revision).toBe(1);
          const bindings = yield* SessionBindingStorage;
          yield* bindings.withAdmission(successor, "write", Effect.void);
          yield* Effect.flip(bindings.withAdmission(sessionId, "write", Effect.void));
        }).pipe(
          Effect.provide(
            Layer.merge(familyStorageHarness(files).layer, makeSessionBindingStorageLive(root)),
          ),
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            fakeApplicationState(),
            fakeManagedWorktrees(),
            WorktreeLandingCoordinatorLive,
            fakeTaskInputStorage({
              isRecipient: (id) => Effect.succeed(protectedIds.has(id)),
              protectRecipient: (id) =>
                Effect.sync(() => {
                  protectedIds.add(id);
                }),
            }),
          ),
        ),
      );
    }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
);

it.effect("readiness and unanswered requests block handoff without transferring authority", () =>
  Effect.gen(function* () {
    const storage = yield* SessionFamilyStorage;
    yield* storage.recordAutoMerge({
      id: "request",
      sessionId,
      workspacePath: workingDirectory,
      readyToMerge: true,
      state: "ready",
      commit: "head",
      runId: "run",
      epoch: "epoch",
    });
    expect((yield* Effect.flip(prepareOwnership(source, successor))).message).toMatch(/readiness/);
    expect((yield* storage.state()).autoMergeRequests?.[0]?.state).toBe("ready");
    yield* storage.invalidateAutoMerge(workingDirectory);
    yield* storage.recordTurn({
      sessionId,
      senderSessionId: parentSessionId,
      turnId: "turn",
      threadId: "thread",
      requestMessageId: "request",
      reported: false,
    });
    expect((yield* Effect.flip(prepareOwnership(source, successor))).message).toMatch(
      /pending requests/,
    );
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        familyStorageHarness().layer,
        fakeApplicationState(),
        fakeManagedWorktrees(),
        WorktreeLandingCoordinatorLive,
        fakeTaskInputStorage(),
      ),
    ),
  ),
);
