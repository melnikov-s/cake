import { Clock, Effect, SubscriptionRef } from "effect";
import type { AutoMergeRequest, MergeBatchStart } from "../../contracts/worktrees/auto-merge";
import type {
  HoldMergeWorkInput,
  ReturnMergeWorkInput,
  ReviewedSession,
  RunMergeCommandInput,
  StartMergeBatchInput,
} from "../../contracts/worktrees/merge-manager";
import { failedCommand } from "../../contracts/worktrees/merge-queue-history";
import type { MergeQueueWorker } from "../../contracts/worktrees/merge-queue-work";
import { landingHoldReason } from "../../contracts/session-families/session-family-document";
import { WorktreeLandingError } from "../../contracts/worktrees/worktree-landing-data";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { MergeQueueStorage } from "../../services/storage/MergeQueueStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import {
  WorktreeLandingCoordinator,
  type BatchSelection,
  type WorktreeLandingCoordinatorState,
} from "../../services/worktrees/WorktreeLandingCoordinator";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { setEnabled, whileSwitchHeld } from "./autoMergeReadiness";
import { operationIdOf, receiptIn } from "./autoMergeSettlement";
import * as history from "./mergeBatchHistory";
import { managerProblem } from "./mergeManagerStatus";
import {
  cameBackUnchanged,
  giveBack,
  isQueued,
  standingOf,
  updateBatch,
  type Member,
} from "./mergeQueue";
import { repositoryOf } from "./mergeQueueRepository";
import { batchStartOf } from "./mergeQueuePolicy";
import { noteTask, repairTask } from "./mergeQueueTasks";

/**
 * What the user, a merge manager or Project Chat decides about a project's merge queue. They only
 * choose: `mergeQueue` owns combination, checks and publication.
 */
export type MergeQueueDecider =
  | { readonly by: "user"; readonly projectPath: string }
  | {
      readonly by: "manager" | "project-chat";
      readonly projectPath: string;
      readonly sessionId: string;
    };

export const refuse = (message: string) =>
  new WorktreeLandingError({ operation: "mergeQueue", message });
export const asRefusal = Effect.mapError((error: { readonly message: string }) =>
  refuse(error.message),
);
const originOf = ({ by }: MergeQueueDecider) =>
  by === "user" ? ("user" as const) : ("agent" as const);

/** Asked on every call, so taking a role away works at once. */
export const authorize = Effect.fn("MergeQueue.authorize")(function* (decider: MergeQueueDecider) {
  const project = (yield* ApplicationState)
    .snapshot()
    .projects.find((item) => item.path === decider.projectPath);
  if (decider.by === "user") return project ?? (yield* refuse("The project is not registered."));
  if (decider.by === "project-chat") {
    if (!project || decider.sessionId !== projectChatSessionId(decider.projectPath))
      return yield* refuse("Only this project's Project Chat can do this.");
    if (project.mergeManagerSessionId !== undefined)
      return yield* refuse(
        `Nothing changed. The user chose session ${project.mergeManagerSessionId} as merge manager, so only that session and the user decide about this queue. You can still read it with worktrees.mergeQueue.`,
      );
    return project;
  }
  if (!project || project.mergeManagerSessionId !== decider.sessionId)
    return yield* refuse(
      "This session is not the project's merge manager. Only the user can choose one: Project settings, Merge queue, Merge manager. Agents cannot change it.",
    );
  const problem = yield* managerProblem(project.path, decider.sessionId);
  if (problem)
    return yield* refuse(
      `This session cannot act as merge manager any more: ${problem}. Nothing merges by itself until the user chooses another one in Project settings, Merge queue.`,
    );
  return project;
});

/** The manager's own work, or that of its family, needs someone else's decision. */
const isOwnWork = Effect.fn("MergeQueue.isOwnWork")(function* (
  managerSessionId: string,
  sessionId: string,
) {
  if (sessionId === managerSessionId) return true;
  const storage = yield* SessionFamilyStorage;
  const family = yield* storage.familyForMember(managerSessionId);
  return (
    family !== undefined &&
    (yield* storage.familyForMember(sessionId))?.familyId === family.familyId
  );
});

/** The latest declaration of a session that this decider can act on. */
const requestOf = Effect.fn("MergeQueue.requestOf")(function* (
  decider: MergeQueueDecider,
  sessionId: string,
) {
  const request = ((yield* (yield* SessionFamilyStorage).state()).autoMergeRequests ?? []).findLast(
    (item) =>
      item.sessionId === sessionId &&
      (decider.by === "user" || item.projectPath === decider.projectPath),
  );
  if (!request?.projectPath) return undefined;
  // The user sees one queue for all projects on a repository.
  return decider.by !== "user" ||
    (yield* repositoryOf(request.projectPath)) === (yield* repositoryOf(decider.projectPath))
    ? { ...request, projectPath: request.projectPath }
    : undefined;
});

