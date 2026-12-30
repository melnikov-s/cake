import { Effect, Option, SubscriptionRef } from "effect";
import type { FastTrackResult } from "../../contracts/worktrees/fast-track";
import { isDirectProjectChatDelegation } from "../../contracts/worktrees/auto-merge-delegation";
import { isOpenWorktree } from "../../contracts/worktrees/managed-worktree-data";
import { WorktreeLandingError } from "../../contracts/worktrees/worktree-landing-data";
import {
  landingHoldReason,
  onFastTrack,
} from "../../contracts/session-families/session-family-document";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { MergeQueueStorage } from "../../services/storage/MergeQueueStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { WorktreeLandingCoordinator } from "../../services/worktrees/WorktreeLandingCoordinator";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { whileSwitchHeld } from "./autoMergeReadiness";
import { operationIdOf } from "./autoMergeSettlement";
import { fastTrackProblem, joinsMergeQueue } from "./mergeQueuePolicy";

/**
 * Whether a session goes through the merge queue or on the fast track. The user and the Project Chat
 * that delegated it decide that, never the session itself. What follows from the choice when
 * something merges is `takesFastTrack`.
 */

/** Publishes which open sessions skip the queue, and which of them the user can still change. */
export const publish = Effect.fn("FastTrack.publish")(function* () {
  const { state } = yield* WorktreeLandingCoordinator;
  const document = yield* (yield* SessionFamilyStorage).state();
  const { projects } = (yield* ApplicationState).snapshot();
  const allowed = new Map(
    projects.flatMap((project) =>
      fastTrackProblem(project) === undefined ? [[project.path, project] as const] : [],
    ),
  );
  const records = new Map(
    (yield* (yield* ManagedWorktrees).records()).map((record) => [record.worktreePath, record]),
  );
  const landing = new Set(
    (document.autoMergeRequests ?? []).flatMap((item) =>
      item.state === "landing" && item.queuedAt === undefined ? [item.sessionId] : [],
    ),
  );
  const fastTracks = document.spawnedSessions.flatMap(
    ({ sessionId, projectPath, workingDirectory, fastTrack }) => {
      const record = records.get(workingDirectory);
      const project = allowed.get(projectPath);
      return record &&
        project &&
        isOpenWorktree(record) &&
        joinsMergeQueue(project, record) &&
        isDirectProjectChatDelegation(
          document,
          { sessionId, projectPath, workspacePath: workingDirectory },
          projectChatSessionId(projectPath),
        )
        ? [
            {
              sessionId,
              enabled: fastTrack === true,
              ...(landing.has(sessionId) ? { landing: true as const } : null),
            },
          ]
        : [];
    },
  );
  yield* SubscriptionRef.updateSome(state, (current) =>
    JSON.stringify(current.fastTracks ?? []) === JSON.stringify(fastTracks)
      ? Option.none()
      : Option.some({ ...current, fastTracks }),
  );
});

/**
 * Saves the choice. Undefined, or why nothing changed. A merge that is just happening is finished
 * first. `before` can still refuse once nothing else changes any more.
 */
export const choose = Effect.fn("FastTrack.choose")(function* <A, E, R>(
  { projectPath, sessionId, enabled }: FastTrackChoice,
  before: Effect.Effect<A | undefined, E, R>,
) {
  const storage = yield* SessionFamilyStorage;
  const application = yield* ApplicationState;
  return yield* whileSwitchHeld(
    [projectPath],
    Effect.gen(function* () {
      const project = application.snapshot().projects.find((item) => item.path === projectPath);
      const refused = enabled ? fastTrackProblem(project) : undefined;
      if (refused !== undefined) return { problem: refused };
      const instead = yield* before;
      if (instead !== undefined) return { instead };
      const problem = yield* storage.setFastTrack(
        sessionId,
        projectChatSessionId(projectPath),
        enabled,
      );
      return problem === undefined ? {} : { problem };
    }),
  );
});
interface FastTrackChoice {
  readonly projectPath: string;
  readonly sessionId: string;
  readonly enabled: boolean;
}

/** Whether the choice merges finished work at once, and whether that takes it out of a batch. */
const mergesNow = Effect.fn("FastTrack.mergesNow")(function* (sessionId: string) {
  const document = yield* (yield* SessionFamilyStorage).state();
  const latest = document.autoMergeRequests?.findLast((item) => item.sessionId === sessionId);
  if (
    onFastTrack(document, sessionId) ||
    !latest?.readyToMerge ||
    (latest.state !== "ready" && latest.state !== "pending") ||
    landingHoldReason(document, sessionId) !== undefined
  )
    return undefined;
  const { holds } = yield* SubscriptionRef.get((yield* MergeQueueStorage).state);
  if (holds.some((hold) => hold.sessionId === sessionId)) return undefined;
  const { mergeBatches } = yield* SubscriptionRef.get((yield* WorktreeLandingCoordinator).state);
  const id = operationIdOf(latest);
  return {
    outcome: "confirm",
    inBatch: [...(mergeBatches?.values() ?? [])].some(({ running }) => running?.requestIds.has(id)),
  } satisfies FastTrackResult;
});

/** The user's choice in the session's menu. Finished work merges only after the user confirmed. */
export const chooseAsUser = Effect.fn("FastTrack.chooseAsUser")(function* ({
  sessionId,
  enabled,
  confirmed,
}: {
  readonly sessionId: string;
  readonly enabled: boolean;
  readonly confirmed?: boolean | undefined;
}): Effect.fn.Return<
  FastTrackResult,
  WorktreeLandingError,
  Effect.Services<ReturnType<typeof mergesNow> | ReturnType<typeof publish>>
> {
  const refuse = (message: string) =>
    new WorktreeLandingError({ operation: "setFastTrack", message });
  const act = Effect.gen(function* () {
    const { spawnedSessions } = yield* (yield* SessionFamilyStorage).state();
    const projectPath = spawnedSessions.find((item) => item.sessionId === sessionId)?.projectPath;
    if (projectPath === undefined)
      return yield* refuse("Only work that Project Chat delegated goes through the merge queue.");
    const { problem, instead } = yield* choose(
      { projectPath, sessionId, enabled },
      enabled && !confirmed ? mergesNow(sessionId) : Effect.undefined,
    );
    if (problem !== undefined) return yield* refuse(problem);
    if (instead) return instead;
    yield* Effect.logInfo("The user changed how a session merges", { sessionId, enabled });
    yield* publish();
    return { outcome: "saved" } as const;
  });
  return yield* act.pipe(Effect.mapError((error) => refuse(error.message)));
});
