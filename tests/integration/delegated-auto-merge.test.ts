import { noLinkedImages } from "../helpers/fakes/linkedImages";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Deferred, Effect, Fiber, FiberMap, Layer, Stream, SubscriptionRef } from "effect";
import { expect, it } from "vitest";
import {
  defaultApplicationState,
  defaultProjectSettings,
} from "../../src/contracts/application/application-data";
import { encodeCrossSessionMessage } from "../../src/contracts/conversations/cross-session-message";
import { ManagedWorktreeError } from "../../src/contracts/worktrees/managed-worktrees-errors";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations";
import { retainNotification } from "../../src/domain/session-families/sessionFamilyCompletion";
import { makeTurnLifecycle } from "../../src/domain/project-sessions/projectSessionTurnLifecycle";
import { runPass } from "../../src/domain/worktrees/autoMerge";
import { initialize, report } from "../../src/domain/worktrees/autoMergeReadiness";
import * as mergeQueue from "../../src/domain/worktrees/mergeQueue";
import { WorktreeLandingCompletionLive } from "../../src/layers/WorktreeLandingCompletionLive";
import { BootstrapLive } from "../../src/main/BootstrapLive";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { ProjectSessionConfiguration } from "../../src/services/project-sessions/ProjectSessionConfiguration";
import { SessionCatalogChanges } from "../../src/services/session-catalogs/SessionCatalogChanges";
import { SessionCoordination } from "../../src/services/session-catalogs/SessionCoordination";
import { SessionArchiveStorage } from "../../src/services/storage/SessionArchiveStorage";
import { makeSessionArchiveStorageLive } from "../../src/services/storage/SessionArchiveStorageLive";
import { SessionFamilyStorage } from "../../src/services/storage/SessionFamilyStorage";
import { makeSubagentStorageLive } from "../../src/services/storage/SubagentStorage";
import { SubagentCoordinatorLive } from "../../src/services/subagents/SubagentCoordinator";
import { Terminal } from "../../src/services/terminal/Terminal";
import { ManagedWorktrees } from "../../src/services/worktrees/ManagedWorktrees";
import { WorktreeLandingAgent } from "../../src/services/worktrees/WorktreeLandingAgent";
import {
  WorktreeLandingCoordinator,
  WorktreeLandingCoordinatorLive,
} from "../../src/services/worktrees/WorktreeLandingCoordinator";
import { SessionRuntimeError } from "../../src/services/integrations/CakeSessionRuntimes";
import { familyStorageHarness } from "../app/helpers/familyStorageHarness";
import { fakeApplicationState } from "../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../helpers/fakes/cakeSessionRuntimes";
import { fakeClientEvents } from "../helpers/fakes/clientEvents";
import { emptyMergeQueueStorage } from "../helpers/fakes/mergeQueueStorage";
import { fakeRendererRequestCoordinator } from "../helpers/fakes/rendererRequestCoordinator";
import { makeTestWorktreeService } from "../helpers/worktree-service";

const exec = promisify(execFile);
const sessionId = "00000000-0000-4000-8000-000000000001";