/** The queued work that was looked at, or why the queue cannot act on it any more. */
const reviewedWork = Effect.fn("MergeQueue.reviewedWork")(function* (
  decider: MergeQueueDecider,
  { sessionId, commit }: ReviewedSession,
) {
  if (decider.by === "manager" && (yield* isOwnWork(decider.sessionId, sessionId)))
    return { problem: "a merge manager cannot decide about its own work or its family's" };
  const request = yield* requestOf(decider, sessionId);
  if (!request) return { problem: "it has not declared readiness in this project" };
  const record = (yield* (yield* ManagedWorktrees).records()).find(
    (item) => item.worktreePath === request.workspacePath,
  );
  if (request.outcome?.merged || receiptIn(record, request))
    return { problem: "it is already merged" };
  if (!record || !isQueued(request))
    return { problem: `it is not in the queue${request.message ? `: ${request.message}` : ""}` };
  if (request.commit !== commit)
    return { problem: `it now declares ${request.commit}, not the ${commit} you reviewed` };
  return { work: { request, record, projectPath: request.projectPath } };
});
const reviewedMember = Effect.fn("MergeQueue.reviewedMember")(function* (
  decider: MergeQueueDecider,
  reviewed: ReviewedSession,
) {
  const { work, problem } = yield* reviewedWork(decider, reviewed);
  if (!work) return { problem };
  const standing = yield* standingOf(work.request);
  return standing.status === "eligible"
    ? { member: standing.member }
    : { problem: standing.reason };
});

/** Starts exactly what was looked at, or nothing. The user can also choose while a batch runs. */
const select = Effect.fn("MergeQueue.select")(function* (
  decider: MergeQueueDecider,
  { sessions, repair }: StartMergeBatchInput,
  command?: string,
) {
  const project = yield* authorize(decider);
  if ((command !== undefined || repair) && decider.by !== "manager")
    return yield* refuse("Only the project's merge manager can diagnose or repair a batch.");
  if (command === undefined && decider.by !== "user" && batchStartOf(project) === "manual")
    return yield* refuse(
      "Nothing started. In this project only the user starts batches (mergeBatchStart is manual). Tell the user what is ready and which sessions you would merge together. You can still hold work or send it back.",
    );
  const members: Member[] = [];
  const problems: string[] = [];
  for (const reviewed of sessions) {
    const { member, problem } = yield* reviewedMember(decider, reviewed);
    if (member) members.push(member);
    else problems.push(`${reviewed.sessionId}: ${problem}`);
  }
  if (problems.length)
    return yield* refuse(
      `Nothing started. ${decider.by === "user" ? "Look at" : "Inspect"} the queue again, then choose again.\n${problems.join("\n")}`,
    );
  const repository = yield* repositoryOf(decider.projectPath);
  const branch =
    members[0]?.record.baseBranch ??
    (yield* SubscriptionRef.get((yield* MergeQueueStorage).state)).batches.find((batch) =>
      batch.projectPaths.includes(project.path),
    )?.targetBranch ??
    "main";
  if (
    (command !== undefined || repair) &&
    members.some((member) => member.record.baseBranch !== branch)
  )
    return yield* refuse("Choose sessions that merge into the same branch.");
  if (repair) {
    const { batches } = yield* SubscriptionRef.get((yield* MergeQueueStorage).state);
    const failed = batches.some(
      (batch) =>
        batch.startedBy === "manager" &&
        batch.repository === repository &&
        batch.checks.some(
          (check) =>
            check.id === batch.problem?.checkId &&
            check.projectPath === project.path &&
            sessions.every(
              ({ sessionId, commit }) =>
                check.sessionIds.includes(sessionId) &&
                batch.sessions.some(
                  (item) => item.sessionId === sessionId && item.commit === commit,
                ),
            ),
        ),
    );
    if (!failed)
      return yield* refuse(
        "Repair only commits from a failed manager check. Start a normal batch for new work.",
      );
  }
  const chosen = {
    batchId: crypto.randomUUID(),
    requestIds: new Set(members.map(({ request }) => operationIdOf(request))),
  };
  const selected: BatchSelection =
    decider.by === "manager"
      ? {
          ...chosen,
          ...(command !== undefined ? { diagnostic: { command, branch } } : null),
          ...(repair ? { repair } : null),
          by: "manager",
          projectPath: decider.projectPath,
          managerSessionId: decider.sessionId,
        }
      : { ...chosen, by: decider.by };
  // One step, so that of two calls at the same time only one starts a batch.
  const blocker = yield* SubscriptionRef.modify(
    (yield* WorktreeLandingCoordinator).state,
    (state) => {
      const batch = state.mergeBatches?.get(repository) ?? {};
      const byUser = decider.by === "user";
      const reason =
        batch.running && !byUser
          ? "a batch is running in this repository"
          : batch.selected && !(byUser && batch.selected.by === "user")
            ? `batch ${batch.selected.batchId} is about to start`
            : batch.startNow && !byUser
              ? "the user started a batch"
              : batch.unfinished?.problem.detail;
      return reason
        ? [reason, state]
        : [
            undefined,
            {
              ...state,
              mergeBatches: new Map(state.mergeBatches).set(repository, {
                ...batch,
                startNow: false,
                selected,
              }),
            },
          ];
    },
  );
  if (blocker) return yield* refuse(`Nothing started: ${blocker}.`);
  yield* Effect.logInfo("Merge batch chosen", {
    batchId: selected.batchId,
    by: decider.by,
    projectPath: decider.projectPath,
    ...(decider.by === "user" ? null : { sessionId: decider.sessionId }),
    sessions: members.map(({ request }) => ({
      sessionId: request.sessionId,
      commit: request.commit,
    })),
  });
  return { batchId: selected.batchId };
});

