import type { WorktreeLandingControl } from "../../contracts/worktrees/worktree-agent-control";
import { Schema } from "effect";
import { MergeReadiness, MergeReadinessResult } from "../../contracts/worktrees/auto-merge";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";

const proposeSquashMessageInputSchema = Schema.Struct({
  subject: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(200))),
  body: Schema.optionalKey(Schema.Trim.pipe(Schema.check(Schema.isMaxLength(4_000)))),
});
type ProposeSquashMessageInput = typeof proposeSquashMessageInputSchema.Type;

export function createCakeWorktreeOperations(
  control: WorktreeLandingControl,
): CakeOperationDefinition[] {
  const reportReadiness = control.reportReadiness;
  return [
    ...(reportReadiness
      ? ([
          {
            command: "worktrees.reportReadiness",
            topic: "worktrees",
            summary: "Declare validated task completion for optional auto-merge",
            guidance: [
              "Scope complete + relevant checks passed = ready. Report readyToMerge: true when nothing remains in task scope. Commit the validated work first: Cake records the worktree's current HEAD, so no commit hash is needed. Optional validatedCommit (full or prefix) only asserts that HEAD.",
              "Fails immediately when HEAD differs from validatedCommit, the worktree has uncommitted or untracked files, or a merge/rebase is in progress; fix the cause and call again.",
              "validationPassed means task-scoped validation, not repo-wide green typecheck/Knip/full suite or exhaustive visual/E2E proof. Choose checks by changed behavior/risk. Checks that passed earlier still count while the code they cover is unchanged; don't rerun them to declare again. Unrelated baseline failures or broad-suite timeouts alone do not block readiness or require a completed full suite; report them separately. Triage unclassified failures enough to assess task relevance; do not presume baseline debt or expand scope to fix unrelated issues.",
              "Set taskCompleted and validationPassed truthfully. Omit validationPassed only when the project has a merge queue (project settings mergeQueueEnabled and mergeCheckCommand), whoever starts its batches: Cake then runs the final checks itself, on this work together with other finished work, and returns it with the output if they fail. Unfinished acceptance criteria, known relevant failures and uncommitted/unvalidated task changes block readiness. Never relabel failed task checks as passed. Checkpoints, investigations and generic finished prose are NOT readiness. Keep fixing task-specific regressions; report real external blockers honestly. readyToMerge: false revokes readiness. A ban on manual merge/push is not a reason to revoke; an instruction not to declare readiness is. landingHold in the result is why Project Chat keeps the work from landing for now: the readiness counts, so finish as usual. fastTrack: the user or Project Chat put this session on the fast track, so the work skips the merge queue and its full check. You cannot choose that.",
              "This is structured completion metadata, not a replacement for your ordinary final answer, Workboard result or correlated report. Do not send duplicate completion prose. Readiness also serves manual landing; automatic landing is for delegated sessions with their own managed worktree, whoever delegated them: a chat, another session or an automation. It is never for My sessions, which the user merges or adds to the merge queue, nor for a fork of yourself. Only the root of a Session Family declares readiness.",
              "Cake waits for this turn to complete successfully and the session to become idle, not for a report receipt or approval. Readiness is retained while off. Switching the user-owned project Auto-merge toggle on authorizes only that registered project’s currently valid structured readiness from this app run, never another project or generic completed history. New input/changes invalidate readiness. Do not call worktrees.merge to force automatic landing.",
            ],
            inputSchema: MergeReadiness,
            outputSchema: MergeReadinessResult,
            examples: [
              {
                input: {
                  readyToMerge: true,
                  taskCompleted: true,
                  validationPassed: true,
                },
              },
            ],
            result:
              "Whether current-run readiness for the current HEAD was accepted, independent of Auto-merge being on or off; ineligible declarations include a reason. Automatic merge and resolution require Auto-merge authorization and successful turn completion.",
            execute: (input) => {
              // SAFETY: CakeOperationRegistry parsed this input with MergeReadiness.
              return reportReadiness(input as MergeReadiness);
            },
          },
        ] satisfies CakeOperationDefinition[])
      : []),
    {
      command: "worktrees.proposeSquashMessage",
      topic: "worktrees",
      summary: "Submit requested squash message",
      guidance: [
        "Call this only when Cake explicitly asks this session to prepare a squash commit message.",
        "Inspect the complete worktree change and resolve any requested merge conflicts before proposing the message.",
      ],
      inputSchema: proposeSquashMessageInputSchema,
      examples: [
        {
          input: {
            subject: "Preserve worktree commits when landing",
            body: "Replay worktree commits onto the target branch and keep squash landing as an explicit option.",
          },
        },
      ],
      result: "Confirmation that Cake recorded the message for the current worktree state.",
      limitations: ["Fails unless this workspace has an active squash landing request."],
      async execute(input) {
        // SAFETY: CakeOperationRegistry parsed input with proposeSquashMessageInputSchema.
        await control.proposeSquashMessage(input as ProposeSquashMessageInput);
        return { accepted: true };
      },
    },
  ];
}
