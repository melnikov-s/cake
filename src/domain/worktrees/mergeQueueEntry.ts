import { Clock, Effect, SubscriptionRef } from "effect";
import { familyMember, workTitle } from "../../contracts/session-families/session-family-document";
import type { AutoMergeRequest } from "../../contracts/worktrees/auto-merge";
import { delegatorOf } from "../../contracts/worktrees/auto-merge-delegation";
import { WorktreeLandingError } from "../../contracts/worktrees/worktree-landing-data";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { WorktreeLandingCoordinator } from "../../services/worktrees/WorktreeLandingCoordinator";
import { inspectReadyHead, whileSwitchHeld } from "./autoMergeReadiness";
import { receiptIn } from "./autoMergeSettlement";
import * as history from "./mergeBatchHistory";
import { isQueued } from "./mergeQueue";
import { joinsMergeQueue } from "./mergeQueuePolicy";
import { repositoryOf } from "./mergeQueueRepository";
import { workIn } from "./workingDirectoryWork";
import * as worktreeLifecycle from "./worktreeLifecycle";

/** What the user alone decides: whether a session's committed work is in the merge queue. */

interface Work {
  readonly sessionId: string;
  readonly workspacePath: string;
}
const refuse = (message: string) =>
  new WorktreeLandingError({ operation: "addToMergeQueue", message });
const asRefusal = Effect.mapError((error: { readonly message: string }) => refuse(error.message));

const requestsOf = Effect.fn("MergeQueueEntry.requestsOf")(function* ({ workspacePath }: Work) {
  const { autoMergeRequests = [] } = yield* (yield* SessionFamilyStorage).state();
  return autoMergeRequests.filter((item) => item.workspacePath === workspacePath);
});
const recordOf = Effect.fn("MergeQueueEntry.recordOf")(function* ({ workspacePath }: Work) {
  const records = yield* (yield* ManagedWorktrees).records();
  const record = records.find((item) => item.worktreePath === workspacePath);
  return record ?? (yield* refuse("The merge queue only takes work from a Cake worktree."));
});

/** The session needs no readiness of its agent, because the queue checks what it merges. */
export const add = Effect.fn("MergeQueueEntry.add")(function* (
  work: Work & { readonly title: string },
) {
  const { sessionId, workspacePath } = work;
  const storage = yield* SessionFamilyStorage;
  const worktrees = yield* ManagedWorktrees;
  const coordinator = yield* WorktreeLandingCoordinator;
  const { projectPath } = yield* recordOf(work);
  yield* worktreeLifecycle.requireDirectMerge(projectPath);
  yield* whileSwitchHeld(
    [projectPath],
    Effect.gen(function* () {
      const project = (yield* ApplicationState)
        .snapshot()
        .projects.find((item) => item.path === projectPath);
      const record = yield* recordOf(work);
      const document = yield* storage.state();
      if (
        record.parentWorktreePath ||
        document.families.some(
          (family) => familyMember(family, sessionId)?.parentSessionId !== undefined,
        )
      )
        return yield* refuse(
          "This session belongs to a family. Its work goes to its parent session.",
        );
      if (!joinsMergeQueue(project, record))
        return yield* refuse("The merge queue of this project is off.");
      const earlier = yield* requestsOf(work);
      if (earlier.some(isQueued)) return;
      const { operations, autoMergeProjects, autoMergeRunId } = yield* SubscriptionRef.get(
        coordinator.state,
      );
      const phase = operations.get(workspacePath)?.phase;
      if (
        earlier.some((item) => item.state === "landing") ||
        (phase !== undefined && !["landed", "complete", "failed"].includes(phase))
      )
        return yield* refuse("Another merge or rebase of this session is not finished.");
      if ((yield* workIn(workspacePath)) !== undefined)
        return yield* refuse("The session is still running. Add it once it is idle.");
      const { problem, head } = yield* inspectReadyHead(workspacePath);
      if (problem !== undefined || !head)
        return yield* refuse(problem ?? "Cake could not read the worktree.");
      if (!(yield* worktrees.status(workspacePath))?.aheadCount)
        return yield* refuse("There are no new commits to merge.");
      const delegator = delegatorOf(document, { sessionId, projectPath });
      const request: AutoMergeRequest = {
        id: crypto.randomUUID(),
        sessionId,
        workspacePath,
        projectPath,
        epoch: autoMergeProjects?.find((item) => item.projectPath === projectPath)?.epoch ?? "",
        runId: autoMergeRunId ?? "",
        commit: head,
        state: "ready",
        message: "Waiting in the merge queue",
        readyToMerge: true,
        needsQueueCheck: true,
        addedByUser: true,
        queuedAt: yield* Clock.currentTimeMillis,
        settledAt: null,
        ...(delegator === undefined ? null : { coordinatorSessionId: delegator }),
        title: workTitle(document, sessionId) ?? work.title,
      };
      yield* storage.addToMergeQueue(request);
      yield* Effect.logInfo("The user added work to the merge queue", { sessionId, commit: head });
    }),
  );
}, asRefusal);

/** Also out of a running batch, which goes on without it. The worktree stays as it is. */
export const takeOut = Effect.fn("MergeQueueEntry.takeOut")(function* (
  work: Work,
  reason = "Taken out of the merge queue",
) {
  const storage = yield* SessionFamilyStorage;
  const { projectPath } = yield* recordOf(work);
  yield* whileSwitchHeld(
    [projectPath],
    Effect.gen(function* () {
      const request = (yield* requestsOf(work)).find(isQueued);
      if (!request) return;
      if (receiptIn(yield* recordOf(work), request))
        return yield* refuse("This work was just merged.");
      yield* storage.invalidateAutoMerge(
        request.workspacePath,
        request.id,
        reason,
        request.sessionId,
      );
      yield* history.leave(yield* repositoryOf(projectPath), request.sessionId, {
        outcome: "left",
        reason,
      });
      yield* Effect.logInfo("The user took work out of the merge queue", {
        sessionId: request.sessionId,
        commit: request.commit,
      });
    }),
  );
}, asRefusal);

/** The user merges this directly. What the user had added must not merge again with a batch. */
export const takeOutForDirectMerge = Effect.fn("MergeQueueEntry.takeOutForDirectMerge")(function* (
  work: Work,
) {
  if ((yield* requestsOf(work).pipe(asRefusal)).find(isQueued)?.addedByUser)
    yield* takeOut(work, "Merged directly instead");
});