export const startBatch = (decider: MergeQueueDecider, input: StartMergeBatchInput) =>
  select(decider, input);
export const runCommand = (
  decider: MergeQueueDecider,
  { sessions, command }: RunMergeCommandInput,
) => select(decider, { sessions }, command);

/**
 * Ends the running batch and forgets the next one. Nothing of it is eligible from then on, so it
 * ends the same way as when every session leaves: a merge that is just happening is finished.
 */
export const stopBatch = Effect.fn("MergeQueue.stopBatch")(function* (decider: MergeQueueDecider) {
  yield* authorize(decider);
  const repository = yield* repositoryOf(decider.projectPath);
  const requests = (yield* (yield* SessionFamilyStorage).state()).autoMergeRequests ?? [];
  const { state: coordination } = yield* WorktreeLandingCoordinator;
  const before = (yield* SubscriptionRef.get(coordination)).mergeBatches?.get(repository);
  const projectPaths = requests.flatMap((item) =>
    before?.running?.requestIds.has(operationIdOf(item)) && item.projectPath
      ? [item.projectPath]
      : [],
  );
  const stop = SubscriptionRef.modify(
    coordination,
    (state): readonly [string | undefined, WorktreeLandingCoordinatorState] => {
      const batch = state.mergeBatches?.get(repository);
      if (!batch?.running && !batch?.selected && !batch?.startNow)
        return ["no batch is running", state];
      const ids = new Set([
        ...(batch.running?.requestIds ?? []),
        ...(batch.selected?.requestIds ?? []),
      ]);
      if (
        decider.by !== "user" &&
        requests.some(
          (item) => ids.has(operationIdOf(item)) && item.projectPath !== decider.projectPath,
        )
      )
        return ["the batch also has work of another project, so only the user can stop it", state];
      const { selected: _selected, startNow: _startNow, ...rest } = batch;
      return [
        undefined,
        {
          ...state,
          mergeBatches: new Map(state.mergeBatches).set(repository, {
            ...rest,
            ...(batch.running
              ? { running: { ...batch.running, stoppedBy: originOf(decider) } }
              : null),
          }),
        },
      ];
    },
  );
  // Confirmed only when no merge of it can start any more, and one that did has ended.
  const problem = yield* whileSwitchHeld(projectPaths, stop);
  if (problem) return yield* refuse(`Nothing was stopped: ${problem}.`);
  yield* Effect.logInfo("Merge batch stopped", { repository, by: decider.by });
});

/** The user overrules Project Chat, which hears about it beside its next user message. */
const releaseLandingHold = Effect.fn("MergeQueue.releaseLandingHold")(function* (
  sessionId: string,
) {
  const storage = yield* SessionFamilyStorage;
  const document = yield* storage.state();
  const reason = landingHoldReason(document, sessionId);
  const spawn = document.spawnedSessions.find((item) => item.sessionId === sessionId);
  if (reason === undefined || !spawn) return;
  const owner = spawn.requester.sessionId;
  if (!(yield* storage.releaseLanding(sessionId, owner))) return;
  yield* storage.deferPassiveNotice({
    id: crypto.randomUUID(),
    recipientSessionId: owner,
    title: "Landing hold released",
    text: `The user released your landing hold on ${spawn.title ? `“${spawn.title}” (${sessionId})` : sessionId} in the merge queue. Its reason was: ${reason}. The work can merge now if it is ready. Do not hold it again unless the user asks for that.`,
  });
  yield* Effect.logInfo("Landing hold released by the user", { sessionId, owner });
});

