import type { ProjectRecord } from "../../contracts/application/application-data";
import { mergeCheckOf } from "./mergeQueuePolicy";

/** Preference and policy only. Turn settlement, provenance and Git gates still own admission. */
export function projectAutoMergeBlock(project: ProjectRecord | undefined): string | undefined {
  if (!project) return "the owning project is no longer registered";
  if (project.settings?.worktreeLanding === "pull-request")
    return "this project merges outside Cake";
  if (!project.autoMergeEnabled) return "the project’s Auto-merge setting is off";
  return undefined;
}

export function projectChatAutoMergePrompt(project: ProjectRecord | undefined): string {
  const block = projectAutoMergeBlock(project);
  const status = block
    ? `Auto-merge unavailable: ${block}.`
    : mergeCheckOf(project)
      ? "Auto-merge is on with a merge queue (Merge with Cake). Coding work you directly delegate with sessions.create in a managed worktree joins the queue when its session declares readiness. Cake checks the collected work together with the project’s check command, then merges and resolves it; do not ask workers to run that command themselves. Work that conflicts or fails goes back to its session. If the check fails on the target branch alone, nothing merges until you have it repaired. Do not ask for approval or acknowledge a report to trigger merging."
      : "Auto-merge is on (Merge with Cake). For coding work you directly delegate with sessions.create in a managed worktree, require verified readiness. Cake—not you or the worker—merges and resolves after successful completion and idle, subject to landing checks. Do not ask for approval or acknowledge a report to trigger it.";
  return `${status}\nIn assignments, say “Do not manually merge, resolve, or push; declare validated readiness for Cake” when Auto-merge should handle landing. For an agent review you own because of a specific substantial risk, use sessions.create with landingHold: "agent-review" and resultDelivery: "reply" to resume after delivery. Keep the task open without flagging Needs attention. After review passes, call sessions.release-review {sessionId}, then sessions.send for fresh readiness: unchanged, already validated work reuses its evidence; only later changes need checks. For human-required review or a real blocker, omit landingHold, surface the decision and say “Hold automatic landing; do not declare readiness (revoke any active declaration).” A completed report is not readiness. If landing is blocked, surface the specific reason, not a routine merge approval request.`;
}

export function workerAutoMergePrompt(project: ProjectRecord | undefined): string {
  const queued = mergeCheckOf(project) !== undefined;
  const finish = queued
    ? "finish the task and commit, then call worktrees.reportReadiness {readyToMerge: true, taskCompleted: true}. The work joins the project’s merge queue: Cake checks it together with other finished work before it merges, and sends it back with the output if it fails. Run only the checks you need while working, not the project’s final checks."
    : "finish the task, validate and commit, then call worktrees.reportReadiness {readyToMerge: true, taskCompleted: true, validationPassed: true}.";
  return `Auto-merge is on for this direct Project Chat delegation. Unless automatic landing is explicitly on hold, ${finish} Finish with the scoped checks and outcome. Do not manually merge, resolve, or push, or wait for a report acknowledgment. Cake schedules landing after successful turn completion and idle and rechecks authorization and Git safety.`;
}
