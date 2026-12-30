import { applySnapshot, batch } from "r-state-tree";
import type { WorktreeOperationCatalogUpdate } from "../../contracts/worktrees/worktree-operation-data";
import { WorktreeOperation } from "../models/WorktreeOperation";
import type { WorktreeOperationCatalog } from "../models/WorktreeOperationCatalog";
import type {
  AutoMergeOutcome,
  AutoMergeRequest,
  ProjectAutoMerge,
} from "../../contracts/worktrees/auto-merge";
import type { MergeReturn } from "../../contracts/worktrees/merge-queue-work";

/** These projection records are flat except for a request's outcome and return. Ignore key order
 * and absent versus undefined optional fields across transport snapshots. */
function sameFields<T extends AutoMergeRequest | ProjectAutoMerge | AutoMergeOutcome | MergeReturn>(
  left: T,
  right: T,
) {
  // SAFETY: Both inputs are validated projection records of the same flat contract;
  // their enumerable transport fields are keys of that contract.
  const keys = [...Object.keys(left), ...Object.keys(right)] as (keyof T)[];
  return keys.every((key) => Object.is(left[key], right[key]));
}

const sameNested = <T extends AutoMergeOutcome | MergeReturn>(
  left: T | undefined,
  right: T | undefined,
) => left === right || Boolean(left && right && sameFields(left, right));

export function applyWorktreeOperationCatalogUpdate(
  model: WorktreeOperationCatalog,
  update: WorktreeOperationCatalogUpdate,
) {
  const incomingPaths = new Set(update.operations.map((operation) => operation.workspacePath));
  batch(() => {
    const projects = update.autoMergeProjects ?? [];
    if (
      model.autoMergeProjects.length !== projects.length ||
      !projects.every((project, index) => sameFields(project, model.autoMergeProjects[index]!))
    )
      model.autoMergeProjects.splice(0, model.autoMergeProjects.length, ...projects);
    const requests = update.autoMergeRequests ?? [];
    if (
      model.autoMergeRequests.length !== requests.length ||
      !requests.every((request, index) => {
        const { outcome, returned, ...fields } = request;
        const previous = model.autoMergeRequests[index]!;
        const { outcome: previousOutcome, returned: previousReturn, ...previousFields } = previous;
        return (
          sameFields(fields, previousFields) &&
          sameNested(outcome, previousOutcome) &&
          sameNested(returned, previousReturn)
        );
      })
    )
      model.autoMergeRequests.splice(0, model.autoMergeRequests.length, ...requests);
    const holds = update.landingHolds ?? [];
    if (JSON.stringify(model.landingHolds) !== JSON.stringify(holds))
      model.landingHolds.splice(0, model.landingHolds.length, ...holds);
    const fastTracks = update.fastTracks ?? [];
    if (JSON.stringify(model.fastTracks) !== JSON.stringify(fastTracks))
      model.fastTracks.splice(0, model.fastTracks.length, ...fastTracks);
    const waits = update.mergeWaits ?? [];
    if (JSON.stringify(model.mergeWaits) !== JSON.stringify(waits))
      model.mergeWaits.splice(0, model.mergeWaits.length, ...waits);
    const queues = update.mergeQueues ?? [];
    // Small nested records, and the backend sends their fields in a fixed order.
    if (JSON.stringify(model.mergeQueues) !== JSON.stringify(queues))
      model.mergeQueues.splice(0, model.mergeQueues.length, ...queues);
    const work = update.mergeQueueWork ?? [];
    if (JSON.stringify(model.mergeQueueWork) !== JSON.stringify(work))
      model.mergeQueueWork.splice(0, model.mergeQueueWork.length, ...work);
    for (let index = model.operations.length - 1; index >= 0; index -= 1)
      if (!incomingPaths.has(model.operations[index]!.workspacePath))
        model.operations.splice(index, 1);
    for (const operation of update.operations) {
      const existing = model.find(operation.workspacePath);
      // Error instances are not Model snapshot values. Project only their validated data.
      const snapshot = {
        ...operation,
        confirmAgentPrompts: operation.confirmAgentPrompts,
        promptConfirmation: operation.promptConfirmation,
        autoMergeRequestId: operation.autoMergeRequestId,
        cancellationRequested: operation.cancellationRequested,
        cleanupFailures: operation.cleanupFailures?.map((failure) => ({
          _tag: failure._tag,
          operation: failure.operation,
          resolvedSessionIds: failure.resolvedSessionIds,
          cleanupFailures: failure.cleanupFailures,
          message: failure.message,
        })),
      };
      if (existing) applySnapshot(existing, snapshot);
      else model.operations.push(WorktreeOperation.create(snapshot));
    }
  });
}
