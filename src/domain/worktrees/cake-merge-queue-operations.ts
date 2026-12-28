import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";
import { Schema } from "effect";
import {
  ManagedMergeQueue,
  type MergeQueueControl,
  RequestCorrectionInput,
  StartMergeBatchInput,
  StartMergeBatchResult,
} from "../../contracts/worktrees/merge-manager";

const managerOnly =
  "Only for the session that the user chose as this project's merge manager; Cake checks that on every call. Agents cannot choose or change it: Project settings, Merge queue, Merge manager.";

export function createCakeMergeQueueOperations(
  control: MergeQueueControl,
): CakeOperationDefinition[] {
  return [
    {
      command: "worktrees.mergeQueue",
      topic: "worktrees",
      summary: "Merge manager: inspect finished work and batch results",
      guidance: [
        managerOnly,
        "waiting: can start now. held: keeps its place, reason says why it cannot start. unsettled: declared, its turn still runs. in-batch: being combined, checked or merged. returned: its session corrects it. failed: Cake or the session gave up; reason says why.",
        "To review, read the changes in worktreePath, for example git diff <baseBranch>...<commit>, and the session's own report with sessions.read. Reading only: never commit, rebase or merge there.",
        "validationClaimed is the session's own claim. finding is what Cake found in your last batch with this commit: the conflict, or the check output that it was blamed for.",
      ],
      inputSchema: Schema.Struct({}),
      outputSchema: ManagedMergeQueue,
      examples: [{}],
      result: "The project's finished work, what the queue does now, and your last batch's result.",
      execute: () => control.inspect(),
    },
    {
      command: "worktrees.startMergeBatch",
      topic: "worktrees",
      summary: "Merge manager: check chosen work together and merge it",
      guidance: [
        managerOnly,
        "Pass exactly the sessions that you reviewed, each with the full commit ID that this queue returned and you reviewed. If one of them changed, left or cannot merge, nothing starts and the error names every reason.",
        "Cake combines them on the current target, runs the project's check command once, and merges only the exact commit that passed. A session that conflicts or fails is taken out with a finding, and the others are checked again and merge. You cannot skip the check.",
        "One batch runs at a time in a repository. A second call is refused, not queued.",
        "Do not poll. When the batch ends, its result comes to this session as a message.",
      ],
      inputSchema: StartMergeBatchInput,
      outputSchema: StartMergeBatchResult,
      examples: [
        {
          input: {
            sessions: [
              {
                sessionId: "reviewed-session-id",
                commit: "2c77633c5a1f0d9b8e4a6f7c3b2d1e0f9a8b7c6d",
              },
            ],
          },
        },
      ],
      result: "The ID of the accepted batch. Not proof of a merge.",
      execute: (input) =>
        // SAFETY: CakeOperationRegistry parsed this input with StartMergeBatchInput.
        control.startBatch(input as StartMergeBatchInput),
    },
    {
      command: "worktrees.requestCorrection",
      topic: "worktrees",
      summary: "Merge manager: send work back to its own session",
      guidance: [
        managerOnly,
        "Takes the work out of the queue, also out of a running batch, and prompts its session with your instructions, Cake's finding if there is one, and how to declare readiness again. Do not send the same request with sessions.send.",
        "The corrected work joins the queue as a new commit, so review it again. If the session ends without new readiness, it shows as failed and Project Chat is told.",
        "Refused if the session already got the same commit back and declared it again unchanged.",
      ],
      inputSchema: RequestCorrectionInput,
      outputSchema: Schema.Struct({ accepted: Schema.Literal(true) }),
      examples: [
        {
          input: {
            sessionId: "reviewed-session-id",
            commit: "2c77633c5a1f0d9b8e4a6f7c3b2d1e0f9a8b7c6d",
            instructions: "The new setting is not validated. Reject values below 1 and test it.",
          },
        },
      ],
      result: "Confirmation that the session got its work back.",
      execute: async (input) => {
        // SAFETY: CakeOperationRegistry parsed this input with RequestCorrectionInput.
        await control.requestCorrection(input as RequestCorrectionInput);
        return { accepted: true };
      },
    },
  ];
}
