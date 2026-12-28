import {
  Cause,
  Clock,
  DateTime,
  Effect,
  FiberMap,
  Option,
  Schedule,
  Struct,
  SubscriptionRef,
} from "effect";
import {
  autoMergeOutcomeLabel,
  type AutoMergeRequest,
  type MergeQueue,
} from "../../contracts/worktrees/auto-merge";
import { isDirectProjectChatDelegation } from "../../contracts/worktrees/auto-merge-delegation";
import { squashOntoMergeBase } from "../../contracts/worktrees/worktree-merge-data";
import type { MergeBatchResult } from "../../contracts/worktrees/merge-manager";
import type {
  MergePublication,
  MergeStarter,
  WorktreeRecord,
} from "../../contracts/worktrees/managed-worktree-data";
import { recordActivity } from "../../services/storage/ActivityHistory";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import {
  ManagedWorktrees,
  type BranchReplay,
  type MergeAuthorization,
  type MergeCheckResult,
} from "../../services/worktrees/ManagedWorktrees";
import { WorktreeLandingAgent } from "../../services/worktrees/WorktreeLandingAgent";
import {
  WorktreeLandingCoordinator,
  type BatchStarter,
  type MergeBatchState,
} from "../../services/worktrees/WorktreeLandingCoordinator";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { inspectReadyHead, whileSwitchHeld } from "./autoMergeReadiness";
import {
  announceMerged,
  finish,
  operationIdOf,
  receiptIn,
  settleMerged,
  workIn,
} from "./autoMergeSettlement";
import * as mergeBatchResults from "./mergeBatchResults";
import { managerProblem } from "./mergeManagerStatus";
import { mayStartWith, mergeCheckOf } from "./mergeQueuePolicy";
import { createCheckout } from "./worktreeCreation";
import * as worktreeLifecycle from "./worktreeLifecycle";

const replacedByNewReadiness = "Replaced by new readiness";
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface Member {
  readonly request: AutoMergeRequest;
  readonly record: WorktreeRecord;
  readonly projectPath: string;
  readonly check: NonNullable<ReturnType<typeof mergeCheckOf>>;
  /** When its own project's timer would start a batch. */
  readonly dueAt: number;
  /** The session that decides about this project's work instead of the timer. */
  readonly managerSessionId: string | undefined;
}
type Standing =
  | { readonly status: "eligible"; readonly member: Member }
  /** Keeps its place, and no batch takes it for now. */
  | { readonly status: "held"; readonly reason: string; readonly paused?: true }
  | { readonly status: "gone"; readonly reason: string };

/** Whether a batch may take or keep a queued declaration at this moment. */
export const standingOf = Effect.fn("MergeQueue.standingOf")(function* (
  request: AutoMergeRequest,
): Effect.fn.Return<
  Standing,
  Effect.Error<ReturnType<typeof workIn>> | { readonly message: string },
  | ApplicationState
  | ManagedWorktrees
  | SessionFamilyStorage
  | WorktreeLandingCoordinator
  | Effect.Services<ReturnType<typeof workIn>>
> {
  const project = (yield* ApplicationState)
    .snapshot()
    .projects.find((item) => item.path === request.projectPath);
  const record = (yield* (yield* ManagedWorktrees).records()).find(
    (item) => item.worktreePath === request.workspacePath,
  );
  if (
    !project ||
    record?.projectPath !== project.path ||
    record.state === "resolved" ||
    record.state === "missing" ||
    record.state === "discarded"
  )
    return { status: "gone", reason: "Owning project is unavailable; fresh readiness required" };
  if (project.settings?.worktreeLanding === "pull-request")
    return {
      status: "gone",
      reason: "This project merges outside Cake; auto-merge is unavailable.",
    };
  const document = yield* (yield* SessionFamilyStorage).state();
  if (!isDirectProjectChatDelegation(document, request, projectChatSessionId(project.path)))
    return {
      status: "gone",
      reason: "Manual landing only: not directly delegated by this project’s Project Chat",
    };
  const state = yield* SubscriptionRef.get((yield* WorktreeLandingCoordinator).state);
  if (
    !project.autoMergeEnabled ||
    !state.autoMergeProjects?.some((item) => item.projectPath === project.path && item.enabled)
  )
    return { status: "held", reason: "Auto-merge is off", paused: true };
  const check = mergeCheckOf(project);
  if (!check) return { status: "held", reason: "The project has no check command" };
  const operation = state.operations.get(request.workspacePath);
  if (operation && !["landed", "complete", "failed"].includes(operation.phase))
    return { status: "held", reason: "Another merge of this session is unfinished" };
  if ((yield* workIn(request.workspacePath)) !== undefined)
    return { status: "held", reason: "Waiting for session to become idle" };
  const minutes = project.settings?.mergeBatchMinutes ?? 0;
  return {
    status: "eligible",
    member: {
      request,
      record,
      projectPath: project.path,
      check,
      dueAt: (request.queuedAt ?? 0) + minutes * 60_000,
      managerSessionId: project.mergeManagerSessionId,
    },
  };
});

