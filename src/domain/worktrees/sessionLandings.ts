import { Effect, Option, Schema, Stream, SubscriptionRef } from "effect";
import { projectTodoSessionIds } from "../../contracts/projects/project-todos";
import {
  landingHoldReason,
  type SessionFamilyDocument,
} from "../../contracts/session-families/session-family-document";
import type { AutoMergeRequest } from "../../contracts/worktrees/auto-merge";
import { isDirectProjectChatDelegation } from "../../contracts/worktrees/auto-merge-delegation";
import { SessionLanding } from "../../contracts/worktrees/session-landing";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import {
  WorktreeLandingCoordinator,
  type WorktreeLandingCoordinatorState,
} from "../../services/worktrees/WorktreeLandingCoordinator";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { hasMergeQueue } from "./mergeQueuePolicy";

interface LandingFacts {
  readonly document: SessionFamilyDocument;
  readonly landing: WorktreeLandingCoordinatorState;
}

/** Cake merges nothing else by itself. */
const delegatedByProjectChat = (document: SessionFamilyDocument, request: AutoMergeRequest) =>
  request.projectPath !== undefined &&
  isDirectProjectChatDelegation(document, request, projectChatSessionId(request.projectPath));

/** Cake lands it without another turn, or is at it. In the merge queue the user may have to start
 * the batch. */
export function landingPending(sessionId: string, { document, landing }: LandingFacts) {
  for (const operation of landing.operations.values())
    if (
      operation.sessionId === sessionId &&
      !["landed", "complete", "failed"].includes(operation.phase) &&
      // Nobody finishes a stalled landing that Cake did not start.
      (operation.phase !== "stalled" || operation.automatic)
    )
      return true;
  // Nothing ends the hold by itself, so the readiness beneath it is no next step.
  if (landingHoldReason(document, sessionId) !== undefined) return false;
  // Its merge queue stopped, and nothing starts it again.
  if (landing.stoppedWork?.has(sessionId)) return false;
  const request = document.autoMergeRequests?.findLast((item) => item.sessionId === sessionId);
  if (!request?.readyToMerge) return false;
  if (request.state === "landing") return true;
  if (request.state !== "ready") return false;
  const preference = landing.autoMergeProjects?.find(
    (item) => item.projectPath === request.projectPath,
  );
  return (
    request.queuedAt !== undefined ||
    (preference?.enabled === true &&
      preference.epoch === request.epoch &&
      landing.autoMergeRunId === request.runId &&
      delegatedByProjectChat(document, request))
  );
}

/** Undefined if the session has no finished work that still has to land. */
function landingOf(
  sessionId: string,
  facts: LandingFacts,
  queueProjects: ReadonlySet<string>,
): Omit<SessionLanding, "sessionId"> | undefined {
  const { document, landing } = facts;
  const request = document.autoMergeRequests?.findLast((item) => item.sessionId === sessionId);
  // Resolving withdraws the readiness of work that just merged.
  if (document.pendingWithdrawals?.includes(sessionId)) return { state: "underway" };
  if (landingPending(sessionId, facts))
    return { state: landing.waitsForUser?.get(sessionId) ?? "underway" };
  const over = request?.state === "failed" || request?.outcome?.merged === true;
  // Project Chat has the next step. What failed or already merged is not what it waits with.
  if (
    !over &&
    document.spawnedSessions.some((spawn) => spawn.sessionId === sessionId && spawn.landingHold)
  )
    return { state: "underway" };
  const problem = landing.stoppedWork?.get(sessionId);
  if (problem !== undefined) return { state: "stopped", problem };
  if (!request || request.reviewSuperseded || request.state === "landed") return undefined;
  if (request.outcome?.merged) return { state: "unresolved" };
  switch (request.state) {
    // Its turn is about to end.
    case "pending":
    // The merge queue gives it back to its session.
    case "landing":
      return { state: "underway" };
    case "ready":
      return {
        state:
          // It is about to join the merge queue.
          queueProjects.has(request.projectPath ?? "") && delegatedByProjectChat(document, request)
            ? "underway"
            : "unmerged",
      };
    case "failed":
      return { state: "failed" };
    // Its readiness ended, for example with a restart of Cake.
    default:
      return { state: "unmerged" };
  }
}

/** The landings of all sessions that open to-dos of projects link. */
export const sessionLandings = Effect.fn("SessionLandings.current")(function* () {
  const { projects } = (yield* ApplicationState).snapshot();
  const document = yield* (yield* SessionFamilyStorage)
    .state()
    .pipe(
      Effect.catch((error) =>
        Effect.as(Effect.logWarning("Could not read what is about to land", error), undefined),
      ),
    );
  // A chat can run where nothing lands.
  const coordinator = yield* Effect.serviceOption(WorktreeLandingCoordinator);
  if (!document || Option.isNone(coordinator)) return [];
  const facts = { document, landing: yield* SubscriptionRef.get(coordinator.value.state) };
  const queueProjects = new Set(projects.filter(hasMergeQueue).map(({ path }) => path));
  const linked = new Set(
    projects.flatMap(({ todos }) =>
      (todos?.items ?? []).flatMap((item) =>
        item.state === "open" ? projectTodoSessionIds(item) : [],
      ),
    ),
  );
  return [...linked].flatMap((sessionId): SessionLanding[] => {
    const landing = landingOf(sessionId, facts, queueProjects);
    return landing ? [{ sessionId, ...landing }] : [];
  });
});

/** Current first, then on every change. */
export const observe = Effect.fn("SessionLandings.observe")(function* () {
  const application = yield* ApplicationState;
  const families = yield* SessionFamilyStorage;
  const coordinator = yield* WorktreeLandingCoordinator;
  const discard = Stream.map(() => undefined);
  return Stream.mergeAll(
    [
      application.changes().pipe(discard),
      families.changes().pipe(discard),
      SubscriptionRef.changes(coordinator.state).pipe(discard),
    ],
    { concurrency: "unbounded" },
  ).pipe(
    Stream.buffer({ capacity: 1, strategy: "sliding" }),
    Stream.mapEffect(sessionLandings),
    Stream.changesWith(Schema.toEquivalence(Schema.Array(SessionLanding))),
  );
});
