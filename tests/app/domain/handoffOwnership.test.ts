import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it, expect } from "@effect/vitest";
import { Context, Effect, FiberMap, FileSystem, Layer, SubscriptionRef } from "effect";
import { execFileSync } from "node:child_process";
import { makeGitLive } from "../../../src/services/git/GitLive";
import { makeWorktreeStorageLive } from "../../../src/services/storage/WorktreeStorageLive";
import { WorktreeStorage } from "../../../src/services/storage/WorktreeStorage";
import { ManagedWorktreesLive } from "../../../src/services/worktrees/ManagedWorktreesLive";
import { ManagedWorktrees } from "../../../src/services/worktrees/ManagedWorktrees";
import { MergeCheckProcesses } from "../../../src/services/worktrees/MergeCheckProcesses";
import { WorktreeCommands } from "../../../src/services/worktrees/WorktreeCommands";
import type { WorktreeLandingOperation } from "../../../src/contracts/worktrees/worktree-landing-data";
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
import {
  WorktreeLandingCoordinator,
  WorktreeLandingCoordinatorLive,
} from "../../../src/services/worktrees/WorktreeLandingCoordinator";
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
          expect(yield* storage.releaseLanding(successor, parentSessionId)).toEqual({
            freshReadinessRequired: true,
          });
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

it.effect.each(["failed", "acknowledged"])(
  "hands off a dirty checkout after a %s pre-landing failure, retiring only orphan resolve intent",
  (phase) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const project = root + "/project";
      const checkout = root + "/checkout";
      const git = (cwd: string, ...args: string[]) =>
        execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
      git(root, "init", "-b", "main", project);
      git(project, "config", "user.name", "Test");
      git(project, "config", "user.email", "test@example.com");
      git(project, "commit", "--allow-empty", "-m", "base");
      git(project, "worktree", "add", "-b", "task", checkout);
      const file = checkout + "/dictation.md";
      yield* fs.writeFileString(file, "committed");
      git(checkout, "add", "dictation.md");
      git(checkout, "commit", "-m", "work");
      const head = git(checkout, "rev-parse", "HEAD");
      yield* fs.writeFileString(file, "uncommitted repair");
      const record = {
        projectPath: project,
        worktreePath: checkout,
        branch: "task",
        baseBranch: "main",
        state: "active" as const,
        createdAt: "",
      };
      const owner = {
        ...source,
        projectPath: project,
        workingDirectory: checkout,
        worktreeName: "task",
      };
      const storage = yield* Layer.build(makeWorktreeStorageLive(root + "/worktrees.json"));
      yield* Context.get(storage, WorktreeStorage).save([{ ...record, resolveAfterLanding: true }]);
      yield* Effect.gen(function* () {
        const coordinator = yield* WorktreeLandingCoordinator;
        const worktrees = yield* ManagedWorktrees;
        const failed: WorktreeLandingOperation = {
          sessionId,
          operationId: "attempt",
          workspacePath: checkout,
          kind: "landing",
          phase: "failed",
          allowDirtyTarget: false,
          resolveAfterLanding: true,
        };
        const set = (operation?: WorktreeLandingOperation) =>
          SubscriptionRef.update(coordinator.state, (state) => ({
            ...state,
            operations: operation ? new Map([[checkout, operation]]) : new Map(),
          }));
        const refused = Effect.gen(function* () {
          expect((yield* Effect.flip(prepareOwnership(owner, successor))).message).toMatch(
            /worktree operation/,
          );
          expect((yield* worktrees.records())[0]?.resolveAfterLanding).toBe(true);
        });
        if (phase === "failed") {
          for (const change of [
            { phase: "committing" },
            { sessionId: "other" },
            { landedCommit: "landed" },
            { resolutionError: "unresolved" },
            { cancellationRequested: true },
          ] as const) {
            yield* set({ ...failed, ...change });
            yield* refused;
          }
          yield* set(failed);
          yield* FiberMap.run(coordinator.fibers, checkout, Effect.never);
          yield* refused;
          yield* FiberMap.remove(coordinator.fibers, checkout);
          yield* worktrees.prepareLanding(checkout, "reserved");
          yield* refused;
          yield* worktrees.releaseLanding(checkout, "reserved");
        }
        yield* prepareOwnership(owner, successor);
        const bindings = yield* SessionBindingStorage;
        yield* bindings.bindUnique({
          sessionId: successor,
          handoffFrom: sessionId,
          handoffPending: true,
          nativeRef: "new",
          integration: "scripted",
          sessionDirectory: root,
          workingDirectory: checkout,
          createdAt: 1,
        });
        yield* finishOwnership(sessionId, successor);
        expect((yield* bindings.get(successor))?.workingDirectory).toBe(checkout);
        yield* Effect.flip(bindings.withAdmission(sessionId, "write", Effect.void));
        yield* bindings.withAdmission(successor, "write", Effect.void);
        expect(yield* (yield* WorktreeStorage).load()).toEqual([record]);
        expect(git(checkout, "rev-parse", "HEAD")).toBe(head);
        expect(git(checkout, "status", "--porcelain")).toBe(" M dictation.md\n");
        expect(yield* fs.readFileString(file)).toBe("uncommitted repair");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            ManagedWorktreesLive.pipe(
              Layer.provide(
                Layer.mergeAll(
                  makeGitLive(),
                  Layer.mock(MergeCheckProcesses, { logPaths: () => ["/logs/check.log"] }),
                  Layer.succeed(WorktreeCommands, { run: () => Effect.die("unexpected command") }),
                ),
              ),
            ),
            WorktreeLandingCoordinatorLive,
            makeSessionBindingStorageLive(root),
            familyStorageHarness().layer,
            fakeApplicationState(),
            fakeTaskInputStorage(),
          ),
        ),
        Effect.provide(storage),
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