export const isQueued = (request: AutoMergeRequest) =>
  request.queuedAt !== undefined && request.state === "ready" && request.readyToMerge;
const inJoinOrder = (requests: ReadonlyArray<AutoMergeRequest>) =>
  requests.filter(isQueued).sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0));

/** The queued sessions with these declarations that a batch may still merge, in join order. */
const eligibleAmong = Effect.fn("MergeQueue.eligibleAmong")(function* (
  ids: ReadonlySet<string>,
  starter: MergeStarter | undefined,
) {
  if (starter?.by === "manager") {
    const project = (yield* ApplicationState)
      .snapshot()
      .projects.find((item) => item.mergeManagerSessionId === starter.managerSessionId);
    if (!project || (yield* managerProblem(project.path, starter.managerSessionId))) return [];
  }
  const requests = (yield* (yield* SessionFamilyStorage).state()).autoMergeRequests ?? [];
  const members: Member[] = [];
  for (const request of inJoinOrder(requests)) {
    if (!ids.has(operationIdOf(request))) continue;
    const standing = yield* standingOf(request);
    if (standing.status === "eligible" && mayStartWith(starter, standing.member.managerSessionId))
      members.push(standing.member);
  }
  return members;
});
type Checked = MergePublication["members"][number];
const checkedOf = ({ request, check }: Member, landed: string): Checked => ({
  worktreePath: request.workspacePath,
  operationId: operationIdOf(request),
  sessionId: request.sessionId,
  source: request.commit,
  check: check.script,
  landed,
});
/** Whether a batch may still take all of these, with the command they are checked with. */
const stillEligible = (checked: ReadonlyArray<Checked>, starter: MergeStarter | undefined) => {
  const commands = new Map(checked.map((item) => [item.operationId, item.check]));
  return eligibleAmong(new Set(commands.keys()), starter).pipe(
    Effect.map(
      (members) =>
        members.filter(
          ({ request, check }) => commands.get(operationIdOf(request)) === check.script,
        ).length === commands.size,
    ),
  );
};
/**
 * Whether a result still counts for all of these. Someone can also commit or edit in a worktree by
 * hand, which no message announces. Eligibility comes last, because it is read from memory.
 */
const stillStands = Effect.fn("MergeQueue.stillStands")(function* (
  checked: ReadonlyArray<Checked>,
  starter: MergeStarter | undefined,
) {
  const sources = yield* Effect.forEach(
    checked,
    ({ worktreePath, source }) =>
      inspectReadyHead(worktreePath).pipe(
        Effect.map(({ problem, head }) => problem === undefined && head === source),
      ),
    { concurrency: "unbounded" },
  );
  return sources.every(Boolean) && (yield* stillEligible(checked, starter));
});
type QueueServices = Effect.Services<ReturnType<typeof stillStands>>;
const authorizationOf = Effect.fn("MergeQueue.authorizationOf")(function* (
  checked: ReadonlyArray<Checked>,
  starter: MergeStarter | undefined,
) {
  const services = yield* Effect.context<QueueServices>();
  const projectPaths = yield* projectPathsOf(checked);
  return {
    stands: stillStands(checked, starter).pipe(Effect.provideContext(services)),
    whileSwitchHeld: (transition) =>
      whileSwitchHeld(projectPaths, transition).pipe(Effect.provideContext(services)),
  } satisfies MergeAuthorization;
});
const projectPathsOf = Effect.fn("MergeQueue.projectPathsOf")(function* (
  checked: ReadonlyArray<Checked>,
) {
  return (yield* (yield* ManagedWorktrees).records())
    .filter((item) => checked.some((member) => member.worktreePath === item.worktreePath))
    .map((item) => item.projectPath);
});

export const updateBatch = Effect.fn("MergeQueue.updateBatch")(function* (
  repository: string,
  change: (state: MergeBatchState) => MergeBatchState,
) {
  yield* SubscriptionRef.update((yield* WorktreeLandingCoordinator).state, (state) => ({
    ...state,
    mergeBatches: new Map(state.mergeBatches).set(
      repository,
      change(state.mergeBatches?.get(repository) ?? {}),
    ),
  }));
});