/**
 * Keeps finished work out of batches, or lets it in again. It keeps its place. The user also
 * releases what Project Chat holds.
 */
export const holdWork = Effect.fn("MergeQueue.holdWork")(function* (
  decider: MergeQueueDecider,
  { sessionIds, held, reason }: HoldMergeWorkInput,
) {
  yield* authorize(decider);
  const storage = yield* MergeQueueStorage;
  const { holds } = yield* SubscriptionRef.get(storage.state);
  const document = yield* (yield* SessionFamilyStorage).state();
  const problems: string[] = [];
  const projectPaths: string[] = [];
  for (const sessionId of sessionIds) {
    const request = yield* requestOf(decider, sessionId);
    if (!request || (held && !isQueued(request))) problems.push(`${sessionId}: not in the queue`);
    else if (
      (!held || reason !== undefined) &&
      decider.by !== "user" &&
      holds.some((hold) => hold.sessionId === sessionId && hold.by === "user")
    )
      problems.push(
        `${sessionId}: the user holds it, so only the user can ${held ? "give the reason" : "release it"}`,
      );
    else if (
      !held &&
      decider.by !== "user" &&
      landingHoldReason(document, sessionId) !== undefined &&
      !holds.some((hold) => hold.sessionId === sessionId)
    )
      problems.push(
        `${sessionId}: Project Chat holds it (${landingHoldReason(document, sessionId)}), so only the user, or Project Chat with sessions.set-landing-hold, can release it`,
      );
    else projectPaths.push(request.projectPath);
  }
  if (problems.length) return yield* refuse(`Nothing changed.\n${problems.join("\n")}`);
  const latest = new Map<string, AutoMergeRequest>();
  for (const request of document.autoMergeRequests ?? []) latest.set(request.sessionId, request);
  // Work that is just being merged is merged first.
  yield* whileSwitchHeld(
    projectPaths,
    storage
      .update((document) => {
        const others = document.holds.filter(({ sessionId }) => {
          const state = latest.get(sessionId)?.state;
          return !sessionIds.includes(sessionId) && state !== "landed" && state !== undefined;
        });
        const kept = held
          ? sessionIds.map((sessionId) => {
              const before = document.holds.find((hold) => hold.sessionId === sessionId);
              const by = originOf(decider);
              if (before && (before.by === "user" || before.by === by))
                return reason === undefined ? before : { ...before, reason };
              return { sessionId, by, ...(reason === undefined ? null : { reason }) };
            })
          : [];
        return { ...document, holds: [...others, ...kept] };
      })
      .pipe(asRefusal),
  );
  if (!held && decider.by === "user")
    yield* Effect.forEach(sessionIds, releaseLandingHold, { discard: true }).pipe(asRefusal);
  if (held) {
    const repository = yield* repositoryOf(decider.projectPath);
    for (const sessionId of sessionIds)
      yield* history.leave(repository, sessionId, {
        outcome: "left",
        reason: reason === undefined ? "Held" : `On hold: ${reason}`,
      });
  }
});

