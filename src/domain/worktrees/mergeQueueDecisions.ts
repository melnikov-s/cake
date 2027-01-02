import { Clock, Effect, SubscriptionRef } from "effect";
import {
  defaultProjectSettings,
  type MergeBatchStart,
} from "../../contracts/application/application-data";
import type { AutoMergeRequest } from "../../contracts/worktrees/auto-merge";
import type {
  AddToMergeBatchInput,
  AddToMergeBatchResult,
  HoldMergeWorkInput,
  MergeNowInput,
  MergeNowResult,
  MergeRecheck,
  RejectMergeWorkInput,
  ReturnMergeWorkInput,
  ReviewedSession,
  RunMergeCommandInput,
  StartMergeBatchInput,
  StopMergeBatchInput,
} from "../../contracts/worktrees/merge-manager";
import { failedCommand } from "../../contracts/worktrees/merge-queue-history";
import type { WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";
import type { MergeQueueWorker } from "../../contracts/worktrees/merge-queue-work";
import { landingHoldReason } from "../../contracts/session-families/session-family-document";
import { WorktreeLandingError } from "../../contracts/worktrees/worktree-landing-data";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { MergeQueueStorage } from "../../services/storage/MergeQueueStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import {
  WorktreeLandingCoordinator,
  type BatchAgent,
  type BatchAgentDecision,
  type BatchSelection,
  type MergeBatchState,
  type WorktreeLandingCoordinatorState,
} from "../../services/worktrees/WorktreeLandingCoordinator";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { whileSwitchHeld } from "./autoMergeReadiness";
import { finish, operationIdOf, receiptIn } from "./autoMergeSettlement";
import * as history from "./mergeBatchHistory";
import { batchOf, updateBatch, withoutMembers } from "./mergeBatchState";
import { managerProblem } from "./mergeManagerStatus";
import {
  besideKey,
  cameBackUnchanged,
  giveBack,
  isQueued,
  obstacleOf,
  repairOfWaiting,
  standingOf,
  staysInBatch,
  titleOf,
  type Member,
} from "./mergeQueue";
import { repositoryOf } from "./mergeQueueRepository";
import { noteTask, repairTask } from "./mergeQueueTasks";

/**
 * What the user, a merge manager, Project Chat or the agent of a batch decides about a project's
 * merge queue. They only choose: `mergeQueue` owns combination, checks and publication.
 */
type QueueDecider =
  | { readonly by: "user"; readonly projectPath: string }
  | { readonly by: "manager"; readonly projectPath: string; readonly sessionId: string }
  | { readonly by: "project-chat"; readonly projectPath: string; readonly sessionId: string };
/** The session that Cake gave the running batch. It decides about that batch only. */
interface BatchAgentDecider {
  readonly by: "batch-agent";
  readonly projectPath: string;
  readonly sessionId: string;
}
export type MergeQueueDecider = QueueDecider | BatchAgentDecider;

export const refuse = (message: string) =>
  new WorktreeLandingError({ operation: "mergeQueue", message });
export const asRefusal = Effect.mapError((error: { readonly message: string }) =>
  refuse(error.message),
);
const originOf = ({ by }: MergeQueueDecider) =>
  by === "user" ? ("user" as const) : ("agent" as const);

