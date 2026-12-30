import { Clock, Effect, Option, Schedule, SubscriptionRef } from "effect";
import { recordActivity } from "../../services/storage/ActivityHistory";
import { isDirectProjectChatDelegation } from "../../contracts/worktrees/auto-merge-delegation";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import {
  landingHeld,
  landingHoldReason,
} from "../../contracts/session-families/session-family-document";
import { sessionPurpose } from "../../contracts/project-sessions/session-purpose";
import {
  WorktreeLandingError,
  type WorktreeLandingOperation,
} from "../../contracts/worktrees/worktree-landing-data";
import type { AutoMergeRequest } from "../../contracts/worktrees/auto-merge";
import type { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import type { ClientEvents } from "../../services/clients/ClientEvents";
import type { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { ApplicationState } from "../../services/storage/ApplicationState";
import type { MergeQueueStorage } from "../../services/storage/MergeQueueStorage";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { WorktreeLandingAgent } from "../../services/worktrees/WorktreeLandingAgent";
import { WorktreeLandingCoordinator } from "../../services/worktrees/WorktreeLandingCoordinator";
import * as fastTracks from "./fastTrack";
import * as readiness from "./autoMergeReadiness";
import {
  announceMerged,
  finish,
  matchesOperation,
  operationIdOf,
  resolvedMessage,
  settleMerged,
} from "./autoMergeSettlement";
import { workIn } from "./workingDirectoryWork";
import * as landings from "./worktreeLandings";
import * as worktreeLifecycle from "./worktreeLifecycle";
import { isClosing, takesFastTrack } from "./mergeQueue";
import { joinsMergeQueue } from "./mergeQueuePolicy";

const emptyRequests: ReadonlyArray<AutoMergeRequest> = [];
const waitingForIdle = "Waiting for session to become idle";

/** Why the latest follow-up turn did not leave a landable declaration, or undefined. */
const validationProblem = Effect.fn("AutoMerge.validationProblem")(function* (
  request: AutoMergeRequest,
  cleanRebase: boolean,
) {
  const inspected = yield* readiness.inspectReadyHead(request.workspacePath);
  if (inspected.problem !== undefined) return inspected.problem;
  const declaration = ((yield* (yield* SessionFamilyStorage).state()).autoMergeRequests ?? [])
    .filter(
      (item) =>
        item.id !== request.id &&
        item.sessionId === request.sessionId &&
        item.workspacePath === request.workspacePath &&
        item.runId === request.runId &&
        item.repairAttempt === (request.repairAttempt ?? 0) + 1 &&
        item.repairOfRequestId === request.id,
    )
    .at(-1);
  if (!declaration)
    return `No readiness was reported after the ${cleanRebase ? "clean-rebase validation" : "repair"}. HEAD is ${inspected.head}.`;
  if (
    !declaration.readyToMerge ||
    (declaration.state !== "pending" && declaration.state !== "ready")
  )
    return `Readiness for ${declaration.commit} was withdrawn or invalidated${declaration.message ? ` (${declaration.message})` : ""}. HEAD is ${inspected.head}.`;
  if (declaration.commit === request.commit)
    return cleanRebase
      ? `Readiness names the pre-rebase commit ${request.commit}; the rebased HEAD must be revalidated and declared.`
      : `Readiness names the pre-repair commit ${request.commit}; the repaired HEAD must be revalidated and declared.`;
  if (declaration.commit !== inspected.head)
    return `Readiness was declared for ${declaration.commit}, but HEAD is now ${inspected.head}.`;
  return undefined;
});

const stalledByHand = (operation: WorktreeLandingOperation) =>
  operation.kind === "rebase"
    ? landings.unfinishedRebaseMessage(operation)
    : "A manual landing is stalled; finish or cancel it first";

/** Single worker pass. The existing engine owns the repository FIFO and Git safety. */
export const runPass = Effect.fn("AutoMerge.runPass")(function* () {
  const storage = yield* SessionFamilyStorage;
  const coordinator = yield* WorktreeLandingCoordinator;
  const worktrees = yield* ManagedWorktrees;
  const application = yield* ApplicationState;
  const agent = yield* WorktreeLandingAgent;
  /** Landing calls back later, from its own fiber. */
  const services = yield* Effect.context<
    | CakeSessionRuntimes
    | ClientEvents
    | ApplicationState
    | ManagedWorktrees
    | MergeQueueStorage
    | RendererRequestCoordinator
    | SessionFamilyStorage
    | WorktreeLandingCoordinator
  >();
  yield* landings.reconcileCancellations();
  const { autoMergeRequests: requests = emptyRequests, spawnedSessions } = yield* storage.state();
  const landingHolds = spawnedSessions.flatMap(({ sessionId, landingHold }) =>
    landingHold && landingHold !== "agent-review"
      ? [{ sessionId, reason: landingHold.reason }]
      : [],
  );
  // SubscriptionRef.update publishes even when its callback returns the same state.
  // An idle worker pass must not resend every retained operation to the renderer.
  yield* SubscriptionRef.updateSome(coordinator.state, (state) =>
    state.autoMergeRequests === requests &&
    JSON.stringify(state.landingHolds ?? []) === JSON.stringify(landingHolds)
      ? Option.none()
      : Option.some({ ...state, autoMergeRequests: requests, landingHolds }),
  );
  yield* fastTracks.publish();
  for (const request of requests) {
    // The merge queue owns what waits in it, and what it returned to its session.
    if (
      request.queuedAt !== undefined &&
      (request.state === "landing" || (request.state === "ready" && request.readyToMerge))
    )
      continue;
    const operationId = operationIdOf(request);
    if (request.state === "ready") yield* landings.dropFinishedRebase(request.workspacePath);
    const current = yield* SubscriptionRef.get(coordinator.state);
    const operation = current.operations.get(request.workspacePath);
    const repairPredecessor =
      request.repairAttempt !== undefined &&
      operation?.automatic &&
      !operation.cancellationRequested &&
      (operation.phase === "resolving" ||
        operation.phase === "validating" ||
        operation.phase === "stalled") &&
      operation.sessionId === request.sessionId &&
      requests.some(
        (previous) =>
          operation.autoMergeRequestId === previous.id &&
          request.repairOfRequestId === previous.id &&
          previous.workspacePath === request.workspacePath &&
          previous.sessionId === request.sessionId &&
          previous.projectPath === request.projectPath &&
          previous.runId === request.runId &&
          (previous.repairAttempt ?? 0) + 1 === request.repairAttempt,
      );
    // Pi can retire active input before its completion hooks finish. A repair
    // declaration may still be pending when promptAndWait returns; only the
    // normal successful-settlement path may promote it to an authorized retry.
    // A reminder turn supersedes an earlier invalid declaration of the same round.
    if (
      repairPredecessor &&
      request.state === "canceled" &&
      !request.readyToMerge &&
      operation.phase === "stalled" &&
      requests.findLast(
        (item) =>
          item.repairOfRequestId === request.repairOfRequestId &&
          item.repairAttempt === request.repairAttempt &&
          item.workspacePath === request.workspacePath &&
          item.sessionId === request.sessionId &&
          item.runId === request.runId,
      ) === request
    ) {
      const error =
        request.message ??
        "Repair turn did not complete successfully; no retry or resolution occurred";
      yield* SubscriptionRef.update(coordinator.state, (state) => {
        if (state.operations.get(request.workspacePath) !== operation) return state;
        const operations = new Map(state.operations);
        operations.set(request.workspacePath, { ...operation, phase: "failed", error });
        return { ...state, operations };
      });
      yield* finish(request, "failed", error);
      continue;
    }
    if (request.state === "landing" || (request.state === "canceled" && !request.outcome)) {
      if (matchesOperation(request, operation) && operation) {
        if (
          operation.phase === "landed" ||
          (operation.phase === "failed" && operation.landedCommit !== undefined)
        ) {
          const resolved = operation.resolvedSessionIds?.includes(request.sessionId) === true;
          yield* finish(
            request,
            resolved ? "landed" : "failed",
            resolved
              ? resolvedMessage(operation)
              : `Merged, but session resolution was not confirmed${operation.resolutionError ? `: ${operation.resolutionError}` : ""}`,
          );
        } else if (
          request.state === "landing" &&
          (operation.phase === "failed" || operation.phase === "stalled")
        ) {
          yield* finish(
            request,
            "failed",
            operation.error ?? "Auto-merge blocked; session remains unresolved",
            operation.phase === "stalled",
          );
        }
        continue;
      }
      // Resolving withdraws the declaration before the worktree is recorded as resolved. The queue
      // settles what it merged, so that moment is not a missing resolution.
      if (request.queuedAt !== undefined && (yield* isClosing(request))) continue;
      if (!(yield* settleMerged(request)) && request.state === "landing")
        yield* finish(
          request,
          "failed",
          "Auto-merge interrupted; inspect the managed worktree before retrying. No landing was replayed.",
        );
      continue;
    }
    if (request.state !== "ready" && request.state !== "pending") continue;
    const policyRecord = (yield* worktrees.records()).find(
      (item) => item.worktreePath === request.workspacePath,
    );
    if (
      policyRecord &&
      (yield* worktreeLifecycle.forProject(policyRecord.projectPath)).landsThroughPullRequests
    ) {
      yield* finish(
        request,
        "canceled",
        "This project merges outside Cake; auto-merge is unavailable.",
        true,
      );
      continue;
    }
    if (request.runId !== current.autoMergeRunId) {
      yield* finish(
        request,
        "canceled",
        "Auto-merge authorization expired; fresh validated completion required",
        true,
      );
      continue;
    }
    /** Its own attempt, put back in line because the session worked again. */
    const postponed =
      operation?.automatic === true &&
      operation.phase === "stalled" &&
      !operation.cancellationRequested &&
      operation.autoMergeRequestId === request.id;
    // A repair declaration belongs to its live predecessor operation. Dismissal
    // must not turn that follow-up into an independent task (or survive off/on).
    if (request.repairAttempt !== undefined && !repairPredecessor && !postponed) {
      yield* finish(
        request,
        "canceled",
        "Automatic repair was canceled; fresh task readiness required",
        true,
      );
      continue;
    }
    const owner = (yield* worktrees.records()).find(
      (item) => item.worktreePath === request.workspacePath,
    );
    if (
      !request.projectPath ||
      !owner ||
      owner.projectPath !== request.projectPath ||
      owner.state === "resolved" ||
      owner.state === "missing" ||
      owner.state === "discarded" ||
      !application.snapshot().projects.some((item) => item.path === request.projectPath)
    ) {
      yield* finish(
        request,
        "canceled",
        "Owning project is unavailable; fresh readiness required",
        true,
      );
      continue;
    }
    const owningProjectChatSessionId = projectChatSessionId(request.projectPath);
    const project = current.autoMergeProjects?.find(
      (item) => item.projectPath === request.projectPath,
    );
    const fastTrack = yield* takesFastTrack(request);
    const queued =
      !fastTrack &&
      joinsMergeQueue(
        application.snapshot().projects.find((item) => item.path === request.projectPath),
        owner,
      );
    const document = yield* storage.state();
    const hold = landingHoldReason(document, request.sessionId);
    // The task's own settlement authorizes readiness; delivery to the requester is independent.
    const wait =
      request.state === "pending"
        ? ["task-completion", "Waiting for task completion"]
        : sessionPurpose(document, request.sessionId) !== "delegated"
          ? ["manual-only", "Manual landing only: User Sessions (My sessions) never auto-merge"]
          : !isDirectProjectChatDelegation(document, request, owningProjectChatSessionId)
            ? [
                "not-direct",
                "Manual landing only: not directly delegated by this project’s Project Chat",
              ]
            : !project?.enabled && !queued
              ? ["disabled", "Auto-merge is off; ready for manual landing"]
              : (yield* workIn(request.workspacePath)) !== undefined
                ? ["session-busy", waitingForIdle]
                : // The queue keeps held work in its place, as it does for its own holds.
                  !queued && hold !== undefined
                  ? ["landing-hold", landingHeld(hold)]
                  : request.needsQueueCheck && !queued && !fastTrack
                    ? [
                        "check-required",
                        "Nothing checked this work, and the project has no check command any more; fresh validated readiness required",
                      ]
                    : undefined;
    if (wait) {
      const [reason, message] = wait;
      if (yield* storage.updateAutoMerge(request.id, request.state, message, undefined, request))
        yield* Effect.logInfo("Merge admission waiting", {
          sessionId: request.sessionId,
          turnId: request.id,
          reason,
        });
      continue;
    }
    // The queue takes work in without the switch, which says there only who starts its batches.
    if (!queued && project?.enabled && project.epoch !== request.epoch) {
      yield* finish(
        request,
        "canceled",
        "Auto-merge authorization expired; fresh validated completion required",
        true,
      );
      continue;
    }
    if (
      queued &&
      (!operation || ["landed", "complete", "failed", "stalled"].includes(operation.phase))
    ) {
      if (operation?.phase === "stalled") {
        if (!operation.automatic) {
          yield* finish(request, "failed", stalledByHand(operation));
          continue;
        }
        // Parked by an earlier attempt without the queue, which now takes over.
        yield* worktrees.releaseLanding(request.workspacePath, operation.operationId);
        yield* SubscriptionRef.update(coordinator.state, (state) => {
          if (state.operations.get(request.workspacePath) !== operation) return state;
          const operations = new Map(state.operations);
          operations.delete(request.workspacePath);
          return { ...state, operations };
        });
      }
      yield* storage.queueAutoMerge(request, yield* Clock.currentTimeMillis);
      continue;
    }
    const authorize = Effect.fn("AutoMerge.authorize")(
      function* (repairReminder: boolean) {
        const owner = (yield* worktrees.records()).find(
          (item) => item.worktreePath === request.workspacePath,
        );
        const busy = (yield* workIn(request.workspacePath)) !== undefined;
        const document = yield* storage.state();
        const authorization = yield* SubscriptionRef.get(coordinator.state);
        const latest = document.autoMergeRequests?.find((item) => item.id === request.id);
        const authorizedProject = authorization.autoMergeProjects?.find(
          (item) => item.projectPath === request.projectPath,
        );
        if (
          !authorizedProject?.enabled ||
          authorizedProject.epoch !== request.epoch ||
          !owner ||
          owner.projectPath !== request.projectPath ||
          owner.state === "resolved" ||
          owner.state === "missing" ||
          owner.state === "discarded" ||
          sessionPurpose(document, request.sessionId) !== "delegated" ||
          !isDirectProjectChatDelegation(
            document,
            request,
            projectChatSessionId(authorizedProject.projectPath),
          ) ||
          !application
            .snapshot()
            .projects.some(
              (item) =>
                item.path === request.projectPath &&
                item.autoMergeEnabled &&
                item.settings?.worktreeLanding !== "pull-request",
            ) ||
          latest?.state !== "landing" ||
          latest.attempt !== request.attempt ||
          latest.runId !== authorization.autoMergeRunId ||
          latest.runId !== request.runId ||
          latest.epoch !== request.epoch ||
          latest.readyToMerge === repairReminder ||
          authorization.operations.get(request.workspacePath)?.operationId !== operationId ||
          authorization.operations.get(request.workspacePath)?.cancellationRequested === true ||
          latest.commit !== request.commit ||
          // Without that, it belongs in the queue.
          (fastTrack && !(yield* takesFastTrack(request))) ||
          busy
        )
          return yield* new WorktreeLandingError({
            operation: "autoMerge",
            message:
              "Auto-merge was disabled or readiness became stale; session remains unresolved",
          });
      },
      Effect.mapError(
        (error) => new WorktreeLandingError({ operation: "autoMerge", message: error.message }),
      ),
    );
    // Reconcile the source operation before scheduling. Unrelated operations are
    // admitted by the engine's repository-keyed FIFO, not an app-wide scheduler gate.
    if (operation && !["landed", "complete", "failed"].includes(operation.phase)) {
      if (operation.phase !== "stalled") continue;
      if (!operation.automatic) {
        yield* finish(request, "failed", stalledByHand(operation));
        continue;
      }
      // start atomically replaces only a parked automatic attempt. Do not cancel:
      // its Git recovery metadata must survive the fresh authorized attempt.
      yield* worktrees.releaseLanding(request.workspacePath, operation.operationId);
    }
    const admitted = { ...request, state: "landing" as const };
    /** A follow-up turn is over once the agents that it left running are, too. */
    const promptAndSettle = (text: string) =>
      agent.promptAndWait({ sessionId: request.sessionId, text }).pipe(
        Effect.tap(() =>
          workIn(request.workspacePath).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              while: (work) => work === "background",
            }),
          ),
        ),
      );
    if (!(yield* storage.updateAutoMerge(request.id, "landing", undefined, undefined, request)))
      continue;
    yield* recordActivity({
      id: `auto-merge:${operationId}:started`,
      kind: "automation",
      title: "Auto-merge",
      trigger: "Validated task readiness",
      outcome: "Started",
      projectPath: request.projectPath,
      sessionId: request.sessionId,
    });
    yield* landings
      .start({
        operationId,
        workspacePath: request.workspacePath,
        sessionId: request.sessionId,
        strategy: "preserve",
        allowDirtyTarget: false,
        commitBeforeLanding: false,
        resolveAfterLanding: true,
        automatic: {
          requestId: request.id,
          commit: request.commit,
          authorize: authorize(false).pipe(Effect.provideContext(services)),
          postpone: Effect.gen(function* () {
            if ((yield* workIn(request.workspacePath)) !== "background") return false;
            // Not applied if the declaration was withdrawn meanwhile. Authorization then says so.
            return yield* storage.updateAutoMerge(
              request.id,
              "ready",
              waitingForIdle,
              undefined,
              admitted,
            );
          }).pipe(
            Effect.mapError(
              (error) =>
                new WorktreeLandingError({ operation: "autoMerge", message: error.message }),
            ),
            Effect.provideContext(services),
          ),
          revalidate: Effect.fn("AutoMerge.revalidate")((text, reason, repairFingerprint) => {
            const cleanRebase = reason === "clean-rebase";
            const label = cleanRebase ? "Automatic clean-rebase validation" : "Automatic repair";
            const operation = cleanRebase ? "revalidation" : "repair";
            const repairing = { ...admitted, readyToMerge: false };
            let expected = admitted;
            return Effect.gen(function* () {
              yield* authorize(false);
              // Retire Git permission, retaining the attempt while its repair is in flight.
              const retired = yield* storage.updateAutoMerge(
                request.id,
                "landing",
                undefined,
                undefined,
                admitted,
                false,
              );
              if (!retired)
                return yield* new WorktreeLandingError({
                  operation,
                  message: "Automatic repair lost authorization; no retry or resolution occurred.",
                });
              expected = repairing;
              if (!cleanRebase) {
                if (!repairFingerprint)
                  return yield* new WorktreeLandingError({
                    operation,
                    message:
                      "Automatic repair stopped: Git repair progress could not be determined; no merge or resolution occurred.",
                  });
                const progress = (yield* SubscriptionRef.get(coordinator.state))
                  .autoMergeRepairProgress;
                let ancestor: AutoMergeRequest | undefined = request;
                while (ancestor) {
                  if (progress?.get(ancestor.id) === repairFingerprint)
                    return yield* new WorktreeLandingError({
                      operation,
                      message:
                        "Automatic repair stopped: the same conflicts recurred with unchanged source content and target commit after an earlier repair; no progress, merge or resolution occurred.",
                    });
                  const predecessorId: string | undefined = ancestor.repairOfRequestId;
                  ancestor = requests.find(
                    (item) =>
                      item.id === predecessorId &&
                      item.sessionId === request.sessionId &&
                      item.workspacePath === request.workspacePath &&
                      item.runId === request.runId,
                  );
                }
                yield* SubscriptionRef.update(coordinator.state, (state) => ({
                  ...state,
                  autoMergeRepairProgress: new Map(state.autoMergeRepairProgress).set(
                    request.id,
                    repairFingerprint,
                  ),
                }));
              }
              const outcome = yield* promptAndSettle(
                cleanRebase
                  ? `${text}\n\nAutomatic clean-rebase validation: call worktrees.reportReadiness after the final-HEAD checks pass; Cake records the current HEAD. No new commit is needed unless validation requires code changes. Do not call worktrees.merge, resolve sessions, or change Auto-merge. Cake will retry only after successful turn completion and fresh current authorization. Report validation failures honestly.`
                  : `${text}\n\nAutomatic landing repair: own routine merge/rebase conflicts. Repeat the checks for files that both sides or the repair changed, commit, then call worktrees.reportReadiness; Cake records the current HEAD, so no commit hash is needed. Do not call worktrees.merge, resolve sessions, or change Auto-merge. Cake will retry only after successful turn completion and fresh current authorization. Report genuine repair failures or ambiguous design/permission decisions honestly.`,
              );
              let problem = yield* validationProblem(request, cleanRebase);
              // Missing, invalid or withdrawn readiness after a successful turn gets exactly
              // one specific reminder. Stopped, failed or unknown turns are never re-prompted.
              if (problem && outcome === "complete") {
                yield* landings.revokeReadiness(request.workspacePath, request.id);
                yield* authorize(true);
                yield* promptAndSettle(
                  cleanRebase
                    ? `${label} is not finished: ${problem}\n\nFinish the checks for the shared files against the final HEAD, then call worktrees.reportReadiness {readyToMerge: true, taskCompleted: true, validationPassed: true}. No new commit is needed unless code changes are required. Do not call worktrees.merge, resolve sessions, or change Auto-merge. This is the only reminder: if readiness is still missing or invalid when this turn ends, automatic landing stops. Report any validation blocker instead of reporting readiness.`
                    : `Automatic landing repair is not finished: ${problem}\n\nFinish the repair, commit, repeat the checks for files that both sides or the repair changed, then call worktrees.reportReadiness {readyToMerge: true, taskCompleted: true, validationPassed: true}; Cake records the current HEAD. Do not call worktrees.merge, resolve sessions, or change Auto-merge. This is the only reminder: if readiness is still missing or invalid when this turn ends, automatic landing stops. If you cannot finish the repair, say so instead of reporting readiness.`,
                );
                problem = yield* validationProblem(request, cleanRebase);
              }
              if (problem)
                return yield* new WorktreeLandingError({
                  operation,
                  message: `${
                    outcome === "complete"
                      ? `${label} stopped after one reminder`
                      : outcome
                        ? `${label} turn ${outcome === "aborted" ? "was stopped" : "failed"}`
                        : `${label} turn ended with an unknown outcome`
                  } without fresh validated completion: ${problem} No retry or resolution occurred.`,
                });
              yield* storage.updateAutoMerge(
                request.id,
                "canceled",
                "Repair requires fresh readiness",
                undefined,
                repairing,
              );
            }).pipe(
              Effect.mapError(
                (error) => new WorktreeLandingError({ operation, message: error.message }),
              ),
              Effect.tapError((error) =>
                finish(expected, "failed", error.message, true).pipe(
                  Effect.andThen(landings.revokeReadiness(request.workspacePath, request.id)),
                  Effect.mapError(
                    (failure) => new WorktreeLandingError({ operation, message: failure.message }),
                  ),
                ),
              ),
              Effect.provideContext(services),
            );
          }),
          onLanded: announceMerged(request, request.projectPath).pipe(
            Effect.provideContext(services),
            Effect.ignore,
          ),
        },
      })
      .pipe(Effect.catch((error) => finish(admitted, "failed", error.message)));
    // Read the next request only after the launched operation is observed on a later pass.
    return;
  }
});