const titlesOf = Effect.fn("MergeQueue.titlesOf")(function* (members: ReadonlyArray<Member>) {
  const { spawnedSessions } = yield* (yield* SessionFamilyStorage).state();
  return members
    .map(
      ({ request }) =>
        spawnedSessions.find((item) => item.sessionId === request.sessionId)?.title ??
        request.sessionId,
    )
    .join(", ");
});

/** Another turn would not help a session that declared the same commit again. */
export const cameBackUnchanged = Effect.fn("MergeQueue.cameBackUnchanged")(function* (
  request: AutoMergeRequest,
) {
  return (yield* (yield* SessionFamilyStorage).state()).autoMergeRequests?.some(
    (item) =>
      item.sessionId === request.sessionId &&
      item.commit === request.commit &&
      item.message === replacedByNewReadiness,
  );
});

/** Takes work out of the queue and lets its own session repair it. False if it just left. */
export const giveBack = Effect.fn("MergeQueue.giveBack")(function* (
  { request, record, projectPath }: Member,
  problem: string,
  evidence: string,
) {
  const storage = yield* SessionFamilyStorage;
  const agent = yield* WorktreeLandingAgent;
  const coordinator = yield* WorktreeLandingCoordinator;
  if (yield* cameBackUnchanged(request)) {
    yield* finish(
      request,
      "failed",
      `${problem} The session already got this work back and did not change it.\n\n${evidence}`,
      true,
    );
    return true;
  }
  const returned = { ...request, state: "landing" as const, readyToMerge: false };
  if (!(yield* storage.updateAutoMerge(request.id, "landing", problem, undefined, request, false)))
    return false;
  yield* Effect.logInfo("Merge queue returned a session", {
    sessionId: request.sessionId,
    commit: request.commit,
    problem,
  });
  const repair = Effect.gen(function* () {
    yield* agent.promptAndWait({
      sessionId: request.sessionId,
      text: `${problem} Nothing of it was merged, and the other sessions in the merge queue go on without it.\n\n${evidence}\n\nRebase onto the current ${record.baseBranch} with worktrees.rebase, fix this, commit, and call worktrees.reportReadiness {readyToMerge: true, taskCompleted: true}. The work then joins the merge queue again. Do not merge, resolve sessions, push, or change Auto-merge. If you cannot fix it, say why and do not report readiness.`,
    });
    yield* workIn(request.workspacePath).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("1 second"),
        while: (work) => work === "background",
      }),
    );
    const requests = (yield* storage.state()).autoMergeRequests ?? [];
    const position = requests.findIndex((item) => item.id === request.id);
    const declaredAgain = requests
      .slice(position + 1)
      .some((item) => item.sessionId === request.sessionId && item.readyToMerge);
    if (declaredAgain)
      yield* storage.updateAutoMerge(
        request.id,
        "canceled",
        replacedByNewReadiness,
        undefined,
        returned,
      );
    else
      yield* finish(
        returned,
        "failed",
        `${problem} The session got it back and ended without new readiness.`,
      );
  }).pipe(
    Effect.catch((error) =>
      finish(
        returned,
        "failed",
        `${problem} It could not go back to its session: ${error.message}`,
      ),
    ),
    Effect.tapCause((cause) =>
      Effect.logError("Returning work from the merge queue failed", {
        projectPath,
        cause: Cause.pretty(cause),
      }),
    ),
  );
  yield* FiberMap.run(coordinator.fibers, returnKey(request), repair);
  return true;
});
const returnKey = (request: AutoMergeRequest) => `merge-return:${operationIdOf(request)}`;

/** The same quiet line in Project Chat as after a failed automatic landing, so it can repair. */
const tellProjectChats = Effect.fn("MergeQueue.tellProjectChats")(function* (
  members: ReadonlyArray<Member>,
  commit: string,
  message: string,
) {
  const storage = yield* SessionFamilyStorage;
  const reportedAt = DateTime.formatIso(yield* DateTime.now);
  for (const projectPath of new Set(members.map((member) => member.projectPath))) {
    const coordinatorSessionId = projectChatSessionId(projectPath);
    const autoMergeOutcome = {
      targetBranch: members[0]?.record.baseBranch ?? "unknown",
      merged: false,
      resolutionSucceeded: false,
      message,
    };
    yield* storage.addDigest({
      id: `merge-queue:${commit}:${coordinatorSessionId}`,
      coordinatorSessionId,
      sessionId: coordinatorSessionId,
      title: "Merge queue",
      status: "blocked",
      summary: autoMergeOutcomeLabel(autoMergeOutcome),
      autoMergeOutcome,
      reportedAt,
      userInputOnly: true,
    });
  }
});

