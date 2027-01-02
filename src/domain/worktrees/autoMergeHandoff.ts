import type { ProjectRecord } from "../../contracts/application/application-data";
import { batchStartOf, fastTrackProblem, mergeCheckOf } from "./mergeQueuePolicy";

/** Preference and policy only. Turn settlement, provenance and Git gates still own admission. */
export function projectAutoMergeBlock(project: ProjectRecord | undefined): string | undefined {
  if (!project) return "the owning project is no longer registered";
  if (project.settings?.worktreeLanding === "pull-request")
    return "this project merges outside Cake";
  if (!project.autoMergeEnabled) return "the project’s Auto-merge setting is off";
  return undefined;
}

/** Undefined while finished work of delegated sessions lands by itself. */
export function autoMergeUnavailable(project: ProjectRecord | undefined): string | undefined {
  const block = projectAutoMergeBlock(project);
  return (
    block &&
    `Auto-merge unavailable: ${block}.${
      mergeCheckOf(project)
        ? " The user can add finished work to the merge queue in its session, or merge it directly."
        : ""
    }`
  );
}

/** The same rules for a spoken conversation. The commands' help has the details of the queue. */
export function voiceAutoMergePrompt(project: ProjectRecord | undefined): string {
  const unavailable = autoMergeUnavailable(project);
  if (unavailable) return unavailable;
  const queue = mergeCheckOf(project)
    ? `finished work joins this project’s merge queue, which checks and merges it${
        batchStartOf(project) === "automatic"
          ? ""
          : " once the user asks you to start a batch with worktrees.startMergeBatch"
      }. If the queue stops, get the cause fixed and name the repairing session with worktrees.assignQueueRepair; worktrees.mergeQueue reads it${
        batchStartOf(project) === "automatic"
          ? ", and worktrees.restartMergeQueue {} goes on after the fix"
          : ". Call worktrees.restartMergeQueue {} only when the user asks to go on"
      }`
    : "Cake merges and resolves finished work";
  return `Auto-merge is on for delegated sessions in a managed worktree, whoever delegated them: when one declares validated readiness, ${queue}. Ask for no approval for that. Say in such an assignment “Do not manually merge, resolve, or push; declare validated readiness for Cake”, or, if the user has to look at it first, “Hold automatic landing; do not declare readiness”.`;
}

