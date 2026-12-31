import { Effect, SubscriptionRef } from "effect";
import { isDirectProjectChatDelegation } from "../../contracts/worktrees/auto-merge-delegation";
import type { AutoMergeRequest } from "../../contracts/worktrees/auto-merge";
import type { MergeQueueWork, MergeQueueWorker } from "../../contracts/worktrees/merge-queue-work";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { MergeQueueStorage } from "../../services/storage/MergeQueueStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { WorktreeLandingCoordinator } from "../../services/worktrees/WorktreeLandingCoordinator";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { workingDirectories } from "./workingDirectoryWork";
import { hasMergeQueue } from "./mergeQueuePolicy";

const isDeclared = (request: AutoMergeRequest | undefined) =>
  request?.readyToMerge === true && (request.state === "pending" || request.state === "ready");

/** Who works for each project's queue, who still joins it, and what nobody takes care of. */
export const inspectWork = Effect.fn("MergeQueue.inspectWork")(function* () {
  const projects = (yield* ApplicationState).snapshot().projects.filter(hasMergeQueue);
  if (!projects.length) return [];
  const document = yield* (yield* SessionFamilyStorage).state();
  const { repairs } = yield* SubscriptionRef.get((yield* MergeQueueStorage).state);
  const { mergeBatches } = yield* SubscriptionRef.get((yield* WorktreeLandingCoordinator).state);
  const records = new Map(
    (yield* (yield* ManagedWorktrees).records()).map((record) => [record.worktreePath, record]),
  );
  const isOpen = (workspacePath: string) =>
    (records.get(workspacePath)?.state ?? "active") === "active" && records.has(workspacePath);
  const working = yield* workingDirectories();
  const latest = new Map<string, AutoMergeRequest>();
  for (const request of document.autoMergeRequests ?? []) latest.set(request.sessionId, request);

  return projects.flatMap((project): MergeQueueWork[] => {
    const workers = new Map<string, MergeQueueWorker>();
    const abandoned: Array<MergeQueueWork["abandoned"][number]> = [];
    for (const request of latest.values()) {
      const { sessionId, projectPath, returned, queuedAt, workspacePath } = request;
      if (projectPath !== project.path || queuedAt === undefined || !isOpen(workspacePath))
        continue;
      if (request.state === "landing" && returned) {
        const { at, by, ...reason } = returned;
        const role = by === "cake" ? "rebase" : "rework";
        workers.set(sessionId, { sessionId, projectPath, role, since: at, ...reason });
      } else if (
        request.state === "failed" &&
        !request.outcome?.merged &&
        !working.has(workspacePath)
      )
        abandoned.push({ sessionId, problem: request.message ?? "It left the merge queue." });
    }
    for (const repair of repairs) {
      if (repair.projectPath !== project.path || workers.has(repair.sessionId)) continue;
      const spawn = document.spawnedSessions.find((item) => item.sessionId === repair.sessionId);
      const record = spawn && records.get(spawn.workingDirectory);
      // Its part is done once it finished work of its own or closed.
      const request = latest.get(repair.sessionId);
      // A repair on the fast track is not in the queue's list, and is not done before it merged.
      const merging = repair.role === "repair-target" && request?.queuedAt === undefined;
      if ((isDeclared(request) && !merging) || (record && !isOpen(record.worktreePath))) continue;
      workers.set(repair.sessionId, repair);
    }
    for (const { running } of mergeBatches?.values() ?? []) {
      const agent = running?.agent;
      if (agent?.projectPath !== project.path) continue;
      const { sessionId, projectPath, task, since, checkId, run, idleSince } = agent;
      workers.set(sessionId, {
        sessionId,
        projectPath,
        role: "repair-batch",
        task,
        since,
        ...(checkId === undefined ? null : { checkId }),
        ...(run ? { run } : null),
        ...(idleSince === undefined ? null : { idleSince }),
      });
    }
    const chat = projectChatSessionId(project.path);
    const unfinished = document.spawnedSessions.flatMap(
      ({ sessionId, projectPath, workingDirectory }) =>
        projectPath === project.path &&
        working.has(workingDirectory) &&
        isOpen(workingDirectory) &&
        !workers.has(sessionId) &&
        latest.get(sessionId)?.state !== "ready" &&
        isDirectProjectChatDelegation(
          document,
          { sessionId, projectPath, workspacePath: workingDirectory },
          chat,
        )
          ? [sessionId]
          : [],
    );
    return unfinished.length || workers.size || abandoned.length
      ? [
          {
            projectPath: project.path,
            unfinished: [...new Set(unfinished)],
            workers: [...workers.values()],
            abandoned,
          },
        ]
      : [];
  });
});