type Problem = NonNullable<MergeQueue["problem"]>;

/**
 * Merges the sessions of one batch, and returns why it stopped if it did. Sessions can leave at
 * any moment and the target can move, so every round starts from what is there now. Only a round
 * whose exact last commit passed the check reaches the target.
 */
const mergeBatch = Effect.fn("MergeQueue.mergeBatch")(function* (
  repository: string,
  requestIds: ReadonlySet<string>,
  starter: BatchStarter,
) {
  const worktrees = yield* ManagedWorktrees;
  const application = yield* ApplicationState;
  let ids = requestIds;
  const checkouts = new Map<string, string>();
  const replays = new Map<string, BranchReplay>();
  const passed = new Set<string>();
  const running = (activity: NonNullable<MergeQueue["activity"]>, blocked?: Problem) =>
    updateBatch(repository, (state) => ({
      ...state,
      running: { requestIds: ids, activity, ...(blocked ? { blocked } : null) },
    }));
  /** A merge manager decides about blamed work itself; it only leaves the batch. */
  const blame = Effect.fn("MergeQueue.blame")(function* (
    member: Member,
    problem: string,
    evidence: string,
  ) {
    if (starter.by !== "manager") {
      yield* giveBack(member, problem, evidence);
      return;
    }
    const operationId = operationIdOf(member.request);
    ids = new Set([...ids].filter((id) => id !== operationId));
    yield* updateBatch(repository, (state) => ({
      ...state,
      findings: new Map(state.findings).set(operationId, { problem, evidence }),
    }));
  });
  /** Each project checks in its own checkout, where its setup command ran. */
  const checkoutFor = Effect.fn("MergeQueue.checkoutFor")(function* ({
    projectPath,
    record: { baseBranch },
  }: Member) {
    const key = `${baseBranch}\0${projectPath}`;
    const existing = checkouts.get(key);
    if (existing) return existing;
    const settings = application
      .snapshot()
      .projects.find((item) => item.path === projectPath)?.settings;
    const { worktreePath } = yield* createCheckout(
      projectPath,
      undefined,
      "merge-queue",
      settings,
      false,
      baseBranch,
    );
    checkouts.set(key, worktreePath);
    return worktreePath;
  });
  const replay = Effect.fn("MergeQueue.replay")(function* (member: Member, onto: string) {
    const key = `${operationIdOf(member.request)}\0${onto}`;
    const known = replays.get(key);
    if (known) return known;
    const result = yield* worktrees.replayInBatch(
      yield* checkoutFor(member),
      { worktreePath: member.record.worktreePath, commit: member.request.commit },
      onto,
    );
    replays.set(key, result);
    return result;
  });
  const check = Effect.fn("MergeQueue.check")(function* (
    member: Member,
    commit: string,
    activity: "checking" | "searching",
  ) {
    const key = `${member.projectPath}\0${member.check.script}\0${commit}`;
    if (passed.has(key)) return { passed: true } satisfies MergeCheckResult;
    yield* running(activity);
    const result = yield* worktrees.checkBatch(yield* checkoutFor(member), commit, member.check);
    if (result.passed) passed.add(key);
    yield* Effect.logInfo("Merge queue check", {
      projectPath: member.projectPath,
      commit,
      result: result.passed ? "passed" : result.reason,
    });
    return result;
  });
  const unfinished = (result: Extract<MergeCheckResult, { passed: false }>): Problem => ({
    summary: result.reason === "timeout" ? "Check ran out of time" : "Check could not start",
    detail: `${result.message}\n\nNothing was merged.`,
  });

  /** Checks a combined line of branches. Returns whose branch is to blame, or why nobody is. */
  const verdict = Effect.fn("MergeQueue.verdict")(function* (
    line: ReadonlyArray<{ readonly member: Member; readonly tip: string }>,
    target: string,
  ) {
    const candidate = line.at(-1)?.tip ?? target;
    if (candidate === target) return { passed: true } as const;
    const perProject = new Map(line.map(({ member }) => [member.projectPath, member]));
    for (const member of perProject.values()) {
      const combined = yield* check(member, candidate, "checking");
      if (combined.passed) continue;
      if (combined.reason !== "exit")
        return { passed: false, problem: unfinished(combined) } as const;
      const alone = yield* check(member, target, "searching");
      if (!alone.passed) {
        if (alone.reason !== "exit") return { passed: false, problem: unfinished(alone) } as const;
        const branch = member.record.baseBranch;
        const detail = `The check fails on ${branch} alone, at ${target.slice(0, 12)}. Nothing was merged and no session is to blame. Repair ${branch}, then start the merge queue again.\n\n${alone.message}`;
        return {
          passed: false,
          broken: true,
          problem: { summary: `Check fails on ${branch}`, detail },
        } as const;
      }
      // Everything up to `good` passes, everything up to `bad` fails.
      let good = -1;
      let bad = line.length - 1;
      let failure = combined.message;
      while (bad - good > 1) {
        const middle = Math.floor((good + bad) / 2);
        const result = yield* check(member, line[middle]?.tip ?? target, "searching");
        if (result.passed) good = middle;
        else if (result.reason !== "exit")
          return { passed: false, problem: unfinished(result) } as const;
        else {
          bad = middle;
          failure = result.message;
        }
      }
      return { passed: false, blamed: bad, failure } as const;
    }
    return { passed: true } as const;
  });

  while (true) {
    const members = yield* eligibleAmong(ids, starter);
    const first = members[0];
    if (!first) return undefined;
    const blocked = (yield* SubscriptionRef.get(
      (yield* WorktreeLandingCoordinator).state,
    )).mergeBatches?.get(repository)?.running?.blocked;
    if (!blocked) yield* running("combining");
    const { baseBranch } = first.record;
    const checkout = yield* checkoutFor(first);
    const target = yield* worktrees.batchTarget(checkout);
    /**
     * Acts on a conflict or a failed check, unless it no longer counts: the target moved, or a
     * session, its source, its command or Auto-merge changed. Then the round starts over.
     */
    const conclude = <E, R>(about: ReadonlyArray<Checked>, act: Effect.Effect<void, E, R>) =>
      whileSwitchHeld(
        members.map((member) => member.projectPath),
        Effect.gen(function* () {
          if ((yield* worktrees.batchTarget(checkout)).commit !== target.commit) return false;
          if (!(yield* stillStands(about, starter))) return false;
          yield* act;
          return true;
        }),
      );
    const line: Array<{ readonly member: Member; readonly tip: string }> = [];
    const returned: Array<Parameters<typeof giveBack>> = [];
    let onto = target.commit;
    for (const member of members) {
      const { request } = member;
      if (member.record.baseBranch !== baseBranch) continue;
      const source = yield* inspectReadyHead(request.workspacePath);
      if (source.problem !== undefined || source.head !== request.commit) {
        yield* finish(
          request,
          "failed",
          source.problem ??
            `Readiness was declared for ${request.commit}, but HEAD is now ${source.head}.`,
          true,
        );
        continue;
      }
      let replayed = yield* replay(member, onto);
      if (replayed.tip === undefined && onto !== target.commit) {
        // In conflict only with branches that joined earlier: they merge first, and then it
        // meets the same conflict on the target, where its session can reproduce it.
        const alone = yield* replay(member, target.commit);
        if (alone.tip !== undefined) continue;
        replayed = alone;
      }
      if (replayed.tip === undefined) {
        const files = replayed.conflicts?.join(", ");
        returned.push([
          member,
          replayed.conflicts
            ? `This work conflicts with ${baseBranch}${files && ` in ${files}`}.`
            : "Some changes of this work are only in a merge commit, and Cake merges without merge commits.",
          `Cake replayed ${request.commit.slice(0, 12)} onto ${baseBranch} at ${target.commit.slice(0, 12)}.${replayed.conflicts ? "" : `\n\nFirst put the work into one ordinary commit, which keeps those changes:\n${squashOntoMergeBase(baseBranch)}`}`,
        ]);
        continue;
      }
      line.push({ member, tip: replayed.tip });
      onto = replayed.tip;
    }
    if (returned.length) {
      const concluded = yield* conclude(
        returned.map(([member]) => checkedOf(member, target.commit)),
        Effect.forEach(returned, (input) => blame(...input), { discard: true }),
      );
      if (!concluded) continue;
    }
    if (!line.length) continue;
    const checked = line.map(({ member, tip }) => checkedOf(member, tip));
    // A batch that lost a session or its command must not finish its check. Stopping it ends its
    // processes.
    const left = stillEligible(checked, starter).pipe(
      Effect.repeat({ schedule: Schedule.spaced("1 second"), while: (unchanged) => unchanged }),
      Effect.as(undefined),
    );
    const result = yield* Effect.raceFirst(verdict(line, target.commit), left);
    if (!result) continue;
    if (!result.passed) {
      if (result.problem) {
        const { problem } = result;
        const tell = result.broken
          ? tellProjectChats(
              line.map((item) => item.member),
              target.commit,
              problem.detail,
            )
          : Effect.void;
        if (yield* conclude(checked, tell)) return problem;
        continue;
      }
      const blamed = line[result.blamed];
      if (!blamed) continue;
      const earlier = line.slice(0, result.blamed).map((item) => item.member);
      const repair = blame(
        blamed.member,
        "The merge check fails with this work.",
        `The check passes on ${baseBranch} at ${target.commit.slice(0, 12)}${
          earlier.length
            ? ` with the sessions that joined earlier (${yield* titlesOf(earlier)}), which merge first`
            : ""
        }. It fails when ${blamed.member.request.commit.slice(0, 12)} is added.\nCommand: ${blamed.member.check.script}\n\n${result.failure}`,
      );
      yield* conclude(checked, repair);
      continue;
    }
    if (!blocked) yield* running("merging");
    const published = yield* worktrees.publishBatch(
      checkout,
      {
        from: target.commit,
        commit: onto,
        startedBy:
          starter.by === "manager"
            ? { by: "manager", managerSessionId: starter.managerSessionId }
            : starter,
        members: checked,
      },
      yield* authorizationOf(checked, starter),
    );
    yield* Effect.logInfo("Merge queue publication", {
      repository,
      from: target.commit,
      commit: onto,
      sessionIds: line.map(({ member }) => member.request.sessionId),
      ...published,
    });
    if (published.outcome === "blocked") {
      yield* running("merging", { summary: published.summary, detail: published.detail });
      yield* Effect.sleep("5 seconds");
      continue;
    }
    // The next pass recovers it, before anything else.
    if (published.outcome === "unconfirmed") return undefined;
    yield* running("merging");
    if (published.outcome === "landed")
      for (const { member } of line) {
        yield* settleMerged(member.request);
        yield* announceMerged(member.request, member.projectPath);
      }
  }
});

