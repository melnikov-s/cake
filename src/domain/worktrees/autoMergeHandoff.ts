import type { ProjectRecord } from "../../contracts/application/application-data";
import { batchStartOf, directMergeProblem, mergeCheckOf } from "./mergeQueuePolicy";

/** Preference and policy only. Turn settlement, provenance and Git gates still own admission. */
export function projectAutoMergeBlock(project: ProjectRecord | undefined): string | undefined {
  if (!project) return "the owning project is no longer registered";
  if (project.settings?.worktreeLanding === "pull-request")
    return "this project merges outside Cake";
  // With a merge queue it only says who starts the batches: finished work joins either way.
  if (!project.autoMergeEnabled && !mergeCheckOf(project))
    return "the project’s Auto-merge setting is off";
  return undefined;
}

export function projectChatAutoMergePrompt(project: ProjectRecord | undefined): string {
  const block = projectAutoMergeBlock(project);
  const status = block
    ? `Auto-merge unavailable: ${block}.`
    : mergeCheckOf(project)
      ? `${
          batchStartOf(project) === "automatic"
            ? "This project merges through its merge queue (Merge with Cake), and batches start automatically."
            : "This project merges through its merge queue (Merge with Cake), and only the user starts batches. Finished work joins and waits until then. You cannot start a batch, and waiting for the user is no problem to solve or report."
        } Coding work you directly delegate with sessions.create in a managed worktree joins the queue when its session declares readiness. Cake checks the collected work together with the project’s check command, then merges and resolves it; do not ask workers to run that command themselves. Work that conflicts or fails goes back to its session. If the queue stops, for example because the check fails on the target branch alone, Cake wakes you with the reason. Get the cause fixed, and name the repairing session with worktrees.assignQueueRepair, so that the user sees it. ${
          batchStartOf(project) === "automatic"
            ? "Then call worktrees.restartMergeQueue {}; nothing in it merges before."
            : "Then tell the user, who starts the next batch."
        }${
          directMergeProblem(project)
            ? ""
            : " If the user asks for it or has a standing rule for that kind of work, such as a repair of the queue or of the target branch, let a session merge without the queue: mergeDirectly: true on sessions.create, or sessions.set-merge-directly {sessionId, enabled: true} later. It then merges as soon as it is ready, also while the queue is stopped, and without the full check."
        } Read and control the queue with worktrees.mergeQueue and the commands beside it. Do not ask for approval or acknowledge a report to trigger merging.`
      : "Auto-merge is on (Merge with Cake). For coding work you directly delegate with sessions.create in a managed worktree, require verified readiness. Cake—not you or the worker—merges and resolves after successful completion and idle, subject to landing checks. Do not ask for approval or acknowledge a report to trigger it.";
  return `${status}\nIn assignments, say “Do not manually merge, resolve, or push; declare validated readiness for Cake” when Auto-merge should handle landing. For an agent review you own because of a specific substantial risk, use sessions.create with landingHold: "agent-review" and resultDelivery: "reply" to resume after delivery. Keep the task open without flagging Needs attention. After review passes, call sessions.set-landing-hold {sessionId, reason: null}, then sessions.send for fresh readiness: unchanged, already validated work reuses its evidence; only later changes need checks. If finished work must wait for something else, such as a full check of main, use landingHold: {reason} on sessions.create, or sessions.set-landing-hold {sessionId, reason} later. Cake shows the reason and flags no attention. Workers declare readiness as usual; do not tell them to hold. Release with reason: null as soon as the reason is over, and Cake lands what is ready. For human-required review or a real blocker, omit landingHold, surface the decision and say “Hold automatic landing; do not declare readiness (revoke any active declaration).” A completed report is not readiness. If landing is blocked, surface the specific reason, not a routine merge approval request.`;
}

/** Follows the ordinary landing status, which still applies. */
export const heldWorkerPrompt = (reason: string) =>
  `Project Chat holds the landing of this session for now: ${reason}. This is not about your work. Finish, validate, commit and declare readiness as usual; Cake lands it after Project Chat releases the hold. Do not wait for that or ask about it.`;

export function workerAutoMergePrompt(
  project: ProjectRecord | undefined,
  mergeDirectly = false,
): string {
  const hasQueue = mergeCheckOf(project) !== undefined;
  const direct = hasQueue && mergeDirectly && directMergeProblem(project) === undefined;
  const queued = hasQueue && !direct;
  const finish = queued
    ? "finish the task and commit, then call worktrees.reportReadiness {readyToMerge: true, taskCompleted: true}. The work joins the project’s merge queue: Cake checks it together with other finished work before it merges, and sends it back with the output if it fails. Run only the checks you need while working, not the project’s final checks."
    : "finish the task, validate and commit, then call worktrees.reportReadiness {readyToMerge: true, taskCompleted: true, validationPassed: true}.";
  const status = queued
    ? batchStartOf(project) === "automatic"
      ? "The work of this direct Project Chat delegation merges through the project’s merge queue."
      : "The work of this direct Project Chat delegation joins the project’s merge queue, where the user starts each batch. It can wait there; that needs nothing from you."
    : direct
      ? "The work of this direct Project Chat delegation merges directly, without the project’s merge queue and its check. Nothing else checks it before that."
      : "Auto-merge is on for this direct Project Chat delegation.";
  return `${status} Unless you are told not to declare readiness, ${finish} Finish with the scoped checks and outcome. Do not manually merge, resolve, or push, or wait for a report acknowledgment. Cake schedules landing after successful turn completion and idle and rechecks authorization and Git safety.`;
}
