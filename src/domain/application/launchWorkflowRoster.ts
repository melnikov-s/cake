import { sessionPurpose } from "../../contracts/project-sessions/session-purpose";
import { Clock, Effect } from "effect";
import { currentSessionOutcome } from "../../contracts/project-sessions/session-reporting";
import { agentListPage } from "../../contracts/agent/agent-list-data";
import type { AgentSessionListInput } from "../../contracts/project-sessions/agent-session-list";
import type { CompletionInboxItem } from "../../contracts/conversations/completion-inbox";
import { workflowRosterGroups as groups } from "../../contracts/project-sessions/workflow-roster";
import {
  landingHoldReason,
  mergesDirectly,
} from "../../contracts/session-families/session-family-document";
import { currentMergeWaits } from "../triggers/mergeWaits";
import { directMergeProblem } from "../worktrees/mergeQueuePolicy";
import { hasLanded } from "../../contracts/worktrees/managed-worktree-data";
import { toJsonValue } from "../../utils/to-json-value";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { ProjectSessionConfiguration } from "../../services/project-sessions/ProjectSessionConfiguration";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import type { AgentControlCaller } from "./agentControl";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";

const brief = (text: string, max = 160) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
const meaningful = (title: string | undefined) =>
  title &&
  !/^(?:task session|new (?:project )?session|untitled|session(?: [\da-f-]+)?)$/i.test(title.trim())
    ? brief(title, 96)
    : undefined;

/** Deliberately does not use native catalog/preview APIs: even title discovery there
 * can open a transcript. Only launch/result/lifecycle metadata and existing runtime facts
 * participate. Reading this projection never acquires a runtime or checks out Git. */