const discardCheckouts = Effect.fn("MergeQueue.discardCheckouts")(function* (repository: string) {
  const worktrees = yield* ManagedWorktrees;
  for (const { worktreePath, projectPath } of yield* batchRecordsOf(repository))
    yield* worktrees.discardBatch(
      worktreePath,
      (yield* worktreeLifecycle.forProject(projectPath)).lifecycle,
    );
});

export const repositoryOf = Effect.fn("MergeQueue.repositoryOf")(function* (projectPath: string) {
  // Without a readable repository, the project is a queue of its own and shows the error.
  return yield* (yield* ManagedWorktrees)
    .repositoryIdentity(projectPath)
    .pipe(Effect.orElseSucceed(() => projectPath));
});
const workerKey = (repository: string) => `merge-queue:${repository}`;
/** Whether the queue is at work in this declaration's repository, and may be settling it. */
export const isWorkingOn = Effect.fn("MergeQueue.isWorkingOn")(function* (
  request: AutoMergeRequest,
) {
  return yield* FiberMap.has(
    (yield* WorktreeLandingCoordinator).fibers,
    workerKey(yield* repositoryOf(request.projectPath ?? request.workspacePath)),
  );
});
const batchRecordsOf = Effect.fn("MergeQueue.batchRecordsOf")(function* (repository: string) {
  const records = (yield* (yield* ManagedWorktrees).records()).filter((item) => item.mergeBatch);
  return yield* Effect.filter(records, (record) =>
    repositoryOf(record.projectPath).pipe(Effect.map((identity) => identity === repository)),
  );
});