it.each([
  "fresh turn after restart",
  "family root",
  "undelivered child outcome",
  "result waiting in a batch",
  "executing child",
  "merge queue",
  "merge queue, executing child",
  "merge queue, archive fails",
  "merge queue, checkout stays",
] as const)(
  "lands a validated direct delegation and resolves without a report receipt, keeping its result due, unless work is executing (%s)",
  { timeout: 20_000 },
  async (scenario) => {
    const temp = await realpath(await mkdtemp(join(tmpdir(), "cake-auto-handoff-")));
    const root = join(temp, "repo");
    const sessionDirectory = join(temp, "sessions");
    const resolvedSessionDirectory = join(temp, "resolved");
    const archiveLocation = {
      activeRoot: sessionDirectory,
      resolvedRoot: resolvedSessionDirectory,
    };
    const engine = makeTestWorktreeService(join(temp, "worktrees.json"));
    const git = (cwd: string, ...args: string[]) => exec("git", args, { cwd });
    const restarted = scenario === "fresh turn after restart";
    const queued = scenario.startsWith("merge queue");
    const executingChild = scenario.endsWith("executing child");
    const archiveFails = scenario.endsWith("archive fails");
    const checkoutStays = scenario.endsWith("checkout stays");
    const batched = scenario === "result waiting in a batch";
    const resultDelivery = batched ? ("notification" as const) : ("reply" as const);
    const turnId = restarted ? "00000000-0000-4000-8000-000000000002" : sessionId;
    try {
      await mkdir(root);
      await git(root, "init", "-b", "main");
      await git(root, "config", "user.email", "cake@example.test");
      await git(root, "config", "user.name", "Cake Test");
      await git(root, "commit", "--allow-empty", "-m", "base");
      const base = (await git(root, "rev-parse", "HEAD")).stdout.trim();
      const { worktreePath, createdAt } = await engine.create(root);
      const target = { sessionId, workingDirectory: worktreePath, sessionDirectory };
      const sender = {
        sessionId: projectChatSessionId(root),
        title: "Project Chat",
        kind: "cake-chat" as const,
      };
      const location = {
        ...target,
        projectPath: root,
        projectName: "Fixture",
        resolvedSessionDirectory,
      };
      const directory = cakeWorkspaceSessionDirectory(worktreePath, sessionDirectory);
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
        `${JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: createdAt, cwd: worktreePath })}\n`,
      );
      let active = true;
      let application: ReturnType<typeof defaultApplicationState> = {
        ...defaultApplicationState(),
        projects: [
          {
            path: root,
            name: "Fixture",
            addedAt: createdAt,
            lastOpenedAt: createdAt,
            autoMergeEnabled: true,
            ...(queued
              ? {
                  settings: {
                    ...defaultProjectSettings(),
                    mergeCheckCommand: "node --test feature.test.mjs",
                    mergeBatchMinutes: 0,
                  },
                }
              : null),
          },
        ],
      };
      const dependencies = Layer.mergeAll(
        familyStorageHarness().layer,
        WorktreeLandingCoordinatorLive,
        emptyMergeQueueStorage(),
        fakeApplicationState({
          snapshot: () => application,
          transact: (change) =>
            Effect.gen(function* () {
              application = yield* change(application);
              return application;
            }),
        }),
        fakeCakeSessionRuntimes({
          executingTurnIds: () => Effect.succeed([turnId]),
          // No live runtime holds queued input here, so Resolve only commits its archive fence.
          prepareResolution: () =>
            executingChild
              ? Effect.fail(
                  new SessionRuntimeError({
                    operation: "prepareResolution",
                    reason: "resolution-blocked",
                    message: "Session child: work is still active.",
                  }),
                )
              : Effect.succeed({
                  withdraw: (authorize) =>
                    archiveFails
                      ? authorize.pipe(
                          Effect.andThen(
                            Effect.fail(
                              new SessionRuntimeError({
                                operation: "prepareResolution",
                                message: "The archive is unavailable.",
                              }),
                            ),
                          ),
                        )
                      : authorize,
                }),
          activeWorkingDirectories: () => Effect.sync(() => (active ? [worktreePath] : [])),
          sessionIds: (query) =>
            query.workingDirectory === worktreePath &&
            !query.excludedSessionIds?.includes(sessionId)
              ? Stream.make(sessionId)
              : Stream.empty,
        }),
        noLinkedImages(),
        fakeClientEvents(),
        fakeRendererRequestCoordinator(),
        Layer.succeed(ProjectSessionConfiguration, {
          agentDirectory: temp,
          sessionDirectory,
          resolvedSessionDirectory,
        }),
        makeSessionArchiveStorageLive(join(temp, "archive"), archiveLocation).pipe(
          Layer.provide(BootstrapLive),
        ),
        SubagentCoordinatorLive.pipe(
          Layer.provide(makeSubagentStorageLive(temp)),
          Layer.provide(BootstrapLive),
        ),
        Layer.mock(SessionCoordination, {
          checkStorage: () => Effect.void,
          bindTurn: () => Effect.void,
          settleTurn: () => Effect.void,
        }),
        Layer.mock(SessionCatalogChanges, { publish: () => Effect.void }),
        Layer.mock(Terminal, {
          runningProgramCount: () => Effect.succeed(0),
          closeWorkingDirectory: () => Effect.void,
        }),
        Layer.mock(WorktreeLandingAgent, {}),
      );
      await engine.run(
        Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          // The declaration is withdrawn by now, and the worktree is not recorded as resolved yet.
          const resolving = yield* Deferred.make<void>();
          const finishResolving = yield* Deferred.make<void>();
          const completion = WorktreeLandingCompletionLive.pipe(
            Layer.provide(
              Layer.succeed(ManagedWorktrees, {
                ...worktrees,
                cleanupResolved: (path, options) =>
                  Deferred.succeed(resolving, undefined).pipe(
                    Effect.andThen(Deferred.await(finishResolving)),
                    Effect.andThen(
                      checkoutStays
                        ? Effect.fail(
                            new ManagedWorktreeError({
                              operation: "cleanupResolved",
                              message: "The checkout is in use.",
                            }),
                          )
                        : worktrees.cleanupResolved(path, options),
                    ),
                  ),
              }),
            ),
            Layer.provideMerge(dependencies),
          );
          yield* Effect.gen(function* () {
            const families = yield* SessionFamilyStorage;
            const coordinator = yield* WorktreeLandingCoordinator;
            const archive = yield* SessionArchiveStorage;
            yield* families.registerPurpose({
              sessionId,
              projectPath: root,
              purpose: "delegated",
              createdPurpose: "delegated",
            });
            yield* families.registerSpawn({
              sessionId,
              projectPath: root,
              workingDirectory: worktreePath,
              title: "Direct delegation",
              requester: sender,
              reportDelivered: false,
              resultDelivery,
              handoffSettled: false,
            });
            // Bootstrap from the saved preference. On restart, old readiness cannot replay
            // Git, but a fresh turn in the same directly delegated session can declare anew.
            if (restarted)
              yield* families.recordAutoMerge({
                id: sessionId,
                sessionId,
                projectPath: root,
                workspacePath: worktreePath,
                commit: base,
                runId: "old-run",
                epoch: "old-epoch",
                state: "ready",
                readyToMerge: true,
              });
            yield* initialize();
            if (restarted) {
              yield* runPass();
              expect((yield* families.state()).autoMergeRequests?.[0]).toMatchObject({
                state: "canceled",
                readyToMerge: false,
              });
            } else {
              yield* families.addChild({
                familyId: "family",
                parentSessionId: sessionId,
                parentWorkingDirectory: worktreePath,
                childSessionId: "child",
                childWorkingDirectory: worktreePath,
                projectPath: root,
                createdAt,
                requestId: "child",
                assignmentTopic: "child",
              });
            }
            if (scenario === "undelivered child outcome")
              yield* families.recordTurn({
                sessionId: "child",
                turnId: "child-turn",
                senderSessionId: sessionId,
                requestMessageId: "child-request",
                threadId: "child-thread",
                reported: false,
                outcome: "complete",
              });
            const hooks = yield* makeTurnLifecycle({ sessionId, location });
            yield* hooks.admitTurn(
              {
                turnId,
                delivery: "prompt",
                text: encodeCrossSessionMessage(
                  "Implement the fixture. Do not manually merge or push; declare verified readiness.",
                  {
                    version: 1,
                    messageId: turnId,
                    threadId: sessionId,
                    sequence: restarted ? 2 : 1,
                    expectsResponse: true,
                    resultDelivery,
                    sender,
                  },
                ),
              },
              Effect.void,
            );
            const commit = yield* Effect.promise(async () => {
              await writeFile(join(worktreePath, "feature.mjs"), "export const enabled = true;\n");
              await writeFile(
                join(worktreePath, "feature.test.mjs"),
                "import { strict as assert } from 'node:assert'; import { enabled } from './feature.mjs'; assert.equal(enabled, true);\n",
              );
              await git(worktreePath, "add", "feature.mjs", "feature.test.mjs");
              await git(worktreePath, "commit", "-m", "validated fixture");
              await exec(process.execPath, ["--test", "feature.test.mjs"], { cwd: worktreePath });
              return (await git(worktreePath, "rev-parse", "HEAD")).stdout.trim();
            });
            expect(
              yield* report(target, {
                readyToMerge: true,
                taskCompleted: true,
                validationPassed: true,
              }),
            ).toEqual({ eligible: true });
            yield* runPass();
            expect((yield* families.state()).autoMergeRequests?.at(-1)?.state).toBe("pending");
            yield* hooks.onTurnSettled({
              sessionId,
              turnId,
              outcome: "complete",
              result: {
                stopReason: "stop",
                text: "Implemented the fixture and ran its acceptance check.",
                respondsToSessionId: sender.sessionId,
              },
            });
            yield* runPass();
            expect((yield* families.state()).autoMergeRequests?.at(-1)).toMatchObject({
              state: "ready",
              message: "Waiting for session to become idle",
            });
            expect((yield* SubscriptionRef.get(coordinator.state)).operations.size).toBe(0);
            if (batched) {
              const [turn] = (yield* families.state()).turns;
              if (turn) yield* retainNotification(turn);
              expect((yield* families.state()).coordinatorDigest?.map(({ id }) => id)).toEqual([
                turnId,
              ]);
            }
            active = false;
            const pass = runPass().pipe(Effect.andThen(mergeQueue.runPass()));
            yield* pass;
            if (queued) {
              // The batch only merges. The scheduler's next pass closes the session.
              yield* FiberMap.awaitEmpty(coordinator.fibers);
              yield* pass;
            }
            // Only executing work vetoes the archive (docs/architecture/session-family-contract.md).
            const blocked = executingChild || archiveFails;
            if (!blocked) {
              yield* Deferred.await(resolving);
              expect((yield* families.state()).autoMergeRequests?.at(-1)).toMatchObject({
                state: "canceled",
                message: "Session resolved",
              });
              // The app's scheduler goes on meanwhile. A direct merge makes it wait.
              const meanwhile = yield* Effect.forkChild(pass);
              yield* Fiber.join(meanwhile).pipe(Effect.timeoutOption("300 millis"));
              expect((yield* families.state()).autoMergeRequests?.at(-1)?.outcome).toBeUndefined();
              yield* Deferred.succeed(finishResolving, undefined);
              yield* Fiber.join(meanwhile);
            }
            yield* FiberMap.awaitEmpty(coordinator.fibers);
            yield* pass;
            const result = yield* families.state();
            expect(result.autoMergeRequests?.at(-1)).toMatchObject({
              state: blocked ? "failed" : "landed",
              outcome: { merged: true, resolutionSucceeded: !blocked, landedCommit: commit },
            });
            if (blocked)
              expect(result.autoMergeRequests?.at(-1)?.outcome?.message).toContain(
                archiveFails ? "The archive is unavailable." : "work is still active",
              );
            if (checkoutStays)
              expect(result.autoMergeRequests?.at(-1)?.message).toMatch(
                /^Auto-merged and resolved; cleanup needs attention: .*The checkout is in use\./,
              );
            // Its caller is still open, so the result stays due whatever became of the session.
            expect(result.turns.map((turn) => turn.turnId)).toEqual(batched ? [] : [turnId]);
            for (const turn of result.turns)
              expect(turn).toMatchObject({ reported: false, outcome: "complete" });
            // The merge outcome comes beside the result, not instead of it.
            if (batched)
              expect(result.coordinatorDigest).toMatchObject([
                { id: turnId, summary: "Implemented the fixture and ran its acceptance check." },
                { id: `auto-merge:${turnId}`, autoMergeOutcome: { merged: true } },
              ]);
            // Only what a family owes itself ends with it.
            expect((result.retainedResolution?.turns ?? []).map((turn) => turn.turnId)).toEqual(
              scenario === "undelivered child outcome" ? ["child-turn"] : [],
            );
            expect(result.spawnedSessions[0]?.reportDelivered).toBe(batched);
            expect(result.handledReports ?? []).toEqual([]);
            expect(
              yield* archive.locate(sessionId, { cwd: worktreePath, ...archiveLocation }),
            ).toBe(blocked ? "active" : "resolved");
            expect(
              (yield* Effect.promise(() => git(root, "rev-parse", "HEAD"))).stdout.trim(),
            ).toBe(commit);
          }).pipe(Effect.provide(completion));
        }),
      );
    } finally {
      for (const record of await engine.records().catch(() => []))
        await engine.discard(record.worktreePath, false).catch(() => undefined);
      await engine.dispose();
      await rm(temp, { recursive: true, force: true });
    }
  },
);
