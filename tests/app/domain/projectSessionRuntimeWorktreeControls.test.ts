import { AgentControlTestLive } from "../helpers/agentControlTestLayer";
import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";
import { describe } from "vitest";
import {
  defaultApplicationState,
  defaultProjectSettings,
} from "../../../src/contracts/application/application-data";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { acquireOptions } from "../../../src/domain/project-sessions/projectSessionRuntime";
import type { ProjectSessionControlInvocation } from "../../../src/contracts/project-sessions/project-session-data";
import type { ProjectSessionRuntimeIntegrations } from "../../../src/services/pi/ProjectSessionRuntimeHost";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { WorktreeLandingCoordinatorLive } from "../../../src/services/worktrees/WorktreeLandingCoordinator";
import { WorktreeLandingAgent } from "../../../src/services/worktrees/WorktreeLandingAgent";
import { WorktreeLandingCompletion } from "../../../src/services/worktrees/WorktreeLandingCompletion";
import { familyStorageHarness } from "../helpers/familyStorageHarness";
import { makeProjectSessionRuntimeMechanismTestLayer } from "./projectSessionRuntimeTestLayer";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";

const rootId = "root";
const sharedChildId = "shared-child";
const isolatedChildId = "isolated-child";
const grandchildId = "grandchild";
const projectLocation = {
  projectPath: "/project",
  projectName: "Project",
  workingDirectory: "/project",
  sessionDirectory: "/sessions",
  resolvedSessionDirectory: "/resolved",
};
const isolatedChildPath = "/worktrees/isolated-child";
const grandchildPath = "/worktrees/grandchild";
const worktreeRecords = [
  {
    projectPath: "/project",
    worktreePath: isolatedChildPath,
    branch: "agent/isolated-child",
    baseBranch: "main",
    parentWorktreePath: "/project",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    projectPath: "/project",
    worktreePath: grandchildPath,
    branch: "agent/grandchild",
    baseBranch: "agent/isolated-child",
    parentWorktreePath: isolatedChildPath,
    createdAt: "2026-01-01T00:00:01.000Z",
  },
];

const addFamilyMember = (
  storage: SessionFamilyStorage["Service"],
  childSessionId: string,
  parentSessionId: string,
  parentWorkingDirectory: string,
  childWorkingDirectory: string,
) =>
  storage.addChild({
    familyId: "family",
    parentSessionId,
    childSessionId,
    requestId: `request-${childSessionId}`,
    projectPath: "/project",
    parentWorkingDirectory,
    parentManagedWorktreePath:
      parentWorkingDirectory === "/project" ? undefined : parentWorkingDirectory,
    childWorkingDirectory,
    childManagedWorktreePath:
      childWorkingDirectory === parentWorkingDirectory ? undefined : childWorkingDirectory,
    createdAt: "2026-01-01T00:00:00.000Z",
  });

