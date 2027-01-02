import { Clock, Effect, SubscriptionRef } from "effect";
import type { AutoMergeRequest, MergeReadiness } from "../../contracts/worktrees/auto-merge";
import { WorktreeLandingError } from "../../contracts/worktrees/worktree-landing-data";
import {
  CakeSessionRuntimes,
  type SessionRuntimeTarget,
} from "../../services/integrations/CakeSessionRuntimes";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { WorktreeLandingCoordinator } from "../../services/worktrees/WorktreeLandingCoordinator";
import {
  landingHoldReason,
  onFastTrack,
  workTitle,
} from "../../contracts/session-families/session-family-document";
import {
  delegatorOf,
  landsByProjectSettings,
} from "../../contracts/worktrees/auto-merge-delegation";
import { removeProject } from "../application/application";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { fastTrackProblem, joinsMergeQueue } from "./mergeQueuePolicy";
import * as worktreeLifecycle from "./worktreeLifecycle";

const mergingStatus = "Merging finished work of delegated sessions";

/** Restore only the preference, after ApplicationState hydration and before workers/endpoints.
 * Run identity and epochs stay fresh: no previous-run readiness is authorized here.
 */
export const initialize = Effect.fn("AutoMerge.initialize")(function* () {
  const projects = (yield* ApplicationState).snapshot().projects;
  const coordinator = yield* WorktreeLandingCoordinator;
  yield* SubscriptionRef.update(coordinator.state, (state) => ({
    ...state,
    autoMergeProjects: projects.map((project) => ({
      projectPath: project.path,
      enabled: project.autoMergeEnabled ?? false,
      epoch: crypto.randomUUID(),
      status: project.autoMergeEnabled ? mergingStatus : "Off",
    })),
  }));
});

const projectLock = (projectPath: string) => `auto-merge-toggle:${projectPath}`;

/** Whoever switches Auto-merge waits until this is done, or this waits for the switch. */
export const whileSwitchHeld = <A, E, R>(
  projectPaths: ReadonlyArray<string>,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.flatMap(SessionFamilyStorage, (storage) =>
    [...new Set(projectPaths)]
      .sort()
      .reduceRight(
        (inner, projectPath) => storage.withCreationLock(projectLock(projectPath), inner),
        effect,
      ),
  );

/** Removal retires declarations before the root can acquire another opt-in. */
export const removeRegistration = Effect.fn("AutoMerge.removeRegistration")(function* (
  projectPath: string,
) {
  const storage = yield* SessionFamilyStorage;
  const coordinator = yield* WorktreeLandingCoordinator;
  return yield* storage.withCreationLock(
    projectLock(projectPath),
    Effect.gen(function* () {
      yield* storage.retireProjectAutoMerge(projectPath);
      const state = yield* removeProject(projectPath);
      yield* SubscriptionRef.update(coordinator.state, (current) => ({
        ...current,
        autoMergeProjects: current.autoMergeProjects?.filter(
          (item) => item.projectPath !== projectPath,
        ),
      }));
      return state;
    }).pipe(Effect.uninterruptible),
  );
});

export const setEnabled = Effect.fn("AutoMerge.setEnabled")(function* (
  projectPath: string,
  enabled: boolean,
) {
  const application = yield* ApplicationState;
  const coordinator = yield* WorktreeLandingCoordinator;
  const storage = yield* SessionFamilyStorage;
  const clock = yield* Clock.Clock;
  const startedAt = clock.monotonicTimeNanosUnsafe();
  type Phase = "wait" | "authorization" | "preference" | "publish";
  let phase: Phase = "wait";
  let phaseStartedAt = startedAt;
  let completed = false;
  const phasesMs: Partial<Record<Phase, number>> = {};
  const enter = (next: Phase) => {
    const now = clock.monotonicTimeNanosUnsafe();
    phasesMs[phase] = Number(now - phaseStartedAt) / 1e6;
    phaseStartedAt = now;
    phase = next;
  };
  yield* storage
    .withCreationLock(
      projectLock(projectPath),
      Effect.gen(function* () {
        if (!application.snapshot().projects.some((project) => project.path === projectPath))
          return yield* new WorktreeLandingError({
            operation: "setAutoMerge",
            message:
              "Auto-merge requires an exact registered project root; no global authorization exists.",
          });
        const current = yield* SubscriptionRef.get(coordinator.state);
        const previous = current.autoMergeProjects?.find(
          (item) => item.projectPath === projectPath,
        );
        if (Boolean(previous?.enabled) === enabled) {
          completed = true;
          return;
        }
        enter("authorization");
        const epoch = crypto.randomUUID();
        const runId = current.autoMergeRunId ?? crypto.randomUUID();
        if (enabled) yield* storage.authorizeAutoMerge(runId, epoch, projectPath);
        // Commit the project preference before publishing success to any window. Once
        // persistence starts, finish publication together with it, even on interruption.
        yield* Effect.gen(function* () {
          enter("preference");
          yield* application.transact((state) =>
            Effect.succeed({
              ...state,
              projects: state.projects.map((project) =>
                project.path === projectPath ? { ...project, autoMergeEnabled: enabled } : project,
              ),
            }),
          );
          enter("publish");
          yield* SubscriptionRef.update(coordinator.state, (state) => ({
            ...state,
            autoMergeRunId: runId,
            autoMergeProjects: [
              ...(state.autoMergeProjects ?? []).filter((item) => item.projectPath !== projectPath),
              {
                projectPath,
                enabled,
                epoch,
                status: enabled ? mergingStatus : "Off",
              },
            ],
          }));
          completed = true;
        }).pipe(Effect.uninterruptible);
      }),
    )
    .pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          const finishedAt = clock.monotonicTimeNanosUnsafe();
          const totalMs = Number(finishedAt - startedAt) / 1e6;
          if (totalMs < 1_000) return Effect.void;
          phasesMs[phase] = Number(finishedAt - phaseStartedAt) / 1e6;
          // Numeric timings only. Preference includes ApplicationState's own lock/save timing;
          // nested durations overlap, and must not be summed. No project or readiness data.
          return Effect.logWarning("Slow auto-merge toggle", {
            enabled,
            completed,
            phase,
            phasesMs,
            totalMs,
          });
        }),
      ),
    );
});

