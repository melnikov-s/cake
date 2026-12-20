import type { ProjectRecord } from "../../contracts/application/application-data";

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
    : "Auto-merge is on (Merge with Cake). For coding work you directly delegate with sessions.create in a managed worktree, require verified readiness. Cake—not you or the worker—merges and resolves after successful completion and idle, subject to landing checks. Do not ask for approval or acknowledge a report to trigger it.";
  return `${status}\nIn assignments, say “Do not manually merge, resolve, or push; declare validated readiness for Cake” when Auto-merge should handle landing. For an agent review you own, use sessions.create with landingHold: "agent-review" and resultDelivery: "reply" to resume after delivery. Keep the task open without flagging Needs attention. After review passes, call sessions.release-review {sessionId}, then sessions.send for fresh validation and readiness. For human-required review or a real blocker, omit landingHold, surface the decision and say “Hold automatic landing; do not declare readiness (revoke any active declaration).” A completed report is not readiness. If landing is blocked, surface the specific reason, not a routine merge approval request.`;
}

export const workerAutoMergePrompt =
  "Auto-merge is on for this direct Project Chat delegation. Unless automatic landing is explicitly on hold, finish the task, validate and commit, then call worktrees.reportReadiness {readyToMerge: true, taskCompleted: true, validationPassed: true}. Finish with the scoped checks and outcome. Do not manually merge, resolve, or push, or wait for a report acknowledgment. Cake schedules landing after successful turn completion and idle and rechecks authorization and Git safety.";
