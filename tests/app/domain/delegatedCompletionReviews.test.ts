import { it } from "@effect/vitest";
import { Effect, Layer, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";
import {
  defaultApplicationState,
  defaultProjectSettings,
  type ApplicationState,
} from "../../../src/contracts/application/application-data";
import { emptyProjectTodos, type ProjectTodo } from "../../../src/contracts/projects/project-todos";
import type {
  SessionFamilyDocument,
  SessionRelationship,
} from "../../../src/contracts/session-families/session-family-document";
import { sessionLink } from "../../../src/contracts/conversations/message-reference";
import type { AutoMergeRequest } from "../../../src/contracts/worktrees/auto-merge";
import { ApplicationWriteError } from "../../../src/contracts/storage/application-storage-errors";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { makeReconciler } from "../../../src/domain/worktrees/delegatedCompletionReviews";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { ChatMemoryStorage } from "../../../src/services/storage/ChatMemoryStorage";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import {
  WorktreeLandingCoordinator,
  WorktreeLandingCoordinatorLive,
} from "../../../src/services/worktrees/WorktreeLandingCoordinator";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";

const path = "/project";
const settledAt = "1970-01-01T00:00:00.000Z";
const reviewReason =
  "Task completed without automatic landing. Auto-merge unavailable: the project’s Auto-merge setting is off.";
const sessionId = (index: number) =>
  `7c272ac9-b767-4c7e-a870-${index.toString(16).padStart(12, "0")}`;
const relationship = (id: string): SessionRelationship => ({
  sessionId: id,
  projectPath: path,
  purpose: "delegated",
  createdPurpose: "delegated",
  taskCompletion: { turnId: `turn-${id}`, workspacePath: "/tree", settledAt },
});
const todo = (id: string, session: string): ProjectTodo => ({
  id,
  title: "Review work",
  description: "",
  status: "",
  state: "open",
  revision: 0,
  associations: [{ kind: "session", sessionId: session, title: "Task" }],
});
const list = (items: readonly ProjectTodo[]) => ({ ...emptyProjectTodos(), items });

function fixture(items: readonly ProjectTodo[], relationships: readonly SessionRelationship[]) {
  let application: ApplicationState = {
    ...defaultApplicationState(),
    projects: [
      { path, name: "Project", addedAt: settledAt, lastOpenedAt: settledAt, todos: list(items) },
    ],
  };
  let document: SessionFamilyDocument = {
    sessionPurposes: relationships,
    families: [],
    turns: [],
    spawnedSessions: [],
  };
  let locate = (): "active" | "resolved" => "active";
  let failNextWrite = false;
  let writes = 0;
  let archiveReads = 0;
  const layer = Layer.mergeAll(
    Layer.mock(SessionFamilyStorage, {
      state: () => Effect.sync(() => document),
      familyForMember: () => Effect.succeed(undefined),
    }),
    fakeApplicationState({
      snapshot: () => application,
      transact: (transition) =>
        Effect.gen(function* () {
          const next = yield* transition(application);
          if (failNextWrite) {
            failNextWrite = false;
            return yield* new ApplicationWriteError({
              stage: "write",
              message: "Injected write failure",
            });
          }
          writes++;
          application = next;
          return next;
        }),
    }),
    fakeSessionArchiveStorage({
      locate: () =>
        Effect.sync(() => {
          archiveReads++;
          return locate();
        }),
    }),
    Layer.succeed(ProjectSessionConfiguration, {
      agentDirectory: "/cake",
      sessionDirectory: "/sessions",
      resolvedSessionDirectory: "/resolved",
    }),
    fakeManagedWorktrees(),
    WorktreeLandingCoordinatorLive,
  );
  return {
    layer,
    reconcile: makeReconciler(),
    updateApplication: (change: (state: ApplicationState) => ApplicationState) => {
      application = change(application);
    },
    updateDocument: (change: (state: SessionFamilyDocument) => SessionFamilyDocument) => {
      document = change(document);
    },
    setLocate: (check: typeof locate) => {
      locate = check;
    },
    failNextWrite: () => {
      failNextWrite = true;
    },
    counts: () => ({ writes, archiveReads }),
    application: () => application,
    projectTodo: () => application.projects[0]?.todos?.items[0],
  };
}

it.effect(
  "indexes 500 reviewed task owners once and skips all planning work on unchanged ticks",
  () => {
    let associationReads = 0;
    let decisionReads = 0;
    const relationships = Array.from({ length: 500 }, (_, index) => {
      const entry = relationship(sessionId(index));
      const taskCompletion = {
        turnId: `turn-${entry.sessionId}`,
        workspacePath: "/tree",
        settledAt,
      };
      return {
        ...entry,
        get taskCompletion() {
          decisionReads++;
          return taskCompletion;
        },
      };
    });
    const items = relationships.map(({ sessionId: id }, index) => {
      const item = todo(`todo-${index}`, id);
      const attentionRequestId = `delegated-completion:turn-${id}`;
      return {
        ...item,
        needsAttention: true,
        attentionReason: reviewReason,
        attentionRequestId,
        completionReviews: { [id]: attentionRequestId },
        get associations() {
          associationReads++;
          return item.associations;
        },
      };
    });
    const test = fixture(items, relationships);
    return Effect.gen(function* () {
      yield* test.reconcile;
      expect({ associationReads, decisionReads, ...test.counts() }).toEqual({
        associationReads: 500,
        decisionReads: 500,
        writes: 0,
        archiveReads: 0,
      });
      // Unrelated values in each process-local projection can also change without invalidating.
      test.updateApplication((state) => ({ ...state, unreadSessionIds: [sessionId(0)] }));
      const coordinator = yield* WorktreeLandingCoordinator;
      yield* SubscriptionRef.update(coordinator.state, (state) => ({
        ...state,
        autoMergeRequests: [],
      }));
      associationReads = 0;
      decisionReads = 0;
      for (let tick = 0; tick < 100; tick++) {
        yield* TestClock.adjust("1 second");
        yield* test.reconcile;
      }
      expect({ associationReads, decisionReads, ...test.counts() }).toEqual({
        associationReads: 0,
        decisionReads: 0,
        writes: 0,
        archiveReads: 0,
      });
    }).pipe(Effect.provide(test.layer));
  },
);

it.effect("runs a due source-idle review without rebuilding the unchanged plan", () => {
  const id = sessionId(0);
  const test = fixture(
    [todo("todo", id)],
    [{ sessionId: id, projectPath: path, purpose: "delegated", createdPurpose: "delegated" }],
  );
  let requestReads = 0;
  return Effect.gen(function* () {
    const chat = projectChatSessionId(path);
    test.updateDocument((state) => ({
      ...state,
      spawnedSessions: [
        {
          sessionId: id,
          projectPath: path,
          workingDirectory: "/tree",
          requester: { kind: "cake-chat", sessionId: chat, title: "Project Chat" },
          reportDelivered: false,
          handoffSettled: false,
        },
      ],
      get autoMergeRequests(): NonNullable<SessionFamilyDocument["autoMergeRequests"]> {
        requestReads++;
        return [
          {
            id: "turn",
            sessionId: id,
            projectPath: path,
            workspacePath: "/tree",
            epoch: "epoch",
            commit: "a".repeat(40),
            runId: "run",
            state: "ready",
            readyToMerge: true,
            settledAt,
            message: "Waiting for session to become idle",
          },
        ];
      },
    }));
    const coordinator = yield* WorktreeLandingCoordinator;
    yield* SubscriptionRef.update(coordinator.state, (state) => ({
      ...state,
      autoMergeRunId: "run",
      autoMergeProjects: [{ projectPath: path, epoch: "epoch", enabled: true, status: "enabled" }],
    }));
    yield* TestClock.setTime(0);
    yield* test.reconcile;
    yield* TestClock.adjust("59 seconds");
    yield* test.reconcile;
    expect(test.counts()).toEqual({ writes: 0, archiveReads: 0 });
    yield* TestClock.adjust("1 second");
    yield* test.reconcile;
    expect(test.projectTodo()?.attentionReason).toContain(
      "waiting for the worktree to become available",
    );
    expect(test.counts()).toEqual({ writes: 1, archiveReads: 1 });
    expect(requestReads).toBe(1);
    yield* test.reconcile;
    yield* test.reconcile;
    expect(test.counts()).toEqual({ writes: 1, archiveReads: 1 });

    yield* SubscriptionRef.update(coordinator.state, (state) => ({
      ...state,
      autoMergeProjects: [{ projectPath: path, epoch: "epoch", enabled: false, status: "off" }],
    }));
    yield* test.reconcile;
    expect(test.projectTodo()).toMatchObject({
      attentionRequestId: "delegated-completion:turn",
      attentionReason: expect.stringContaining("Auto-merge is off"),
    });
    expect(test.counts()).toEqual({ writes: 2, archiveReads: 2 });
  }).pipe(Effect.provide(test.layer));
});

it.effect(
  "does not ask for a review of work that is about to join a merge queue whose batches the user starts",
  () => {
    const id = sessionId(0);
    const test = fixture([todo("todo", id)], [relationship(id)]);
    return Effect.gen(function* () {
      const request = {
        id: "turn",
        sessionId: id,
        projectPath: path,
        workspacePath: "/tree",
        epoch: "epoch",
        commit: "a".repeat(40),
        runId: "run",
        state: "ready" as const,
        readyToMerge: true,
        settledAt,
      };
      test.updateApplication((state) => ({
        ...state,
        projects: state.projects.map((project) => ({
          ...project,
          settings: {
            ...defaultProjectSettings(),
            mergeCheckCommand: "pnpm test",
            mergeBatchStart: "manual",
          },
        })),
      }));
      test.updateDocument((state) => ({
        ...state,
        sessionPurposes: [
          { sessionId: id, projectPath: path, purpose: "delegated", createdPurpose: "delegated" },
        ],
        spawnedSessions: [
          {
            sessionId: id,
            projectPath: path,
            workingDirectory: "/tree",
            requester: {
              kind: "cake-chat",
              sessionId: projectChatSessionId(path),
              title: "Project Chat",
            },
            reportDelivered: false,
            handoffSettled: false,
          },
        ],
        autoMergeRequests: [request],
      }));
      const coordinator = yield* WorktreeLandingCoordinator;
      yield* SubscriptionRef.update(coordinator.state, (state) => ({
        ...state,
        autoMergeRunId: "run",
        autoMergeProjects: [{ projectPath: path, epoch: "other", enabled: true, status: "On" }],
      }));
      yield* TestClock.setTime(0);
      yield* test.reconcile;
      test.updateDocument((state) => ({
        ...state,
        autoMergeRequests: [{ ...request, queuedAt: 1 }],
      }));
      yield* TestClock.adjust("10 minutes");
      yield* test.reconcile;
      expect(test.projectTodo()?.needsAttention).toBeFalsy();
      expect(test.counts()).toEqual({ writes: 0, archiveReads: 0 });
    }).pipe(Effect.provide(test.layer));
  },
);

it.effect("asks for a review of a finished task only if it had a managed worktree", () => {
  const [checkout = "", worktree = ""] = [sessionId(1), sessionId(2)];
  const owner = relationship(checkout);
  const test = fixture(
    [todo("todo-checkout", checkout), todo("todo-worktree", worktree)],
    [
      {
        ...owner,
        taskCompletion: { turnId: `turn-${checkout}`, workspacePath: path, settledAt },
      },
      relationship(worktree),
    ],
  );
  return Effect.gen(function* () {
    yield* test.reconcile;
    const items = test.application().projects[0]?.todos?.items;
    expect(items?.map(({ needsAttention }) => needsAttention ?? false)).toEqual([false, true]);
    expect(items?.[0]?.attentionReason).toBeUndefined();
  }).pipe(Effect.provide(test.layer));
});

it.effect("a legacy duplicate blocks review until the exact owner changes", () => {
  const id = sessionId(0xabcdefab);
  const legacy = todo("legacy", "ABCDEFAB");
  const exact = todo("exact", id);
  const test = fixture([exact], [relationship(id)]);
  return Effect.gen(function* () {
    test.updateApplication((state) => ({ ...state, cakeChatTodos: list([legacy]) }));
    yield* test.reconcile;
    expect(test.counts()).toEqual({ writes: 0, archiveReads: 0 });
    test.updateApplication((state) => ({
      ...state,
      projects: state.projects.map((project) => ({ ...project, todos: list([]) })),
      cakeChatTodos: list([legacy]),
    }));
    yield* test.reconcile;
    expect(test.counts()).toEqual({ writes: 0, archiveReads: 0 });
    test.updateApplication((state) => ({ ...state, cakeChatTodos: list([exact]) }));
    yield* test.reconcile;
    expect(test.application().cakeChatTodos?.items[0]?.attentionReason).toBe(reviewReason);
    expect(test.counts()).toEqual({ writes: 1, archiveReads: 1 });
  }).pipe(Effect.provide(test.layer));
});

it.effect("rechecks a reassignment made during the archive lookup", () => {
  const id = sessionId(0);
  const owner = relationship(id);
  const test = fixture([todo("todo", id)], [owner]);
  return Effect.gen(function* () {
    test.setLocate(() => {
      test.updateDocument((state) => ({
        ...state,
        sessionPurposes: [{ ...owner, purpose: "user" }],
      }));
      return "active";
    });
    yield* test.reconcile;
    yield* test.reconcile;
    expect(test.counts()).toEqual({ writes: 0, archiveReads: 1 });
    test.setLocate(() => "active");
    test.updateDocument((state) => ({ ...state, sessionPurposes: [relationship(id)] }));
    yield* test.reconcile;
    expect(test.projectTodo()?.attentionReason).toBe(reviewReason);
    expect(test.counts()).toEqual({ writes: 1, archiveReads: 2 });
  }).pipe(Effect.provide(test.layer));
});

it.effect("retries independent archive changes and typed write failures without replanning", () => {
  const id = sessionId(0);
  let associationReads = 0;
  const item = todo("todo", id);
  const test = fixture(
    [
      {
        ...item,
        get associations() {
          associationReads++;
          return item.associations;
        },
      },
    ],
    [relationship(id)],
  );
  return Effect.gen(function* () {
    test.setLocate(() => "resolved");
    yield* test.reconcile;
    yield* test.reconcile;
    expect(associationReads).toBe(1);
    expect(test.counts()).toEqual({ writes: 0, archiveReads: 2 });
    test.setLocate(() => "active");
    test.failNextWrite();
    yield* test.reconcile;
    expect(test.counts()).toEqual({ writes: 0, archiveReads: 3 });
    yield* test.reconcile;
    expect(test.projectTodo()?.attentionReason).toBe(reviewReason);
    expect(test.counts()).toEqual({ writes: 1, archiveReads: 4 });
  }).pipe(Effect.provide(test.layer));
});

it.effect(
  "does not flag a result that the user read in the chat, but still flags a failure",
  () => {
    const [shown, failed, unread] = [sessionId(1), sessionId(2), sessionId(3)];
    const test = fixture(
      [todo("shown", shown), todo("failed", failed), todo("unread", unread)],
      [shown, failed, unread].map(relationship),
    );
    test.updateDocument((document) => ({
      ...document,
      autoMergeRequests: [
        {
          id: `turn-${failed}`,
          sessionId: failed,
          projectPath: path,
          workspacePath: "/tree",
          runId: "run",
          epoch: "epoch",
          commit: "a".repeat(40),
          readyToMerge: true,
          state: "failed",
          message: "Merge conflict in the toolbar",
          settledAt,
        } satisfies AutoMergeRequest,
      ],
    }));
    const memory = Layer.mock(ChatMemoryStorage, {
      wasShown: (agent) => Effect.succeed(agent !== sessionLink(unread)),
    });
    return Effect.gen(function* () {
      yield* test.reconcile;
      const items = test.application().projects[0]?.todos?.items ?? [];
      expect(items.map((item) => [item.id, item.needsAttention ?? false])).toEqual([
        ["shown", false],
        ["failed", true],
        ["unread", true],
      ]);
      // Read once: the decision is recorded, so later passes leave the to-do alone.
      expect(items[0]?.completionReviews).toEqual({
        [shown]: `delegated-completion:turn-${shown}`,
      });
    }).pipe(Effect.provide(Layer.merge(test.layer, memory)));
  },
);