export function projectChatAutoMergePrompt(project: ProjectRecord | undefined): string {
  const block = projectAutoMergeBlock(project);
  const startsByItself =
    Boolean(project?.autoMergeEnabled) && batchStartOf(project) === "automatic";
  const status =
    block && !mergeCheckOf(project)
      ? autoMergeUnavailable(project)
      : mergeCheckOf(project)
        ? `${
            batchStartOf(project) === "automatic"
              ? "This project merges through its merge queue (Merge with Cake), and batches start automatically."
              : 'This project merges through its merge queue (Merge with Cake), and no batch starts by itself (mergeBatchStart is manual). Work in it waits, which is no problem to solve or report. When the user asks for it, start a batch with worktrees.startMergeBatch, or let batches start by themselves again with worktrees.setMergeBatchStart {start: "automatic"}.'
          } ${
            block
              ? "Auto-merge is off, so finished work does not join by itself: the user adds a session with Add to merge queue in that session, or merges it directly. Finished work that waits for that is no problem to solve. Only the user can switch Auto-merge on."
              : "Auto-merge is on, so a delegated session in a managed worktree joins the queue when it declares readiness, whoever delegated it. My sessions join only if the user adds them."
          } Cake checks the collected work together with the project’s check command, then merges and resolves it; do not ask workers to run that command themselves. Work that conflicts or fails goes back to its session. If the queue stops, Cake wakes you with the reason. Get the cause fixed, and name the repairing session with worktrees.assignQueueRepair {sessionId}, so that the user sees it. ${
            startsByItself
              ? "Then call worktrees.restartMergeQueue {}; nothing in it merges before."
              : "Then tell the user, and call worktrees.restartMergeQueue {} when the user asks to go on."
          } A batch is paused, not stopped, if the target branch fails the same check without it: send that back to the session that caused it, or start one, and name it. ${
            fastTrackProblem(project)
              ? "The batch goes on by itself once the target branch has the fix."
              : "Put that fix on the fast track. Once it is on the target branch, the batch goes on by itself; do not restart it."
          }${
            fastTrackProblem(project)
              ? ""
              : " The fast track merges a session as soon as it is ready, also while the queue is stopped, and without the full check: fastTrack: true on sessions.create, or sessions.set-fast-track {sessionId, enabled: true} later. Use it only for such a fix, if the user asks, or if the user has a standing rule for that kind of work."
          } Read and control the queue with worktrees.mergeQueue and the commands beside it. Do not ask for approval or acknowledge a report to trigger merging.`
        : "Auto-merge is on (Merge with Cake) for delegated sessions in a managed worktree, whoever delegated them. Require verified readiness for coding work that you delegate. Cake—not you or the worker—merges and resolves after successful completion and idle, subject to landing checks. Do not ask for approval or acknowledge a report to trigger it.";
  return `${status}\nIn assignments, say “Do not manually merge, resolve, or push; declare validated readiness for Cake” when Auto-merge should handle landing. For an agent review you own because of a specific substantial risk, use sessions.create with landingHold: "agent-review" and resultDelivery: "reply" to resume after delivery. Keep the task open without flagging Needs attention. After review passes, call sessions.set-landing-hold {sessionId, reason: null}, then sessions.send for fresh readiness: unchanged, already validated work reuses its evidence; only later changes need checks. If finished work must wait for something else, such as a full check of main, use landingHold: {reason} on sessions.create, or sessions.set-landing-hold {sessionId, reason} later. Cake shows the reason and flags no attention. Workers declare readiness as usual; do not tell them to hold. Release with reason: null as soon as the reason is over, and Cake lands what is ready. For human-required review or a real blocker, omit landingHold, surface the decision and say “Hold automatic landing; do not declare readiness (revoke any active declaration).” A completed report is not readiness. If landing is blocked, surface the specific reason, not a routine merge approval request.`;
}

/** Follows the ordinary landing status, which still applies. */
export const heldWorkerPrompt = (reason: string) =>
  `Project Chat holds the landing of this session for now: ${reason}. This is not about your work. Finish, validate, commit and declare readiness as usual; Cake lands it after Project Chat releases the hold. Do not wait for that or ask about it.`;

export function workerAutoMergePrompt(
  project: ProjectRecord | undefined,
  fastTrack = false,
): string {
  const hasQueue = mergeCheckOf(project) !== undefined;
  const skipsQueue = hasQueue && fastTrack && fastTrackProblem(project) === undefined;
  const queued = hasQueue && !skipsQueue;
  const finish = queued
    ? "finish the task and commit, then call worktrees.reportReadiness {readyToMerge: true, taskCompleted: true}. The work joins the project’s merge queue: Cake checks it together with other finished work before it merges, and sends it back with the output if it fails. Run only the checks you need while working, not the project’s final checks."
    : "finish the task, validate and commit, then call worktrees.reportReadiness {readyToMerge: true, taskCompleted: true, validationPassed: true}.";
  const status = queued
    ? batchStartOf(project) === "automatic"
      ? "The work of this delegated session merges through the project’s merge queue."
      : "The work of this delegated session joins the project’s merge queue, where no batch starts by itself. It can wait there; that needs nothing from you."
    : skipsQueue
      ? "The work of this delegated session is on the fast track: it merges without the project’s merge queue and its full check. Nothing else checks it before that."
      : "Auto-merge is on for this delegated session.";
  return `${status} Unless you are told not to declare readiness, ${finish} Finish with the scoped checks and outcome. Do not manually merge, resolve, or push, or wait for a report acknowledgment. Cake schedules landing after successful turn completion and idle and rechecks authorization and Git safety.`;
}