const listed = (files: ReadonlyArray<string>) =>
  `${files.slice(0, 5).join(", ")}${files.length > 5 ? ` and ${files.length - 5} more` : ""}`;

/** Why the checkout cannot be declared ready as-is, or its HEAD. A supplied commit (full or
 * prefix) is only an assertion: Cake always records the checkout's actual HEAD. */
export const inspectReadyHead = Effect.fn("AutoMerge.inspectReadyHead")(function* (
  workspacePath: string,
  asserted?: string,
) {
  const state = yield* (yield* ManagedWorktrees)
    .headState(workspacePath)
    .pipe(
      Effect.mapError(
        (error) => new WorktreeLandingError({ operation: "readiness", message: error.message }),
      ),
    );
  if (!state)
    return { problem: "The managed worktree is unavailable; readiness needs its checkout." };
  if (state.rebasing || state.merging)
    return {
      head: state.head,
      problem: `A ${state.rebasing ? "rebase" : "merge"} is still in progress. Resolve, stage and continue it until Git finishes.`,
    };
  if (state.changedFiles.length)
    return {
      head: state.head,
      problem: `The worktree has ${state.changedFiles.length} uncommitted or untracked file(s): ${listed(state.changedFiles)}. Commit or discard them first.`,
    };
  if (asserted && !state.head.startsWith(asserted.toLowerCase()))
    return {
      head: state.head,
      problem: `HEAD is ${state.head}; you passed ${asserted}. Omit validatedCommit to declare the current HEAD, or commit the validated work first.`,
    };
  return { head: state.head };
});

/** What the user sees as its title. */
const titleOf = Effect.fn("AutoMerge.titleOf")(function* ({
  sessionId,
  workingDirectory,
  sessionDirectory,
}: Pick<SessionRuntimeTarget, "sessionId" | "workingDirectory" | "sessionDirectory">) {
  return yield* (yield* CakeSessionRuntimes)
    .catalogEntry({ workingDirectory, sessionDirectory }, sessionId)
    .pipe(
      Effect.map((entry) => entry?.title),
      Effect.orElseSucceed(() => undefined),
    );
});