export const launchWorkflowRoster = Effect.fn("AgentControl.launchWorkflowRoster")(function* (
  input: AgentSessionListInput,
  caller: AgentControlCaller,
) {
  const clock = yield* Clock.Clock;
  const startedAt = clock.monotonicTimeNanosUnsafe();
  type Phase =
    | "scope"
    | "state"
    | "metadata"
    | "resolution"
    | "runtime"
    | "rows"
    | "selection"
    | "format";
  let phase: Phase = "scope";
  let phaseStartedAt = startedAt;
  const phasesMs: Partial<Record<Phase, number>> = {};
  let launchCount = 0;
  let directoryCount = 0;
  let matched = 0;
  let returned = 0;
  const enter = (next: Phase) => {
    const now = clock.monotonicTimeNanosUnsafe();
    phasesMs[phase] = (phasesMs[phase] ?? 0) + Number(now - phaseStartedAt) / 1e6;
    phaseStartedAt = now;
    phase = next;
  };
  yield* Effect.addFinalizer((exit) =>
    Effect.suspend(() => {
      const finishedAt = clock.monotonicTimeNanosUnsafe();
      const totalMs = Number(finishedAt - startedAt) / 1e6;
      if (totalMs < 1_000) return Effect.void;
      phasesMs[phase] = (phasesMs[phase] ?? 0) + Number(finishedAt - phaseStartedAt) / 1e6;
      // One bounded, metadata-only record, including failed/interrupted calls.
      // These phases exclude SDK admission, environment acquisition and delivery.
      // Storage reads separately report lock wait vs work; those times overlap.
      return Effect.logWarning("Slow workflow session list", {
        completed: exit._tag === "Success",
        phase,
        phasesMs,
        totalMs,
        launches: launchCount,
        directories: directoryCount,
        matched,
        returned,
      });
    }),
  );
  const fail = (error: string) => ({ ok: false, command: "sessions.list", error });
  if (caller.kind !== "cake-chat")
    return fail("The workflow roster requires the invoking Cake Chat.");
  const application = (yield* ApplicationState).snapshot();
  const global = caller.sessionId === CAKE_CHAT_SESSION_ID;
  const project = application.projects.find(
    (item) => projectChatSessionId(item.path) === caller.sessionId,
  );
  const scope = input.projectPath ?? (global ? undefined : project?.path);
  if (!global && !scope) return fail("The caller has no registered project scope.");
  enter("state");
  const state = yield* (yield* SessionFamilyStorage).state();
  enter("metadata");
  const launches = state.spawnedSessions.filter(
    (spawn) =>
      spawn.requester.sessionId === caller.sessionId && (!scope || spawn.projectPath === scope),
  );
  launchCount = launches.length;
  const latest = new Map<string, CompletionInboxItem>();
  for (const item of state.completionInbox ?? []) {
    if (item.coordinatorSessionId !== caller.sessionId) continue;
    const previous = latest.get(item.sessionId);
    if (
      !previous ||
      item.reportedAt > previous.reportedAt ||
      (item.reportedAt === previous.reportedAt && item.id > previous.id)
    )
      latest.set(item.sessionId, item);
  }
  const configuration = yield* ProjectSessionConfiguration;
  const archive = yield* SessionArchiveStorage;
  const runtimes = yield* CakeSessionRuntimes;
  const worktrees = yield* (yield* ManagedWorktrees).records();
  const waits = yield* (yield* RendererRequestCoordinator).pendingUserInputs();
  const mergeWaits = yield* currentMergeWaits();
  const resolvedByDirectory = new Map<string, ReadonlySet<string>>();
  enter("rows");
  const rows = yield* Effect.forEach(launches, (spawn) =>
    Effect.gen(function* () {
      const family = state.families.find(
        (item) =>
          item.parentSessionId === spawn.sessionId ||
          item.children.some((child) => child.sessionId === spawn.sessionId),
      );
      const directory = family?.workingDirectory ?? spawn.workingDirectory;
      if (!resolvedByDirectory.has(directory)) {
        enter("resolution");
        directoryCount++;
        resolvedByDirectory.set(
          directory,
          yield* archive.recordedResolvedIds({
            cwd: directory,
            activeRoot: configuration.sessionDirectory,
            resolvedRoot: configuration.resolvedSessionDirectory,
          }),
        );
        enter("rows");
      }
      const resolvedIds = resolvedByDirectory.get(directory);
      const resolved = resolvedIds?.has(family?.parentSessionId ?? spawn.sessionId);
      enter("runtime");
      const runtime = yield* runtimes.currentStatus({
        sessionId: spawn.sessionId,
        workingDirectory: spawn.workingDirectory,
        sessionDirectory: configuration.sessionDirectory,
      });
      enter("rows");
      const completion = latest.get(spawn.sessionId);
      const report =
        spawn.lastReport && (!completion || spawn.lastReport.reportedAt >= completion.reportedAt)
          ? spawn.lastReport
          : undefined;
      // Keep the latest result only; old duplicate notices are not additional tasks.
      const currentResult =
        completion && (!report || completion.reportedAt >= report.reportedAt)
          ? completion
          : undefined;
      const worktree = worktrees.find(
        (item) =>
          item.worktreePath === spawn.workingDirectory && item.projectPath === spawn.projectPath,
      );
      const landed = worktree !== undefined && hasLanded(worktree);
      const todo = application.projects
        .find((item) => item.path === spawn.projectPath)
        ?.todos?.items.find((item) =>
          item.associations.some(
            (link) => link.kind === "session" && link.sessionId === spawn.sessionId,
          ),
        );
      const title =
        meaningful(todo?.title) ??
        meaningful(spawn.title) ??
        meaningful(completion?.title) ??
        (worktree
          ? `Worktree: ${brief(worktree.branch.replace(/^agent\//, ""), 80)}`
          : "Unnamed task (title unknown)");
      const wait = waits.find((item) => item.sessionId === spawn.sessionId);
      const waitsForMerge = resolved ? undefined : mergeWaits.get(spawn.sessionId);
      const currentOutcome = currentSessionOutcome(
        runtime?.latestTurnOutcome,
        report?.status,
        Boolean(
          runtime?.streaming ||
          runtime?.waitingForBackground ||
          runtime?.recoveryIssue ||
          waitsForMerge,
        ),
      );
      // A report a later turn superseded no longer explains the session.
      const currentReport = report?.status === currentOutcome ? report : undefined;
      const failed = currentOutcome === "failed";
      const stopped = currentOutcome === "stopped" || currentOutcome === "interrupted";
      const blocked =
        runtime?.recoveryIssue || currentOutcome === "blocked" || currentResult?.kind === "blocked";
      const busy = runtime?.streaming || runtime?.waitingForBackground || runtime?.pending;
      const reviewed = spawn.landingHold === "agent-review";
      const hold = landingHoldReason(state, spawn.sessionId);
      const directProblem = directMergeProblem(
        application.projects.find((item) => item.path === spawn.projectPath),
      );
      const ready =
        !waitsForMerge &&
        !reviewed &&
        currentResult?.kind === "ready" &&
        !failed &&
        !stopped &&
        !blocked;
      const group: (typeof groups)[number] = wait
        ? "waiting-for-input"
        : busy
          ? "working"
          : blocked || failed || stopped
            ? "blocked/stopped"
            : ready
              ? "ready-for-review"
              : "working";
      const execution = wait
        ? "waiting"
        : runtime?.streaming
          ? "running"
          : runtime?.waitingForBackground
            ? "waiting-for-background"
            : runtime?.pending
              ? "queued"
              : blocked
                ? "blocked"
                : waitsForMerge
                  ? "waiting-for-session"
                  : failed
                    ? "failed"
                    : stopped
                      ? "stopped"
                      : (currentOutcome ??
                        (currentResult
                          ? "completed"
                          : runtime?.latestTurnOutcome === "complete"
                            ? "complete"
                            : "unknown"));
      const reason =
        wait?.reason ??
        runtime?.recoveryIssue ??
        (blocked || failed || stopped
          ? (currentResult?.summary ?? currentReport?.summary)
          : waitsForMerge && `waits for “${waitsForMerge.title}” to merge`);
      const outcome = currentResult?.summary ?? currentReport?.summary;
      const worktreeFact = !worktree
        ? spawn.workingDirectory === spawn.projectPath
          ? "none"
          : "unknown"
        : `${worktree.branch}:${worktree.state ?? "active"}${worktree.pendingStrategy ? `; pending-landing=${worktree.pendingStrategy}` : ""}${worktree.landedSourceCommit ? `; landed-source=${worktree.landedSourceCommit}` : ""}; head/dirty=unknown`;
      const autoMerge = state.autoMergeRequests?.findLast(
        (request) => request.sessionId === spawn.sessionId,
      );
      const autoMergeMessage = autoMerge?.outcome?.message ?? autoMerge?.message;
      const explicitUserRelationship = state.sessionPurposes?.some(
        (item) => item.sessionId === spawn.sessionId && item.purpose === "user",
      );
      const next = resolved
        ? "none"
        : explicitUserRelationship
          ? "human-led; no autonomous assignment"
          : wait
            ? "answer input"
            : busy
              ? "wait"
              : blocked || failed || stopped
                ? "inspect blocker/stop"
                : waitsForMerge
                  ? "wait; Cake wakes it after the merge"
                  : worktree?.pendingStrategy
                    ? "inspect pending landing"
                    : landed
                      ? "review/resolve; already landed"
                      : reviewed
                        ? "complete agent review before releasing hold"
                        : hold !== undefined
                          ? "release landing hold once its reason is over"
                          : ready
                            ? "review result; merge readiness unknown"
                            : "inspect; readiness unknown";
      return {
        sessionId: spawn.sessionId,
        purpose: sessionPurpose(state, spawn.sessionId),
        projectPath: spawn.projectPath,
        title,
        group,
        execution,
        lifecycle: resolved ? "resolved" : "open",
        reason: reason ? brief(reason) : "-",
        result: completion?.resultMessageRef ?? "-",
        outcome: outcome ? brief(outcome) : "unknown",
        worktree: worktreeFact,
        merge:
          [
            landed
              ? "already-landed"
              : reviewed
                ? "held-for-agent-review"
                : hold !== undefined
                  ? `held: ${brief(hold)}`
                  : undefined,
            !landed &&
              mergesDirectly(state, spawn.sessionId) &&
              `merges-directly${directProblem ? `, but not now: ${brief(directProblem)}` : ""}`,
            autoMerge &&
              `auto-merge ${autoMerge.state}${autoMergeMessage ? `: ${brief(autoMergeMessage)}` : ""}`,
          ]
            .filter(Boolean)
            .join("; ") || "unknown",
        next,
        date:
          [report?.reportedAt ?? "", completion?.reportedAt ?? "", spawn.launchedAt ?? ""]
            .sort()
            .at(-1) ?? "",
      };
    }),
  );
  enter("selection");
  const selected = rows
    .filter(
      (row) =>
        row.lifecycle === "open" &&
        (!input.query ||
          `${row.title} ${row.sessionId}`.toLowerCase().includes(input.query.toLowerCase())) &&
        (!input.status ||
          (input.status === "done"
            ? ["completed", "complete"].includes(row.execution)
            : input.status === "needs-you"
              ? ["waiting-for-input", "blocked/stopped"].includes(row.group)
              : row.execution === input.status)) &&
        (!input.attentionOnly ||
          ["waiting-for-input", "ready-for-review", "blocked/stopped"].includes(row.group)),
    )
    .sort(
      (a, b) =>
        groups.indexOf(a.group) - groups.indexOf(b.group) ||
        b.date.localeCompare(a.date) ||
        a.sessionId.localeCompare(b.sessionId),
    );
  const page = agentListPage(selected, input);
  matched = selected.length;
  returned = page.items.length;
  enter("format");
  return toJsonValue({
    projection: "workflow",
    total: page.total,
    offset: page.offset,
    nextOffset: page.nextOffset,
    sessions: page.items,
    counts: Object.fromEntries(
      groups.map((group) => [group, selected.filter((row) => row.group === group).length]),
    ),
  });
}, Effect.scoped);