describe("Project Session runtime worktree controls", () => {
  it.effect.each(["merge", "pull-request"] as const)(
    "uses current family membership and %s project capability without inferring checkout topology",
    (landing) => {
      const rebased: string[] = [];
      const invocations: ProjectSessionControlInvocation[] = [];
      const integrations: ProjectSessionRuntimeIntegrations = {
        requestUi: async () => undefined,
        requestApplicationControl: async (invocation) => {
          invocations.push(invocation);
          return { ok: true };
        },
        emitExtensionUiIntent: () => undefined,
        persistArtifact: async () => {
          throw new Error("Unexpected artifact persistence");
        },
        requestInterview: async () => undefined,
        generateInlineWidget: async () => {
          throw new Error("Unexpected widget generation");
        },
      };
      let autoMergeEnabled = true;
      let mergeCheckCommand = "";
      const environment = Layer.mergeAll(
        AgentControlTestLive,
        makeProjectSessionRuntimeMechanismTestLayer(integrations),
        WorktreeLandingCoordinatorLive,
        Layer.mock(WorktreeLandingAgent, {
          promptAndWait: () => Effect.succeed("complete" as const),
        }),
        Layer.mock(WorktreeLandingCompletion, {
          resolveWorkingDirectory: (workingDirectory) =>
            Effect.succeed({
              projectPath: "/project",
              workingDirectory,
              resolvedSessionIds: [],
              failures: [],
              cleanupFailures: [],
            }),
        }),
        familyStorageHarness().layer,
        SessionCatalogChanges.layer,
        fakeCakeSessionRuntimes({ sessionIds: () => Stream.empty }),
        fakeSessionArchiveStorage({
          locate: () => Effect.succeed("active" as const),
          resolved: () => Stream.empty,
          resolvedProjects: () => Stream.empty,
        }),
        fakeApplicationState({
          transact: (transition) => transition(defaultApplicationState()),
          snapshot: () => ({
            ...defaultApplicationState(),
            globalCustomInstructions: "Give direct answers globally.",
            userSessionInstructions: "USER_SCOPE",
            delegatedSessionInstructions: "DELEGATED_SCOPE",
            projects: [
              {
                path: "/project",
                name: "Project",
                addedAt: "2026-01-01T00:00:00.000Z",
                lastOpenedAt: "2026-01-01T00:00:00.000Z",
                autoMergeEnabled,
                settings: {
                  ...defaultProjectSettings(),
                  worktreeLanding: landing,
                  mergeCheckCommand,
                  worktreeSetupInstructions: "Run pnpm install only when dependencies are needed.",
                  customInstructions: "Prefer focused tests for this project.",
                  projectChatInstructions: "Project Chat only: discuss strategy.",
                },
              },
            ],
          }),
        }),
        fakeManagedWorktrees({
          records: () => Effect.succeed(worktreeRecords),
          status: (workspacePath) =>
            Effect.succeed({
              record:
                worktreeRecords.find((record) => record.worktreePath === workspacePath) ??
                worktreeRecords[0]!,
              targetBranch: "main",
              dirtyCount: 0,
              aheadCount: 1,
              behindCount: 0,
              merged: false,
              targetDirty: false,
              targetOnBranch: true,
              merging: false,
              rebasing: false,
              squashMessageReady: false,
            }),
          headState: () =>
            Effect.succeed({ head: "head", changedFiles: [], merging: false, rebasing: false }),
          rebase: (workspacePath) =>
            Effect.sync(() => {
              rebased.push(workspacePath);
              return { outcome: "rebased" as const };
            }),
          prepareLanding: () => Effect.void,
          land: () => Effect.succeed({ outcome: "landed" as const }),
          discard: () => Effect.void,
          proposeSquashMessage: () => Effect.void,
        }),
      );

      return Effect.gen(function* () {
        const rootOptions = yield* acquireOptions({
          location: projectLocation,
          sessionId: rootId,
          newSession: false,
        });
        const userGuidance = yield* Effect.promise(() =>
          rootOptions.runtime.personalInstructions!(),
        );
        assert.equal(userGuidance.split("Give direct answers globally.").length - 1, 1);
        assert.match(userGuidance, /USER_SCOPE/);
        assert.doesNotMatch(userGuidance, /DELEGATED_SCOPE/);
        yield* (yield* SessionFamilyStorage).registerPurpose({
          sessionId: rootId,
          projectPath: "/project",
          purpose: "delegated",
          createdPurpose: "delegated",
        });
        const delegatedGuidance = yield* Effect.promise(() =>
          rootOptions.runtime.personalInstructions!(),
        );
        assert.match(delegatedGuidance, /DELEGATED_SCOPE/);
        assert.doesNotMatch(delegatedGuidance, /USER_SCOPE/);
        const sideChatOptions = yield* acquireOptions({
          location: projectLocation,
          sessionId: rootId,
          newSession: false,
          sideChatSessionId: "side-chat",
        });
        assert.equal(
          yield* Effect.promise(() => sideChatOptions.runtime.personalInstructions!()),
          userGuidance,
        );
        yield* (yield* SessionFamilyStorage).setPurpose({
          sessionId: rootId,
          projectPath: projectLocation.projectPath,
          purpose: "user",
        });
        assert.equal(
          yield* Effect.promise(() => rootOptions.runtime.personalInstructions!()),
          userGuidance,
        );
        assert.doesNotMatch(
          rootOptions.runtime.additionalSystemPrompt ?? "",
          /Give direct answers globally/,
        );
        assert.doesNotMatch(rootOptions.runtime.additionalSystemPrompt ?? "", /pnpm install/);
        assert.doesNotMatch(rootOptions.runtime.additionalSystemPrompt ?? "", /discuss strategy/);
        assert.match(
          yield* Effect.promise(() => rootOptions.runtime.personalInstructions!()),
          /## Personal global instructions\n\nGive direct answers globally\./,
        );
        assert.match(
          rootOptions.runtime.additionalSystemPrompt ?? "",
          /## Personal project instructions\n\nPrefer focused tests for this project\./,
        );
        assert.equal(rootOptions.runtime.cakeChatSystemPrompt, undefined);
        const storage = yield* SessionFamilyStorage;
        const directId = "direct";
        yield* storage.registerPurpose({
          sessionId: directId,
          projectPath: "/project",
          purpose: "delegated",
          createdPurpose: "delegated",
        });
        yield* storage.registerSpawn({
          sessionId: directId,
          projectPath: "/project",
          workingDirectory: isolatedChildPath,
          requester: {
            kind: "cake-chat",
            sessionId: projectChatSessionId("/project"),
            title: "Project Chat",
          },
          title: "Direct delegation",
          reportDelivered: false,
          handoffSettled: false,
        });
        const direct = yield* acquireOptions({
          location: {
            ...projectLocation,
            workingDirectory: isolatedChildPath,
            managedWorktree: worktreeRecords[0],
          },
          sessionId: directId,
          newSession: false,
        });
        const guidance = direct.runtime.sessionRelationshipPrompt!;
        if (landing === "merge") {
          assert.match(
            yield* Effect.promise(guidance),
            /call worktrees\.reportReadiness \{readyToMerge: true/,
          );
          autoMergeEnabled = false;
          assert.match(yield* Effect.promise(guidance), /Auto-merge setting is off/);
          mergeCheckCommand = "pnpm test";
          assert.match(
            yield* Effect.promise(guidance),
            /Auto-merge setting is off\. The user can add finished work to the merge queue/,
          );
          autoMergeEnabled = true;
          assert.match(
            yield* Effect.promise(guidance),
            /merges through the project’s merge queue.*call worktrees\.reportReadiness \{readyToMerge: true/,
          );
          mergeCheckCommand = "";
          yield* storage.setPurpose({
            sessionId: directId,
            projectPath: "/project",
            purpose: "user",
          });
          assert.doesNotMatch(yield* Effect.promise(guidance), /Auto-merge is on/);
        } else {
          assert.match(yield* Effect.promise(guidance), /this project merges outside Cake/);
        }

        yield* addFamilyMember(storage, sharedChildId, rootId, "/project", "/project");
        yield* addFamilyMember(storage, isolatedChildId, rootId, "/project", isolatedChildPath);
        yield* addFamilyMember(
          storage,
          grandchildId,
          isolatedChildId,
          isolatedChildPath,
          grandchildPath,
        );

        const rootControl = rootOptions.runtime.currentSessionControl;
        const rootMerge = rootControl?.mergeSession;
        if (landing === "pull-request") {
          assert.equal(rootOptions.runtime.worktreeLanding, "pull-request");
          assert.equal(rootMerge, undefined);
          assert.ok(rootControl?.discardSession);
          const externalOptions = yield* acquireOptions({
            location: {
              ...projectLocation,
              workingDirectory: isolatedChildPath,
              managedWorktree: worktreeRecords[0],
            },
            sessionId: isolatedChildId,
            newSession: false,
          });
          assert.equal(externalOptions.runtime.currentSessionControl?.mergeSession, undefined);
          assert.equal(externalOptions.runtime.worktreeLandingControl?.reportReadiness, undefined);
          assert.ok(externalOptions.runtime.currentSessionControl?.discardSession);
          return;
        }
        const rootDiscard = rootControl?.discardSession;
        assert.ok(rootMerge);
        assert.ok(rootDiscard);
        const signal = new AbortController().signal;
        const report = yield* Effect.promise(() => rootMerge(isolatedChildId, signal));
        assert.partialDeepStrictEqual(report, {
          command: "worktrees.merge",
          outcome: "landed",
          sessionId: isolatedChildId,
          workingDirectory: isolatedChildPath,
          targetBranch: "main",
        });
        // A valid discard runs through the backend worktree domain (not renderer control).
        yield* Effect.promise(() => rootDiscard(isolatedChildId, true, signal));

        yield* Effect.promise(() =>
          assert.rejects(rootMerge(grandchildId, signal), /immediate child of the calling session/),
        );
        yield* Effect.promise(() =>
          assert.rejects(
            rootDiscard(sharedChildId, false, signal),
            /shares its parent's Working Directory/,
          ),
        );

        const childOptions = yield* acquireOptions({
          location: {
            ...projectLocation,
            workingDirectory: isolatedChildPath,
            managedWorktree: worktreeRecords[0],
          },
          sessionId: isolatedChildId,
          newSession: false,
        });
        assert.match(
          childOptions.runtime.additionalSystemPrompt ?? "",
          /## Project worktree setup instructions\n\nRun pnpm install only when dependencies are needed\./,
        );
        assert.match(
          yield* Effect.promise(() => childOptions.runtime.personalInstructions!()),
          /## Personal global instructions\n\nGive direct answers globally\./,
        );
        assert.match(
          childOptions.runtime.additionalSystemPrompt ?? "",
          /## Personal project instructions\n\nPrefer focused tests for this project\./,
        );
        assert.equal(childOptions.runtime.worktreeLandingControl?.reportReadiness, undefined);
        assert.ok(childOptions.runtime.worktreeLandingControl?.proposeSquashMessage);
        assert.ok(direct.runtime.worktreeLandingControl?.reportReadiness);
        assert.equal(sideChatOptions.runtime.currentSessionControl?.rebaseSession, undefined);
        const childRebase = childOptions.runtime.currentSessionControl?.rebaseSession;
        assert.ok(childRebase);
        assert.partialDeepStrictEqual(yield* Effect.promise(() => childRebase(signal)), {
          command: "worktrees.rebase",
          outcome: "unchanged",
          workingDirectory: isolatedChildPath,
        });
        assert.deepEqual(rebased, [isolatedChildPath]);
        const sharedOptions = yield* acquireOptions({
          location: projectLocation,
          sessionId: sharedChildId,
          newSession: false,
        });
        yield* Effect.promise(() =>
          assert.rejects(
            sharedOptions.runtime.currentSessionControl!.rebaseSession!(signal),
            /shares its parent's Working Directory/,
          ),
        );
        // The root works in the project itself, so it has no worktree to rebase.
        yield* Effect.promise(() =>
          assert.rejects(
            rootControl!.rebaseSession!(signal),
            /does not have an isolated Cake-managed worktree/,
          ),
        );
        assert.deepEqual(rebased, [isolatedChildPath]);
        const childMerge = childOptions.runtime.currentSessionControl?.mergeSession;
        assert.ok(childMerge);
        yield* Effect.promise(() => childMerge(undefined, signal));
        yield* Effect.promise(() =>
          assert.rejects(
            childMerge(sharedChildId, signal),
            /immediate child of the calling session/,
          ),
        );

        assert.deepEqual(invocations, []);
      }).pipe(Effect.provide(environment));
    },
  );
});