/** A declaration is metadata for the executing turn, not a second completion report. */
export const report = Effect.fn("AutoMerge.reportReadiness")(function* (
  target: Pick<SessionRuntimeTarget, "sessionId" | "workingDirectory" | "sessionDirectory">,
  readiness: MergeReadiness,
) {
  const storage = yield* SessionFamilyStorage;
  if (!readiness.readyToMerge) {
    yield* storage.invalidateAutoMerge(
      target.workingDirectory,
      undefined,
      "The session revoked merge readiness",
    );
    return { eligible: false as const, reason: "Merge readiness was revoked." };
  }
  if (
    (yield* storage.state()).spawnedSessions.some(
      (spawn) => spawn.sessionId === target.sessionId && spawn.landingHold === "agent-review",
    )
  )
    return {
      eligible: false as const,
      reason:
        "Project Chat has automatic landing on hold for agent review. After release, declare fresh readiness in a new turn. Checks that passed on the unchanged HEAD still count; check only later changes.",
    };
  const record = (yield* (yield* ManagedWorktrees).records()).find(
    (item) => item.worktreePath === target.workingDirectory,
  );
  if (!record)
    return yield* new WorktreeLandingError({
      operation: "readiness",
      message: "Merge readiness requires a Cake-managed worktree.",
    });
  yield* worktreeLifecycle.requireDirectMerge(record.projectPath);
  const owner = (yield* ApplicationState)
    .snapshot()
    .projects.find((item) => item.path === record.projectPath);
  // The merge queue checks what it merges, so its sessions do not have to claim that they did. Work
  // joins it whoever starts its batches.
  const checkedByQueue =
    joinsMergeQueue(owner, record) &&
    landsByProjectSettings(yield* storage.state(), {
      sessionId: target.sessionId,
      projectPath: record.projectPath,
    });
  if (!readiness.taskCompleted || !(readiness.validationPassed || checkedByQueue))
    return yield* new WorktreeLandingError({
      operation: "readiness",
      message: "Finish the task and all necessary validation before declaring readiness.",
    });
  // Fail at call time instead of accepting a declaration that landing would later reject.
  const inspected = yield* inspectReadyHead(target.workingDirectory, readiness.validatedCommit);
  if (inspected.problem !== undefined || !inspected.head)
    return yield* new WorktreeLandingError({
      operation: "readiness",
      message: inspected.problem
        ? `${inspected.problem} Then report readiness.`
        : "Cake could not read the worktree HEAD.",
    });
  const head = inspected.head;
  const projectPath = record.projectPath;
  if (!projectPath || !owner)
    return yield* new WorktreeLandingError({
      operation: "readiness",
      message: `No registered owning project for managed workspace ${target.workingDirectory}.`,
    });
  const family = yield* storage.familyForMember(target.sessionId);
  if (family && family.parentSessionId !== target.sessionId)
    return yield* new WorktreeLandingError({
      operation: "readiness",
      message: `Only the root of this Session Family, session ${family.parentSessionId}, can declare readiness, for the work of the whole family. Commit your work and report it to your parent.`,
    });
  const ids = yield* (yield* CakeSessionRuntimes).executingTurnIds(target);
  // Steering and coordination inputs are consumed into one run, and one of them anchors it: the
  // oldest, or the latest where the run continues turns that waited for the background. Whatever
  // settles with it shares the declaration.
  const id = ids[0];
  if (!id)
    return yield* new WorktreeLandingError({
      operation: "readiness",
      message: `Readiness requires an executing task run for session ${target.sessionId}; executing input count=${ids.length}, ids=${JSON.stringify(ids)}.`,
    });
  const application = yield* ApplicationState;
  const coordinator = yield* WorktreeLandingCoordinator;
  const title = workTitle(yield* storage.state(), target.sessionId) ?? (yield* titleOf(target));
  return yield* storage.withCreationLock(
    projectLock(projectPath),
    Effect.gen(function* () {
      if (!application.snapshot().projects.some((item) => item.path === projectPath))
        return yield* new WorktreeLandingError({
          operation: "readiness",
          message: "The owning project is no longer registered.",
        });
      const state = yield* SubscriptionRef.get(coordinator.state);
      if (!state.autoMergeRunId)
        return {
          eligible: false as const,
          reason: "Readiness requires a current app-run identity.",
        };
      const document = yield* storage.state();
      const foreignTurns = document.turns.filter(
        (turn) => ids.includes(turn.turnId) && turn.sessionId !== target.sessionId,
      );
      if (foreignTurns.length)
        return yield* new WorktreeLandingError({
          operation: "readiness",
          message: `Executing inputs do not belong to session ${target.sessionId}; count=${ids.length}, ids=${JSON.stringify(ids)}, foreign ids=${JSON.stringify(foreignTurns.map((turn) => turn.turnId))}.`,
        });
      const request: AutoMergeRequest = {
        id,
        sessionId: target.sessionId,
        workspacePath: target.workingDirectory,
        projectPath,
        epoch:
          state.autoMergeProjects?.find((item) => item.projectPath === projectPath)?.epoch ?? "",
        runId: state.autoMergeRunId,
        commit: head,
        state: "pending",
        message: "Waiting for task completion",
        readyToMerge: true,
        ...(readiness.validationPassed ? null : { needsQueueCheck: true as const }),
      };
      const coordinatorSessionId = delegatorOf(document, request);
      if (coordinatorSessionId !== undefined) Object.assign(request, { coordinatorSessionId });
      if (title !== undefined) Object.assign(request, { title });
      const operation = state.operations.get(target.workingDirectory);
      if (
        operation?.automatic &&
        !operation.cancellationRequested &&
        operation.sessionId === target.sessionId &&
        (operation.phase === "resolving" ||
          operation.phase === "validating" ||
          operation.phase === "stalled")
      ) {
        const previous = document.autoMergeRequests?.find(
          (item) => item.id === operation.autoMergeRequestId,
        );
        if (previous)
          Object.assign(request, {
            repairAttempt: (previous.repairAttempt ?? 0) + 1,
            repairOfRequestId: previous.id,
          });
      }
      yield* storage.recordAutoMerge(request);
      const stored = (yield* storage.state()).autoMergeRequests?.find((item) => item.id === id);
      if (!stored) return { eligible: false as const, reason: "Readiness was not retained." };
      if (stored.runId !== state.autoMergeRunId)
        return {
          eligible: false as const,
          reason:
            "This turn’s declaration expired at restart. Validate the current HEAD and declare readiness in a new turn.",
        };
      if (
        stored.sessionId !== target.sessionId ||
        stored.workspacePath !== target.workingDirectory ||
        stored.projectPath !== projectPath
      )
        return {
          eligible: false as const,
          reason: "Stored readiness does not match this session or workspace.",
        };
      if (stored.commit !== head)
        return {
          eligible: false as const,
          reason: `This run already declared readiness for ${stored.commit}, but HEAD is now ${head}. A run's declaration is not replaced; landing will reject the earlier commit as stale.`,
        };
      if (stored.needsQueueCheck && !checkedByQueue)
        return {
          eligible: false as const,
          reason:
            "This run already declared readiness that relies on the project's check command, which is gone. Validate and declare readiness in a new turn.",
        };
      if (!stored.readyToMerge || (stored.state !== "pending" && stored.state !== "ready"))
        return {
          eligible: false as const,
          reason:
            stored.message ??
            `Readiness is ${stored.state}; it is not awaiting task completion or landing.`,
        };
      // The worker separately enforces toggle/epoch authorization, settlement and Git safety.
      const landingHold = landingHoldReason(document, target.sessionId);
      yield* Effect.logInfo("Merge readiness recorded", {
        sessionId: target.sessionId,
        turnId: id,
        commit: head,
        held: landingHold !== undefined,
        needsQueueCheck: !!stored.needsQueueCheck,
      });
      return {
        eligible: true as const,
        ...(landingHold === undefined ? null : { landingHold }),
        ...(onFastTrack(document, target.sessionId) && !fastTrackProblem(owner)
          ? { fastTrack: true as const }
          : null),
      };
    }),
  );
});