/**
 * An app that quit or crashed during a batch leaves its checkout, and maybe a half-made merge. So
 * does a merge whose end could not be saved.
 */
const recoverLeftovers = Effect.fn("MergeQueue.recoverLeftovers")(function* (repository: string) {
  const worktrees = yield* ManagedWorktrees;
  for (const { worktreePath, mergeBatch: batch } of yield* batchRecordsOf(repository)) {
    if (!batch?.publishing) continue;
    const { members, startedBy } = batch.publishing;
    const recovered = yield* worktrees
      .recoverBatch(worktreePath, yield* authorizationOf(members, startedBy))
      .pipe(Effect.result);
    if (recovered._tag === "Failure") {
      const detail = `Cake could neither finish nor take back a merge that was interrupted. It keeps trying, and nothing else merges before.\n\n${recovered.failure.message}`;
      const known = (yield* SubscriptionRef.get(
        (yield* WorktreeLandingCoordinator).state,
      )).mergeBatches?.get(repository)?.unfinished?.problem.detail;
      if (known === detail) return;
      yield* Effect.logWarning("Merge queue recovery failed", { repository, detail });
      const projectPaths = yield* projectPathsOf(members);
      return yield* updateBatch(repository, (state) => ({
        ...state,
        unfinished: { projectPaths, problem: { summary: "Unfinished merge", detail } },
      }));
    }
    yield* updateBatch(repository, (state) => ({ ...state, unfinished: undefined }));
  }
  yield* discardCheckouts(repository);
});