/** The batch that Cake gave this session, while it runs and nobody stopped it or merges it now. */
const batchOfAgent = Effect.fn("MergeQueue.batchOfAgent")(function* (decider: BatchAgentDecider) {
  const repository = yield* repositoryOf(decider.projectPath);
  const running = (yield* batchOf(repository))?.running;
  return running?.agent?.sessionId === decider.sessionId && !running.stoppedBy && !running.mergeNow
    ? { repository, running, agent: running.agent }
    : undefined;
});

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
  if (decider.by === "batch-agent") {
    if (!project || !(yield* batchOfAgent(decider))) {
      const given = yield* history.batchOfAgent(decider.sessionId);
      return yield* refuse(
        given && given.endedAt === undefined && given.agent?.sessionId !== decider.sessionId
          ? "Nothing changed. The check of your merge batch then failed with another failure, and Cake gave the batch to a new session, which decides alone. Your repair stays in the batch. End your turn. Do not merge by hand."
          : "The merge batch that Cake gave this session has ended, so there is nothing left to decide. Say what you found and end your turn. Do not merge by hand.",
      );
    }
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

/** For what outlasts a batch, or touches other work. */
const authorizeBeyondBatch = Effect.fn("MergeQueue.authorizeBeyondBatch")(function* (
  decider: MergeQueueDecider,
) {
  if (decider.by === "batch-agent")
    return yield* refuse(
      "Nothing changed. You decide about the batch that Cake gave you, not about the rest of the queue. To go on without a session, send it back with worktrees.requestCorrection or reject it with worktrees.rejectMergeWork.",
    );
  return yield* authorize(decider);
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

/** One queue has the work of all projects on a repository, and so can one batch. */
const seesRepository = ({ by }: MergeQueueDecider) => by === "user" || by === "batch-agent";

/** The latest declaration of a session that this decider can act on. */
const requestOf = Effect.fn("MergeQueue.requestOf")(function* (
  decider: MergeQueueDecider,
  sessionId: string,
) {
  const request = ((yield* (yield* SessionFamilyStorage).state()).autoMergeRequests ?? []).findLast(
    (item) =>
      item.sessionId === sessionId &&
      (seesRepository(decider) || item.projectPath === decider.projectPath),
  );
  if (!request?.projectPath) return undefined;
  return !seesRepository(decider) ||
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
  if (decider.by === "batch-agent") {
    const batch = yield* batchOfAgent(decider);
    const id = operationIdOf(request);
    if (!batch?.agent.requestIds.has(id))
      return { problem: "it is not in the batch that Cake gave you" };
    if (!batch.running.requestIds.has(id))
      return {
        problem:
          "the user took it out of the batch to merge it now. Go on without it. A repair that you built on the combined commit with it still counts",
      };
  }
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

/** Starts exactly what was looked at, or nothing. While a batch runs, this chooses the next one. */
const select = Effect.fn("MergeQueue.select")(function* (
  decider: QueueDecider,
  { sessions, repair, recheck }: StartMergeBatchInput,
  command?: string,
) {
  const project = yield* authorize(decider);
  if (recheck)
    return yield* refuse(
      "Nothing started. Only the agent of a batch whose check failed can use recheck. Every other batch runs the complete check.",
    );
  if (repair && !("patch" in repair))
    return yield* refuse(
      "Nothing started. Pass the repair as patch. Only the agent of a batch can name a commit.",
    );
  if (repair?.sessionIds)
    return yield* refuse(
      "Nothing started. Leave out repair.sessionIds, which only the agent of a batch can use. Your repair always needs every session that you name.",
    );
  if ((command !== undefined || repair) && decider.by !== "manager")
    return yield* refuse("Only the project's merge manager can diagnose or repair a batch.");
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
      const { running, selected: before } = batch;
      // What waits behind a running batch can still be chosen anew. The user's choice stands.
      const replaces =
        before === undefined ||
        (byUser ? before.by === "user" || running : running && before.by === decider.by);
      const reason =
        running && (command !== undefined || repair)
          ? "a batch is running in this repository"
          : running && !byUser && [...chosen.requestIds].some((id) => running.requestIds.has(id))
            ? "some of this work is in the running batch"
            : !replaces
              ? before.by === "user"
                ? "the user chose the next batch"
                : `batch ${before.batchId} is about to start`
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

/**
 * Waiting work for the batch that runs, which takes it before it checks or merges again. The batch
 * itself goes on, so its sessions, agent and repairs stay, and no other batch can start in between.
 */
export const addToBatch = Effect.fn("MergeQueue.addToBatch")(function* (
  decider: MergeQueueDecider,
  { batchId, sessions }: AddToMergeBatchInput,
) {
  yield* authorizeBeyondBatch(decider);
  const repository = yield* repositoryOf(decider.projectPath);
  const ended =
    "that batch is not running any more, so this work waits for the next one. Look at the queue again";
  const before = yield* batchOf(repository);
  if (before?.running?.batchId !== batchId) return yield* refuse(`Nothing was added: ${ended}.`);
  const inBatch = before.running.requestIds;
  const members = Effect.map((yield* SessionFamilyStorage).state(), ({ autoMergeRequests = [] }) =>
    autoMergeRequests.filter((item) => inBatch.has(operationIdOf(item))),
  );
  const projectPaths = (yield* members).flatMap((item) => item.projectPath ?? []);
  if (decider.by !== "user" && projectPaths.some((path) => path !== decider.projectPath))
    return yield* refuse(
      "Nothing was added: the batch also has work of another project, so only the user can add to it.",
    );
  // No merge of the batch can begin until this is decided, and one that did ends first.
  return yield* whileSwitchHeld(
    [...projectPaths, decider.projectPath],
    Effect.gen(function* () {
      const { batches } = yield* SubscriptionRef.get((yield* MergeQueueStorage).state);
      const batch = batches.find((item) => item.id === batchId);
      if (!batch)
        return yield* refuse(
          "Nothing was added: the merge manager only runs a command there. Nothing merges with it.",
        );
      if (batch.startedBy === "manager" && batch.repair)
        return yield* refuse(
          "Nothing was added: the merge manager repairs exactly the work of this batch.",
        );
      const families = yield* (yield* SessionFamilyStorage).state();
      const nameOf = (sessionId: string) =>
        decider.by === "user" ? `“${titleOf(families, sessionId)}”` : sessionId;
      const problems: string[] = [];
      /** What the queue shows. A hold shows its own reason. */
      const reasons = new Map<string, string>();
      const notAdded: Array<AddToMergeBatchResult["notAdded"][number]> = [];
      const adding = new Map<string, "user" | "agent">();
      const beside = (yield* batchOf(besideKey(repository)))?.running?.requestIds;
      const now = yield* batchOf(repository);
      for (const reviewed of sessions) {
        const { sessionId } = reviewed;
        const { work, problem } = yield* reviewedWork(decider, reviewed);
        if (!work) {
          problems.push(`${nameOf(sessionId)}: ${problem}`);
          continue;
        }
        const id = operationIdOf(work.request);
        if (now?.running?.requestIds.has(id)) continue;
        const standing = yield* standingOf(work.request);
        const reason =
          standing.status !== "eligible"
            ? standing.reason
            : work.record.baseBranch !== batch.targetBranch
              ? `It merges into ${work.record.baseBranch}, and this batch into ${batch.targetBranch}.`
              : now?.now?.requestIds.has(id) || beside?.has(id)
                ? "It merges now, without this batch."
                : decider.by !== "user" &&
                    now?.selected?.by === "user" &&
                    now.selected.requestIds.has(id)
                  ? "The user chose it for the next batch."
                  : undefined;
        if (reason) {
          notAdded.push({ sessionId, reason });
          if (standing.status !== "held" || !standing.onPurpose) reasons.set(id, reason);
        } else adding.set(id, originOf(decider));
      }
      if (problems.length)
        return yield* refuse(
          `Nothing was added. ${decider.by === "user" ? "Look at" : "Inspect"} the queue again, then choose again.\n${problems.join("\n")}`,
        );
      if (!adding.size && notAdded.length)
        return yield* refuse(
          `Nothing was added.\n${notAdded.map(({ sessionId, reason }) => `${nameOf(sessionId)}: ${reason}`).join("\n")}`,
        );
      const records = yield* (yield* ManagedWorktrees).records();
      const isMerged = (yield* members).every((request) =>
        receiptIn(
          records.find((item) => item.worktreePath === request.workspacePath),
          request,
        ),
      );
      const refusal = yield* SubscriptionRef.modify(
        (yield* WorktreeLandingCoordinator).state,
        (state): readonly [string | undefined, WorktreeLandingCoordinatorState] => {
          const current = state.mergeBatches?.get(repository);
          const running = current?.running;
          if (running?.batchId !== batchId || running.ending || isMerged) return [ended, state];
          if (running.stoppedBy)
            return ["the batch was stopped. This work waits for the next one", state];
          if (running.mergeNow || running.activity === "merging")
            return ["the batch is already merging. This work waits for the next one", state];
          return [
            undefined,
            {
              ...state,
              mergeBatches: new Map(state.mergeBatches).set(repository, {
                ...current,
                running: {
                  ...running,
                  adding: new Map([...(running.adding ?? []), ...adding]),
                  notAdded: new Map([
                    ...[...(running.notAdded ?? [])].filter(([id]) => !adding.has(id)),
                    ...reasons,
                  ]),
                },
              }),
            },
          ];
        },
      );
      if (refusal) return yield* refuse(`Nothing was added: ${refusal}.`);
      yield* Effect.logInfo("Work added to the running merge batch", {
        batchId,
        by: decider.by,
        projectPath: decider.projectPath,
        operationIds: [...adding.keys()],
        notAdded,
      });
      return { batchId, notAdded } satisfies AddToMergeBatchResult;
    }),
  );
});

/** Why this plan would let something count that nobody checked, or nothing. */
const recheckProblems = (
  { commit, steps }: MergeRecheck,
  agent: BatchAgent,
  projectPaths: ReadonlySet<string>,
) => {
  const checked = agent.checked.filter((item) => item.commit === commit);
  if (!checked.length)
    return [
      `recheck.commit has to be a commit that this batch checked: ${agent.checked.map((item) => item.commit).join(", ") || "none yet"}`,
    ];
  if (checked.some((item) => item.target !== agent.target))
    return [
      `${commit} was checked on an earlier target, so nothing of it can be kept. Name a commit that was checked on ${agent.target}, or omit recheck if there is none`,
    ];
  const problems: string[] = [];
  const used = new Set<(typeof steps)[number]>();
  for (const { projectPath, steps: known } of checked) {
    if (!projectPaths.has(projectPath)) continue;
    for (const { command, result } of known) {
      const planned = steps.filter(
        (item) => item.step === command && (item.projectPath ?? agent.projectPath) === projectPath,
      );
      planned.forEach((item) => used.add(item));
      const [plan] = planned;
      const name = `\`${command}\` (${projectPath}, ${result.replace("-", " ")})`;
      if (!plan) problems.push(`${name}: missing in recheck.steps`);
      else if (planned.length > 1) problems.push(`${name}: listed more than once`);
      else if (plan.run === "keep" && result !== "passed")
        problems.push(`${name}: only a step that passed on ${commit} can be kept`);
      else if (plan.run === "part" && result !== "passed" && result !== "failed")
        problems.push(`${name}: it never ran on ${commit}, so all of it has to run`);
      else if (plan.run === "part" && plan.command === undefined)
        problems.push(`${name}: say which command runs in its place`);
      else if (plan.run !== "all" && plan.reason === undefined)
        problems.push(`${name}: say why the rest of it still counts`);
    }
  }
  for (const item of steps)
    if (!used.has(item)) problems.push(`\`${item.step}\`: not a step of the check on ${commit}`);
  if (!problems.length && steps.every((item) => item.run === "keep"))
    problems.push("something has to run on what merges");
  return problems;
};

/** The agent of a batch says how that same batch goes on. It starts no other one. */
const decide = Effect.fn("MergeQueue.decide")(function* (
  decider: BatchAgentDecider,
  { sessions, repair, recheck }: StartMergeBatchInput,
  command?: string,
) {
  yield* authorize(decider);
  const members: Member[] = [];
  const problems: string[] = [];
  for (const reviewed of sessions) {
    const { member, problem } = yield* reviewedMember(decider, reviewed);
    if (member) members.push(member);
    else problems.push(`${reviewed.sessionId}: ${problem}`);
  }
  const batch = yield* batchOfAgent(decider);
  if (!batch) return yield* authorize(decider).pipe(Effect.andThen(refuse("The batch has ended.")));
  const { repository, agent, running } = batch;
  const requestIds = new Set(members.map(({ request }) => operationIdOf(request)));
  let decision: BatchAgentDecision;
  if (command !== undefined)
    decision = { kind: "run", id: crypto.randomUUID(), requestIds, command };
  else {
    const others: string[] = [];
    for (const request of (yield* (yield* SessionFamilyStorage).state()).autoMergeRequests ?? []) {
      const id = operationIdOf(request);
      if (!agent.requestIds.has(id) || !running.requestIds.has(id)) continue;
      if (requestIds.has(id) || !isQueued(request)) continue;
      const standing = yield* standingOf(request);
      if (staysInBatch(standing)) others.push(request.sessionId);
    }
    if (others.length)
      problems.push(
        `these are still in the batch: ${others.join(", ")}. Name them too, or first send them back with worktrees.requestCorrection or reject them with worktrees.rejectMergeWork`,
      );
    if (repair && repair.target !== agent.target)
      problems.push(`the repair has to name the current target, ${agent.target}`);
    const strangers = (repair?.sessionIds ?? []).filter((id) =>
      members.every(({ request }) => request.sessionId !== id),
    );
    if (strangers.length)
      problems.push(
        `repair.sessionIds can only name sessions that you name in sessions, not ${strangers.join(", ")}`,
      );
    if (!recheck) {
      if (agent.checked.some((item) => item.target === agent.target))
        problems.push("recheck is missing. List every step of the check in it");
    } else
      problems.push(
        ...recheckProblems(recheck, agent, new Set(members.map((member) => member.projectPath))),
      );
    decision = {
      kind: "go-on",
      requestIds,
      ...(recheck ? { recheck } : null),
      ...(repair ? { repair } : null),
    };
  }
  if (problems.length)
    return yield* refuse(`Nothing changed in the batch.\n${problems.join("\n")}`);
  // One step, so that no decision is about something that the batch has already left behind.
  const refusal = yield* SubscriptionRef.modify(
    (yield* WorktreeLandingCoordinator).state,
    (state): readonly [string | undefined, WorktreeLandingCoordinatorState] => {
      const now = state.mergeBatches?.get(repository);
      const known = now?.running?.agent;
      if (
        !now?.running ||
        known?.sessionId !== decider.sessionId ||
        now.running.stoppedBy ||
        now.running.mergeNow
      )
        return ["the batch has ended", state];
      if (!known.deciding || known.decision)
        return [
          "Cake still carries out your last decision. End your turn; it writes to you",
          state,
        ];
      if (known.combined !== agent.combined || known.target !== agent.target)
        return ["the batch changed. Read Cake's latest message", state];
      return [
        undefined,
        {
          ...state,
          mergeBatches: new Map(state.mergeBatches).set(repository, {
            ...now,
            running: { ...now.running, agent: { ...known, decision } },
          }),
        },
      ];
    },
  );
  if (refusal) return yield* refuse(`Nothing changed in the batch: ${refusal}.`);
  return { batchId: decision.kind === "run" ? decision.id : running.batchId };
});

export const startBatch = (decider: MergeQueueDecider, input: StartMergeBatchInput) =>
  decider.by === "batch-agent" ? decide(decider, input) : select(decider, input);
export const runCommand = (
  decider: MergeQueueDecider,
  { sessions, command }: RunMergeCommandInput,
) =>
  decider.by === "batch-agent"
    ? decide(decider, { sessions }, command)
    : select(decider, { sessions }, command);

/** The agent gives up. That is a failure of the batch, which others have to hear of. */
const giveUp = Effect.fn("MergeQueue.giveUp")(function* (
  decider: BatchAgentDecider,
  { reason, targetRun }: StopMergeBatchInput,
) {
  yield* authorize(decider);
  if (reason === undefined)
    return yield* refuse(
      "Nothing was stopped: give the reason. The user and Project Chat read it.",
    );
  const batch = yield* batchOfAgent(decider);
  const run = targetRun === undefined ? undefined : batch?.running.targetRuns?.get(targetRun);
  if (batch && targetRun !== undefined && !run)
    return yield* refuse(
      `Nothing was stopped: ${targetRun} is no finished run on the target alone since the check failed. Run what failed with worktrees.runMergeCommand {sessions: [], command}, and use the ID that its result names.`,
    );
  if (run && "refusal" in run)
    return yield* refuse(
      `Nothing was stopped: that run does not show that the target already had this failure. ${run.refusal}`,
    );
  if (batch)
    yield* updateBatch(batch.repository, (state) =>
      state.running?.agent?.sessionId === decider.sessionId
        ? {
            ...state,
            running: {
              ...state.running,
              agent: {
                ...state.running.agent,
                decision: { kind: "stop", reason, ...(run ? { onTarget: run.failure } : null) },
              },
            },
          }
        : state,
    );
});

/**
 * Ends the running batch and forgets the next one. Nothing of it is eligible from then on, so it
 * ends the same way as when every session leaves: a merge that is just happening is finished.
 */
export const stopBatch = Effect.fn("MergeQueue.stopBatch")(function* (
  decider: MergeQueueDecider,
  input: StopMergeBatchInput = {},
) {
  if (decider.by === "batch-agent") return yield* giveUp(decider, input);
  yield* authorize(decider);
  if (input.targetRun !== undefined)
    return yield* refuse("Nothing was stopped: only the agent of a batch can give targetRun.");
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
      if (!batch?.running && !batch?.selected && !batch?.now && !batch?.startNow)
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
      const { selected: _selected, now: _now, startNow: _startNow, ...rest } = batch;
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
  // Another run of Cake must not go on with it either.
  yield* (yield* MergeQueueStorage)
    .update((document) => ({
      ...document,
      running: document.running.map((batch) =>
        batch.batchId === before?.running?.batchId
          ? { ...batch, stoppedBy: originOf(decider) }
          : batch,
      ),
    }))
    .pipe(Effect.ignore({ log: "Warn" }));
  yield* Effect.logInfo("Merge batch stopped", { repository, by: decider.by });
});

/** Refuses with all that keeps this work from merging, which no confirmation overrides. */
const refuseObstacles = Effect.fn("MergeQueue.refuseObstacles")(function* (
  decider: QueueDecider,
  problems: ReadonlyArray<{ readonly sessionId: string; readonly reason: string }>,
) {
  if (!problems.length) return;
  const families = yield* (yield* SessionFamilyStorage).state();
  const lines = problems.map(({ sessionId, reason }) => {
    const title = titleOf(families, sessionId);
    return `“${title}”${decider.by === "user" || title === sessionId ? "" : ` (${sessionId})`}: ${reason}`;
  });
  return yield* refuse(`Nothing was merged. This is in the way:\n${lines.join("\n")}`);
});
const notConfirmed = (reason: string) =>
  `${reason} Merge it only if the user confirms that this hold no longer counts, or release the hold.`;

/** The target as it is, unless the user knows of another commit. */
const agreedTarget = Effect.fn("MergeQueue.agreedTarget")(function* (
  worktreePath: string,
  known: string | undefined,
) {
  const { branch, commit } = yield* (yield* ManagedWorktrees)
    .batchTarget(worktreePath)
    .pipe(asRefusal);
  const moved: MergeNowResult | undefined =
    known === undefined || known === commit
      ? undefined
      : { outcome: "target-moved", targetBranch: branch, from: known, target: commit };
  return { target: commit, moved };
});

/** The running batch as it stands. It ends its check and its agent, then merges by itself. */
const mergeRunning = Effect.fn("MergeQueue.mergeRunning")(function* (
  decider: QueueDecider,
  batchId: string,
  target: string | undefined,
  heldSessionIds: ReadonlyArray<string>,
  joinedSessionIds: ReadonlyArray<string>,
) {
  const ended =
    "that batch is not running any more. Look at the history of the merge queue for what it merged";
  const repository = yield* repositoryOf(decider.projectPath);
  const storage = yield* SessionFamilyStorage;
  const before = (yield* batchOf(repository))?.running;
  if (before?.batchId !== batchId) return yield* refuse(`Nothing changed: ${ended}.`);
  const membersOf = Effect.map(storage.state(), ({ autoMergeRequests = [] }) =>
    autoMergeRequests.filter((item) => before.requestIds.has(operationIdOf(item))),
  );
  const projectPaths = (yield* membersOf).flatMap((item) => item.projectPath ?? []);
  if (decider.by === "manager")
    for (const { sessionId } of yield* membersOf)
      if (yield* isOwnWork(decider.sessionId, sessionId))
        return yield* refuse(
          `Nothing changed: ${sessionId} is in this batch, and a merge manager cannot decide about its own work or its family's. The user can, with Merge now in the merge queue.`,
        );
  if (decider.by !== "user" && projectPaths.some((path) => path !== decider.projectPath))
    return yield* refuse(
      "Nothing changed: the batch also has work of another project, so the user has to choose Merge now in the merge queue.",
    );
  // A merge that is just happening ends first, and then its work is not merged again.
  return yield* whileSwitchHeld(
    projectPaths,
    Effect.gen(function* () {
      const records = yield* (yield* ManagedWorktrees).records();
      const left = (yield* membersOf).flatMap((request) => {
        const record = records.find((item) => item.worktreePath === request.workspacePath);
        return record && isQueued(request) && !receiptIn(record, request)
          ? [{ request, record }]
          : [];
      });
      const problems: Array<{ sessionId: string; reason: string }> = [];
      let first: WorktreeRecord | undefined;
      for (const { request, record } of left) {
        const obstacle = yield* obstacleOf(request, { heldSessionIds });
        if (!obstacle) first ??= record;
        // Somebody took it out of the batch, and the user did not see that.
        else if (!obstacle.onPurpose)
          problems.push({ sessionId: request.sessionId, reason: obstacle.reason });
      }
      yield* refuseObstacles(decider, problems);
      const { batches } = yield* SubscriptionRef.get((yield* MergeQueueStorage).state);
      const unseen = (batches.find((batch) => batch.id === batchId)?.sessions ?? []).filter(
        (item) =>
          item.joinedAt !== undefined &&
          item.outcome === undefined &&
          item.addedBy !== "user" &&
          !joinedSessionIds.includes(item.sessionId),
      );
      if (unseen.length)
        return yield* refuse(
          `Nothing changed: waiting work has joined this batch, and would merge too: ${unseen
            .map(({ sessionId, title }) =>
              decider.by === "user" ? `“${title}”` : `“${title}” (${sessionId})`,
            )
            .join(", ")}. ${
            decider.by === "user"
              ? "Choose Merge now again if you want that."
              : "Tell the user. If the user wants that, call again with these sessions in joinedSessionIds."
          }`,
        );
      if (!first)
        return yield* refuse("Nothing changed: nothing is left in this batch that could merge.");
      const running = (yield* batchOf(repository))?.running;
      const agreed = yield* agreedTarget(
        first.worktreePath,
        target ?? running?.mergeNow?.target ?? running?.target,
      );
      if (agreed.moved) return agreed.moved;
      const refusal = yield* SubscriptionRef.modify(
        (yield* WorktreeLandingCoordinator).state,
        (state): readonly [string | undefined, WorktreeLandingCoordinatorState] => {
          const batch = state.mergeBatches?.get(repository);
          if (batch?.running?.batchId !== batchId) return [ended, state];
          if (batch.running.stoppedBy) return ["the batch was stopped", state];
          return [
            undefined,
            {
              ...state,
              mergeBatches: new Map(state.mergeBatches).set(repository, {
                ...batch,
                running: {
                  ...batch.running,
                  mergeNow: { by: decider.by, target: agreed.target, heldSessionIds },
                },
              }),
            },
          ];
        },
      );
      if (refusal) return yield* refuse(`Nothing changed: ${refusal}.`);
      return { outcome: "merging", batchId } satisfies MergeNowResult;
    }),
  );
});

/**
 * Only this work, without its place in line. A running batch checks again after it. If that batch
 * has some of it, it goes on without that.
 */
const mergeChosen = Effect.fn("MergeQueue.mergeChosen")(function* (
  decider: QueueDecider,
  sessions: ReadonlyArray<ReviewedSession>,
  target: string | undefined,
  heldSessionIds: ReadonlyArray<string>,
) {
  const repository = yield* repositoryOf(decider.projectPath);
  const requested = yield* Effect.forEach(sessions, ({ sessionId }) =>
    requestOf(decider, sessionId),
  );
  // A merge that is just happening ends first, and then its work is not merged again.
  return yield* whileSwitchHeld(
    requested.flatMap((request) => request?.projectPath ?? []),
    Effect.gen(function* () {
      const members: Array<{ request: AutoMergeRequest; record: WorktreeRecord }> = [];
      const problems: Array<{ sessionId: string; reason: string }> = [];
      const records = yield* (yield* ManagedWorktrees).records();
      const publishing = new Set(
        records.flatMap(
          ({ mergeBatch }) =>
            mergeBatch?.publishing?.members.map(({ operationId }) => operationId) ?? [],
        ),
      );
      for (const reviewed of sessions) {
        const { sessionId } = reviewed;
        const { work, problem } = yield* reviewedWork(decider, reviewed);
        const obstacle = work && (yield* obstacleOf(work.request, { heldSessionIds }));
        if (!work) problems.push({ sessionId, reason: `${problem}.` });
        else if (publishing.has(operationIdOf(work.request)))
          problems.push({
            sessionId,
            reason: "Cake is just finishing its merge. Try again in a moment.",
          });
        else if (obstacle)
          problems.push({
            sessionId,
            reason: obstacle.onPurpose ? notConfirmed(obstacle.reason) : obstacle.reason,
          });
        else members.push(work);
      }
      yield* refuseObstacles(decider, problems);
      const [first] = members;
      if (!first || members.some((item) => item.record.baseBranch !== first.record.baseBranch))
        return yield* refuse(
          "Nothing was merged. Choose sessions that merge into the same branch.",
        );
      const agreed = yield* agreedTarget(first.record.worktreePath, target);
      if (agreed.moved) return agreed.moved;
      const now: NonNullable<MergeBatchState["now"]> = {
        // It is the user's wish, so it does not end with the merge manager's role.
        by: decider.by === "project-chat" ? decider.by : "user",
        batchId: crypto.randomUUID(),
        requestIds: new Set(members.map(({ request }) => operationIdOf(request))),
        mergeNow: { by: decider.by, target: agreed.target, heldSessionIds },
      };
      const carried = yield* repairOfWaiting(members.map(({ request }) => request));
      const { blocker, left } = yield* SubscriptionRef.modify(
        (yield* WorktreeLandingCoordinator).state,
        (
          state,
        ): readonly [
          { readonly blocker?: string; readonly left?: MergeBatchState["running"] },
          WorktreeLandingCoordinatorState,
        ] => {
          const batch = state.mergeBatches?.get(repository) ?? {};
          const { running } = batch;
          const inBatch = [...now.requestIds].some((id) => running?.requestIds.has(id));
          const blocker = batch.unfinished
            ? batch.unfinished.problem.detail
            : batch.now
              ? "other work is about to merge. Try again in a moment"
              : inBatch && running?.mergeNow
                ? "the running batch merges now, with some of this work"
                : undefined;
          if (blocker) return [{ blocker }, state];
          const mergeBatches = new Map(state.mergeBatches).set(repository, {
            ...withoutMembers(batch, now.requestIds),
            now,
          });
          const beside = mergeBatches.get(besideKey(repository));
          // How the last attempt ended is over with this one.
          if (beside && !beside.running) mergeBatches.delete(besideKey(repository));
          return [inBatch && running ? { left: running } : {}, { ...state, mergeBatches }];
        },
      );
      if (blocker) return yield* refuse(`Nothing was merged: ${blocker}.`);
      if (left)
        for (const { request } of members)
          if (left.requestIds.has(operationIdOf(request)))
            yield* history.leave(
              repository,
              request.sessionId,
              { outcome: "left", reason: "Taken out of the batch to merge now" },
              left.batchId,
            );
      return {
        outcome: "merging",
        batchId: now.batchId,
        ...(carried
          ? {
              repair: {
                reason: carried.repair.reason,
                missingSessionIds: carried.missing.map((session) => session.sessionId),
              },
            }
          : null),
      } satisfies MergeNowResult;
    }),
  );
});

/**
 * Merges without the complete check, also what is on hold or waits in a stopped queue. Only the user
 * can want that, here or by asking the session that decides about the queue. Everything else that a
 * merge needs stays as it is.
 */
export const mergeNow = Effect.fn("MergeQueue.mergeNow")(function* (
  decider: MergeQueueDecider,
  { batchId, sessions, target, heldSessionIds = [], joinedSessionIds = [] }: MergeNowInput,
): Effect.fn.Return<
  MergeNowResult,
  WorktreeLandingError,
  Effect.Services<
    ReturnType<typeof authorize> | ReturnType<typeof mergeRunning> | ReturnType<typeof mergeChosen>
  >
> {
  if (decider.by === "batch-agent")
    return yield* refuse(
      "Nothing was merged. The agent of a batch cannot merge without the complete check. The user can, with Merge now in the merge queue or by asking the session that decides about the queue.",
    );
  yield* authorize(decider);
  const merge =
    sessions && batchId === undefined
      ? mergeChosen(decider, sessions, target, heldSessionIds)
      : batchId !== undefined && !sessions
        ? mergeRunning(decider, batchId, target, heldSessionIds, joinedSessionIds)
        : refuse("Nothing was merged. Pass either batchId or sessions.");
  const result = yield* merge.pipe(asRefusal);
  yield* Effect.logInfo("The user merges without the complete check", {
    by: decider.by,
    projectPath: decider.projectPath,
    sessionIds: sessions?.map((item) => item.sessionId),
    heldSessionIds,
    ...result,
  });
  return result;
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
  yield* authorizeBeyondBatch(decider);
  const storage = yield* MergeQueueStorage;
  const { holds } = yield* SubscriptionRef.get(storage.state);
  const document = yield* (yield* SessionFamilyStorage).state();
  const problems: string[] = [];
  const projectPaths: string[] = [];
  for (const sessionId of sessionIds) {
    const request = yield* requestOf(decider, sessionId);
    if (!request || (held && !isQueued(request))) problems.push(`${sessionId}: not in the queue`);
    else if (
      held &&
      reason !== undefined &&
      decider.by !== "user" &&
      holds.some((hold) => hold.sessionId === sessionId && hold.by === "user")
    )
      problems.push(`${sessionId}: the user holds it, so the reason is the user's`);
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
        // Also what is held, except in a batch, which held work has left.
        const { member, problem } =
          decider.by === "batch-agent"
            ? yield* reviewedMember(decider, reviewed)
            : yield* reviewedWork(decider, reviewed).pipe(
                Effect.map(({ work, problem }) => ({ member: work, problem })),
              );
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
              : decider.by === "batch-agent"
                ? [
                    "The check of a merge batch failed, and its agent asks for a correction.",
                    `Session ${decider.sessionId}, which Cake gave the batch, writes`,
                  ]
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
 * Takes work out of the agent's batch for good. Branch and session stay as they are, but only new
 * readiness brings the work back, so no later batch takes it along unnoticed.
 */
export const rejectWork = Effect.fn("MergeQueue.rejectWork")(function* (
  decider: MergeQueueDecider,
  { reason, ...reviewed }: RejectMergeWorkInput,
) {
  yield* authorize(decider);
  if (decider.by !== "batch-agent")
    return yield* refuse(
      "Nothing changed. Only the agent of a batch whose check failed can reject work. Keep it out of batches with worktrees.holdMergeWork, or send it back with worktrees.requestCorrection.",
    );
  const target = yield* requestOf(decider, reviewed.sessionId);
  const problem = yield* whileSwitchHeld(
    [target?.projectPath ?? decider.projectPath],
    Effect.gen(function* () {
      yield* authorize(decider);
      const { work, problem } = yield* reviewedWork(decider, reviewed);
      if (!work) return problem;
      yield* finish(
        work.request,
        "failed",
        `The agent of its merge batch rejected this work: ${reason}\n\nNothing of it was merged. Its branch and session are unchanged. No batch takes it until its session declares readiness again.`,
        true,
      );
      yield* history.leave(yield* repositoryOf(decider.projectPath), reviewed.sessionId, {
        outcome: "left",
        reason: `Rejected: ${reason}`,
      });
      return undefined;
    }),
  );
  if (problem) return yield* refuse(`Nothing changed: ${problem}.`);
  yield* Effect.logInfo("Merge batch agent rejected work", {
    ...reviewed,
    agentSessionId: decider.sessionId,
  });
});

/** When batches start. It says nothing about what joins the queue, which is the user's Auto-merge. */
export const setBatchStart = Effect.fn("MergeQueue.setBatchStart")(function* (
  decider: MergeQueueDecider,
  start: MergeBatchStart,
) {
  yield* authorizeBeyondBatch(decider);
  // A batch that is just starting finishes that first.
  yield* whileSwitchHeld(
    [decider.projectPath],
    (yield* ApplicationState).transact((state) =>
      Effect.succeed({
        ...state,
        projects: state.projects.map((item) =>
          item.path === decider.projectPath
            ? {
                ...item,
                settings: {
                  ...(item.settings ?? defaultProjectSettings()),
                  mergeBatchStart: start,
                },
              }
            : item,
        ),
      }),
    ),
  ).pipe(asRefusal);
});

/** Shows a session as the one that repairs what stopped the queue. It gives no permission. */
export const assignRepair = Effect.fn("MergeQueue.assignRepair")(function* (
  decider: MergeQueueDecider,
  sessionId: string,
  repairTarget = false,
) {
  yield* authorizeBeyondBatch(decider);
  const repository = yield* repositoryOf(decider.projectPath);
  const storage = yield* MergeQueueStorage;
  const known = yield* SubscriptionRef.get(storage.state);
  const paused = known.paused.find((item) => item.repository === repository);
  const stopped = (yield* SubscriptionRef.get(
    (yield* WorktreeLandingCoordinator).state,
  )).mergeBatches?.get(repository)?.stopped;
  const problem = paused?.problem ?? stopped?.problem;
  if (!problem?.cause)
    return yield* refuse("Nothing changed: no problem of this queue needs a repair now.");
  if (
    !(yield* (yield* SessionFamilyStorage).state()).spawnedSessions.some(
      (item) => item.sessionId === sessionId && item.projectPath === decider.projectPath,
    )
  )
    return yield* refuse(
      `Nothing changed: ${sessionId} is not a session that was started for work in this project.`,
    );
  const { cause, checkId, otherCheckIds = [], summary } = problem;
  const batch = known.batches.find((item) =>
    paused ? item.id === paused.batchId : item.repository === repository,
  );
  const runs = [checkId, ...otherCheckIds].flatMap(
    (id) => batch?.checks.find((item) => item.id === id) ?? [],
  );
  const targetRepair = cause === "target" || (decider.by === "manager" && repairTarget);
  const worker: MergeQueueWorker = {
    sessionId,
    projectPath: decider.projectPath,
    role: targetRepair ? "repair-target" : "repair-batch",
    task: repairTask(
      targetRepair ? (batch?.targetBranch ?? "the target branch") : "the merge check",
      runs.map((run) => ({ command: failedCommand(run), failedTests: run.failedTests })),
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