/** Takes work out of the queue, also out of a running batch, and has its own session correct it. */
export const returnWork = Effect.fn("MergeQueue.returnWork")(function* (
  decider: MergeQueueDecider,
  { sessions, note }: ReturnMergeWorkInput,
) {
  yield* authorize(decider);
  const repository = yield* repositoryOf(decider.projectPath);
  const storage = yield* MergeQueueStorage;
  const problems: string[] = [];
  for (const reviewed of sessions) {
    const target = yield* requestOf(decider, reviewed.sessionId);
    // Work that is just being merged is merged first, and then there is nothing to correct.
    const problem = yield* whileSwitchHeld(
      [target?.projectPath ?? decider.projectPath],
      Effect.gen(function* () {
        yield* authorize(decider);
        // The user can also send back what is held.
        const { member, problem } =
          decider.by === "user"
            ? yield* reviewedWork(decider, reviewed).pipe(
                Effect.map(({ work, problem }) => ({ member: work, problem })),
              )
            : yield* reviewedMember(decider, reviewed);
        if (!member) return problem ?? "it is not in the queue";
        if (decider.by === "project-chat" && (yield* cameBackUnchanged(member.request)))
          return "The session already got this commit back and declared it again without a change. Read its answer, then start it in a batch, or tell the user why it should not merge";
        const operationId = operationIdOf(member.request);
        const finding = (yield* SubscriptionRef.get(
          (yield* WorktreeLandingCoordinator).state,
        )).mergeBatches
          ?.get(repository)
          ?.findings?.get(operationId);
        const [asks, writes] =
          decider.by === "user"
            ? ["The user sent this work back from the merge queue.", "The user writes"]
            : decider.by === "project-chat"
              ? ["Project Chat asks for a correction.", "Project Chat writes"]
              : [
                  "The project's merge manager asks for a correction.",
                  `Session ${decider.sessionId}, which the user chose as merge manager, writes`,
                ];
        const sent = yield* giveBack(
          member,
          asks,
          [
            `${writes}:\n\n${note}`,
            ...(finding ? [`Cake's own finding: ${finding.problem}\n\n${finding.evidence}`] : []),
          ].join("\n\n"),
          { by: originOf(decider), task: noteTask(note), note },
        );
        if (!sent) return "it left the queue just now. Inspect the queue again";
        yield* history.leave(repository, reviewed.sessionId, { outcome: "returned", reason: note });
        yield* updateBatch(repository, (state) => ({
          ...state,
          findings: new Map([...(state.findings ?? [])].filter(([id]) => id !== operationId)),
        }));
        yield* storage
          .update((document) =>
            document.holds.some((hold) => hold.sessionId === reviewed.sessionId)
              ? {
                  ...document,
                  holds: document.holds.filter((hold) => hold.sessionId !== reviewed.sessionId),
                }
              : document,
          )
          .pipe(asRefusal);
        return undefined;
      }),
    );
    if (problem) problems.push(`Nothing was sent to ${reviewed.sessionId}: ${problem}.`);
  }
  if (problems.length) return yield* refuse(problems.join("\n"));
});

/**
 * When batches start. Like the Auto-merge switch, only the user can let work merge without being
 * asked. An agent can take that permission back.
 */
export const setBatchStart = Effect.fn("MergeQueue.setBatchStart")(function* (
  decider: MergeQueueDecider,
  start: MergeBatchStart,
) {
  yield* authorize(decider);
  if (decider.by !== "user" && start === "automatic")
    return yield* refuse(
      "Nothing changed. Only the user can let batches start automatically: under Merge queue in Sessions, or in Project settings.",
    );
  yield* setEnabled(decider.projectPath, start === "automatic").pipe(asRefusal);
});

/** Shows a session as the one that repairs what stopped the queue. It gives no permission. */
export const assignRepair = Effect.fn("MergeQueue.assignRepair")(function* (
  decider: MergeQueueDecider,
  sessionId: string,
  repairTarget = false,
) {
  yield* authorize(decider);
  const repository = yield* repositoryOf(decider.projectPath);
  const stopped = (yield* SubscriptionRef.get(
    (yield* WorktreeLandingCoordinator).state,
  )).mergeBatches?.get(repository)?.stopped;
  if (!stopped?.problem.cause)
    return yield* refuse("Nothing changed: no problem of this queue needs a repair now.");
  if (
    !(yield* (yield* SessionFamilyStorage).state()).spawnedSessions.some(
      (item) => item.sessionId === sessionId && item.projectPath === decider.projectPath,
    )
  )
    return yield* refuse(
      `Nothing changed: ${sessionId} is not a session that was started for work in this project.`,
    );
  const { cause, checkId, summary } = stopped.problem;
  const storage = yield* MergeQueueStorage;
  const batch = (yield* SubscriptionRef.get(storage.state)).batches.find(
    (item) => item.repository === repository,
  );
  const run = batch?.checks.find((item) => item.id === checkId);
  const targetRepair = cause === "target" || (decider.by === "manager" && repairTarget);
  const worker: MergeQueueWorker = {
    sessionId,
    projectPath: decider.projectPath,
    role: targetRepair ? "repair-target" : "repair-batch",
    task: repairTask(
      targetRepair ? (batch?.targetBranch ?? "the target branch") : "the merge check",
      { command: failedCommand(run), failedTests: run?.failedTests },
      cause === "target" ? "its check fails" : summary.toLowerCase(),
    ),
    since: yield* Clock.currentTimeMillis,
    ...(checkId === undefined ? null : { checkId }),
  };
  yield* storage
    .update((document) => ({
      ...document,
      repairs: [...document.repairs.filter((item) => item.sessionId !== sessionId), worker],
    }))
    .pipe(asRefusal);
});