const runBatch = Effect.fn("MergeQueue.runBatch")(function* (
  repository: string,
  members: ReadonlyArray<Member>,
  starter: BatchStarter,
) {
  const ids = new Set(members.map((member) => operationIdOf(member.request)));
  yield* updateBatch(repository, (state) => ({
    // "Start now" and a manager's choice can both come in while another batch starts.
    ...(state.startNow && starter.by === "manager" ? { startNow: true } : null),
    ...(state.selected && state.selected !== starter ? { selected: state.selected } : null),
    ...(state.results ? { results: state.results } : null),
    findings: new Map([...(state.findings ?? [])].filter(([id]) => !ids.has(id))),
    running: { requestIds: ids, activity: "combining" },
  }));
  yield* Effect.logInfo("Merge queue batch started", {
    repository,
    starter: starter.by === "manager" ? starter.managerSessionId : starter.by,
    sessionIds: members.map((member) => member.request.sessionId),
  });
  const problem = yield* mergeBatch(repository, ids, starter).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logError("Merge queue batch failed", Cause.pretty(cause)).pipe(
            Effect.as({
              summary: "Batch stopped",
              detail: `Cake could not finish this batch. ${messageOf(Cause.squash(cause))}`,
            }),
          ),
    ),
  );
  // After an interruption the next start removes the checkouts.
  yield* discardCheckouts(repository);
  if (problem)
    yield* recordActivity({
      id: `merge-queue:${crypto.randomUUID()}`,
      kind: "automation",
      title: "Merge queue",
      trigger: "Finished sessions",
      outcome: "Failed",
      detail: problem.detail,
      projectPath: members[0]?.projectPath ?? repository,
    });
  let result: MergeBatchResult | undefined;
  if (starter.by === "manager") {
    const unconfirmed = (yield* batchRecordsOf(repository)).some(
      (record) => record.mergeBatch?.publishing,
    );
    result = yield* mergeBatchResults.resultOf(
      repository,
      starter,
      problem?.detail ??
        (unconfirmed
          ? "Cake could not confirm the last merge yet. It finishes that merge or takes it back before anything else merges. Look at worktrees.mergeQueue later."
          : undefined),
    );
  }
  yield* updateBatch(repository, (state) => ({
    ...Struct.pick(state, ["startNow", "selected", "findings", "results"]),
    ...(problem ? { stopped: { requestIds: ids, problem } } : null),
    ...(result && starter.by === "manager"
      ? { results: new Map(state.results).set(starter.projectPath, result) }
      : null),
  }));
  // Last, so that the manager can start the next batch as soon as it reads this.
  if (result && starter.by === "manager") yield* mergeBatchResults.report(starter, result);
});

