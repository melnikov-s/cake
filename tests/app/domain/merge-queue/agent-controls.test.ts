import { expect, it } from "vitest";
import { MergeQueueSettings } from "../../../../src/contracts/application/application-data";
import { CurrentProjectSettingsUpdateInput } from "../../../../src/contracts/projects/project-settings-schema";
import { ManagedWorktreeRpc } from "../../../../src/ipc/protocol/ManagedWorktreeRpc";
import { everyCommand } from "../../helpers/everyCommand";

/**
 * Whoever decides about the merge queue has the user's controls. A window can only change the queue
 * with a request from this list, so a new one has to be named here with its command, or with the
 * reason why agents have none.
 */
const requests: Readonly<Record<string, { readonly command: string } | { readonly none: string }>> =
  {
    setAutoMerge: { none: "Only the user lets work land without him" },
    addToMergeQueue: { none: "Only the user adds work that does not join by itself" },
    takeOutOfMergeQueue: { none: "It ends what the user decided with addToMergeQueue" },
    startMergeBatch: { command: "worktrees.startMergeBatch" },
    addToMergeBatch: { command: "worktrees.addToMergeBatch" },
    stopMergeBatch: { command: "worktrees.stopMergeBatch" },
    holdMergeWork: { command: "worktrees.holdMergeWork" },
    returnMergeWork: { command: "worktrees.requestCorrection" },
    mergeNow: { command: "worktrees.mergeNow" },
    setFastTrack: { command: "sessions.set-fast-track" },
    observeMergeBatches: { command: "worktrees.mergeQueue" },
    observeOperations: { command: "worktrees.mergeQueue" },
    observeMergeCheckOutput: { none: "worktrees.mergeQueue names the log file" },
    readMergeCheckOutput: { none: "worktrees.mergeQueue names the log file" },
    setMergeManager: { none: "Only the user gives a session this permission" },
  };
/** About one worktree or its changes, not about the queue. */
const otherRequests = [
  "confirmAgentPrompt",
  "resolveBranchReview",
  "semanticReview",
  "inspectChanges",
  "observeCatalog",
  "create-worktree",
  "get-worktree-landing",
  "start-worktree-landing",
  "retry-worktree-landing",
  "cancel-worktree-landing",
  "start-worktree-rebase",
  "discard-worktree",
  "inspectResolvedForProject",
  "discardResolvedForProject",
];

it("has an agent command for every control of the merge queue, or a reason why not", () => {
  expect(
    [...ManagedWorktreeRpc.requests.keys()]
      .map((tag) => tag.replace("managedWorktrees.", ""))
      .sort(),
  ).toEqual([...Object.keys(requests), ...otherRequests].sort());
  const commands = new Set(everyCommand().map(({ command }) => command));
  for (const control of Object.values(requests))
    if ("command" in control) expect([...commands]).toContain(control.command);
});

it("lets agents change every setting of the merge queue", () => {
  expect(Object.keys(CurrentProjectSettingsUpdateInput.fields.changes.fields)).toEqual(
    expect.arrayContaining([...Object.keys(MergeQueueSettings), "mergeQueueModel"]),
  );
});