/** One look at every queue: does the next thing in each repository, and shows how it stands. */
export const runPass = Effect.fn("MergeQueue.runPass")(function* () {
  const storage = yield* SessionFamilyStorage;
  const coordinator = yield* WorktreeLandingCoordinator;
  const application = yield* ApplicationState;
  const records = yield* (yield* ManagedWorktrees).records();
  const requests = ((yield* storage.state()).autoMergeRequests ?? []).filter(
    (item) => item.queuedAt !== undefined,
  );
  const repositories = new Map<string, AutoMergeRequest[]>();
  for (const { projectPath } of records.filter((record) => record.mergeBatch))
    repositories.set(yield* repositoryOf(projectPath), []);
  for (const request of requests) {
    if (request.state === "landing") {
      // Its repair turn does not survive a restart.
      if (!(yield* FiberMap.has(coordinator.fibers, returnKey(request))))
        yield* finish(
          request,
          "failed",
          `${request.message ?? "The merge queue gave this work back."} Cake restarted before its session finished with it.`,
        );
    } else if (isQueued(request)) {
      const repository = yield* repositoryOf(request.projectPath ?? request.workspacePath);
      repositories.set(repository, [...(repositories.get(repository) ?? []), request]);
    }
  }
  // A manager's choice is answered even if everything in it left the queue meanwhile.
  for (const [repository, { selected }] of (yield* SubscriptionRef.get(coordinator.state))
    .mergeBatches ?? [])
    if (selected && !repositories.has(repository)) repositories.set(repository, []);
  const now = yield* Clock.currentTimeMillis;
  const queues: MergeQueue[] = [];
  for (const [repository, unordered] of repositories) {
    const key = workerKey(repository);
    const batch = (yield* SubscriptionRef.get(coordinator.state)).mergeBatches?.get(repository);
    const active = yield* FiberMap.has(coordinator.fibers, key);
    const queued = inJoinOrder(unordered);
    const merged: AutoMergeRequest[] = [];
    const waiting: Member[] = [];
    let held: string | undefined;
    const shown: AutoMergeRequest[] = [];
    for (const request of queued) {
      const inBatch = active && batch?.running?.requestIds.has(operationIdOf(request)) === true;
      const record = records.find((item) => item.worktreePath === request.workspacePath);
      if (receiptIn(record, request)) {
        merged.push(request);
        if (inBatch) shown.push(request);
        continue;
      }
      const standing = yield* standingOf(request);
      if (standing.status === "gone") {
        yield* finish(request, "canceled", standing.reason, true);
        continue;
      }
      shown.push(request);
      if (standing.status === "held") {
        // The user paused it, so that is no problem to report.
        if (!standing.paused) held ??= standing.reason;
      } else if (!inBatch) waiting.push(standing.member);
      yield* storage.updateAutoMerge(
        request.id,
        "ready",
        standing.status === "held" ? standing.reason : "Waiting in the merge queue",
        undefined,
        request,
      );
    }
    const unmanaged = waiting.filter((member) =>
      mayStartWith({ by: "timer" }, member.managerSessionId),
    );
    const timers = unmanaged
      .filter((member) => !batch?.stopped?.requestIds.has(operationIdOf(member.request)))
      .map((member) => member.dueAt);
    const startsAt = timers.length ? Math.min(...timers) : undefined;
    if (!active) {
      const work = (yield* batchRecordsOf(repository)).length
        ? recoverLeftovers(repository)
        : merged.length
          ? Effect.forEach(merged, settleMerged, { discard: true })
          : batch?.selected
            ? runBatch(
                repository,
                waiting.filter(({ request }) =>
                  batch.selected?.requestIds.has(operationIdOf(request)),
                ),
                batch.selected,
              )
            : waiting.length && batch?.startNow
              ? runBatch(repository, waiting, { by: "user" })
              : startsAt !== undefined && startsAt <= now
                ? runBatch(repository, unmanaged, { by: "timer" })
                : undefined;
      if (work)
        yield* FiberMap.run(
          coordinator.fibers,
          key,
          work.pipe(
            Effect.tapCause((cause) =>
              Effect.logError("Merge queue worker failed", {
                repository,
                cause: Cause.pretty(cause),
              }),
            ),
          ),
        );
      else if (batch?.startNow && !waiting.length)
        yield* updateBatch(repository, (state) => ({ ...state, startNow: false }));
    }
    const unfinished = batch?.unfinished;
    const managers: Array<NonNullable<MergeQueue["managers"]>[number]> = [];
    for (const { path, mergeManagerSessionId: sessionId } of application.snapshot().projects) {
      if (!sessionId || !shown.some((item) => item.projectPath === path)) continue;
      const managerIssue = yield* managerProblem(path, sessionId);
      managers.push({
        projectPath: path,
        sessionId,
        ...(managerIssue ? { problem: managerIssue } : null),
      });
    }
    if (!shown.length && !unfinished) continue;
    const stopped = shown.some((item) => batch?.stopped?.requestIds.has(operationIdOf(item)))
      ? batch?.stopped?.problem
      : undefined;
    const problem =
      unfinished?.problem ??
      (active ? batch?.running?.blocked : stopped) ??
      (held && !active && !waiting.length ? { summary: held, detail: `${held}.` } : undefined);
    queues.push({
      projectPaths: [
        ...new Set([
          ...shown.flatMap((item) => item.projectPath ?? []),
          ...(unfinished?.projectPaths ?? []),
        ]),
      ],
      sessions: shown.map((item) => ({
        sessionId: item.sessionId,
        inBatch: active && batch?.running?.requestIds.has(operationIdOf(item)) === true,
      })),
      ...(startsAt === undefined ? null : { startsAt }),
      ...(managers.length ? { managers } : null),
      ...(active && batch?.running ? { activity: batch.running.activity } : null),
      ...(problem ? { problem } : null),
    });
  }
  yield* SubscriptionRef.updateSome(coordinator.state, (state) =>
    JSON.stringify(state.mergeQueues ?? []) === JSON.stringify(queues)
      ? Option.none()
      : Option.some({ ...state, mergeQueues: queues }),
  );
});

/** "Start now": the next batch of the project's repository does not wait for its timer. */
export const startNow = Effect.fn("MergeQueue.startNow")(function* (projectPath: string) {
  yield* updateBatch(yield* repositoryOf(projectPath), (state) => ({ ...state, startNow: true }));
});
