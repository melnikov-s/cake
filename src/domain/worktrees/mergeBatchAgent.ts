import { Clock, Effect, FiberMap, Option, SubscriptionRef } from "effect";
import type { TurnStop } from "../../contracts/conversations/turn-stop";
import type { MergeQueueProblem } from "../../contracts/worktrees/merge-queue-history";
import { WorktreeLandingError } from "../../contracts/worktrees/worktree-landing-data";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { MergeQueueStorage } from "../../services/storage/MergeQueueStorage";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import {
  WorktreeLandingAgent,
  type TurnOutcome,
  type WorktreeLandingAgentError,
} from "../../services/worktrees/WorktreeLandingAgent";
import { WorktreeLandingCompletion } from "../../services/worktrees/WorktreeLandingCompletion";
import {
  WorktreeLandingCoordinator,
  type BatchAgent,
  type BatchAgentDecision,
  type WorktreeLandingCoordinatorState,
} from "../../services/worktrees/WorktreeLandingCoordinator";
import * as history from "./mergeBatchHistory";
import { batchOf, updateBatch } from "./mergeBatchState";
import { managerProblem } from "./mergeManagerStatus";
import { workIn } from "./workingDirectoryWork";

type NextDecision = Exclude<BatchAgentDecision, { kind: "stop" }>;
export type Handover = Pick<
  BatchAgent,
  "projectPath" | "task" | "checkId" | "target" | "combined" | "requestIds" | "checked"
> & { readonly title: string; readonly text: string };

/** Looks without a turn, a background job or a decision before Cake stops waiting. */
const QUIET_LOOKS = 2;

const resolveSession = Effect.fn("MergeBatchAgent.resolveSession")(function* (
  workingDirectory: string,
) {
  const { failures } = yield* (yield* WorktreeLandingCompletion).resolveWorkingDirectory(
    workingDirectory,
  );
  if (failures.length)
    return yield* new WorktreeLandingError({
      operation: "resolveWorkingDirectory",
      message: failures.map(({ message }) => message).join("; "),
    });
});

/**
 * Resolves the agents of batches that are over, however they ended. It goes by the history, so it
 * also finds a batch that an earlier run of Cake began and none goes on with. A last turn may end.
 */
export const closeEndedAgents = Effect.fn("MergeBatchAgent.closeEndedAgents")(function* () {
  const { batches } = yield* SubscriptionRef.get((yield* MergeQueueStorage).state);
  const open = batches.flatMap(({ id, endedAt, agent }) =>
    agent && !agent.closed && endedAt !== undefined ? [{ batchId: id, agent }] : [],
  );
  if (!open.length) return;
  const { fibers } = yield* WorktreeLandingCoordinator;
  const { projects } = (yield* ApplicationState).snapshot();
  const records = yield* (yield* ManagedWorktrees).records();
  for (const { batchId, agent } of open) {
    const { sessionId, worktreePath } = agent;
    const key = `merge-agent:${sessionId}`;
    const record = records.find((item) => item.worktreePath === worktreePath);
    if (
      // Cake lists no sessions of a project that the user removed.
      !projects.some((project) => project.path === record?.projectPath) ||
      (yield* FiberMap.has(fibers, key)) ||
      (yield* workIn(worktreePath)) === "turn"
    )
      continue;
    yield* FiberMap.run(
      fibers,
      key,
      resolveSession(worktreePath).pipe(
        Effect.andThen(history.recordAgent(batchId, { ...agent, closed: true })),
        Effect.catch(({ message }) =>
          Effect.logWarning("Merge batch agent was not resolved", { sessionId, message }).pipe(
            // The next pass tries again.
            Effect.andThen(Effect.sleep("1 minute")),
          ),
        ),
      ),
    );
  }
});

/**
 * The one session that decides about a batch whose check failed. It only decides: the batch keeps
 * combining, checking and publishing. Once a turn of it fails or is stopped, `problem` stays set,
 * and the batch merges nothing any more.
 */
export const makeBatchAgent = Effect.fn("MergeBatchAgent.make")(function* (
  repository: string,
  batchId: string,
) {
  const sessions = yield* WorktreeLandingAgent;
  const coordinator = yield* WorktreeLandingCoordinator;
  const { state } = coordinator;
  let session:
    | Pick<BatchAgent, "sessionId" | "workingDirectory" | "projectPath" | "since">
    | undefined;
  /** `beforeTurn` sets it where TypeScript does not see that. */
  const begunSession = () => session;
  let openTurns = 0;
  let ended: MergeQueueProblem | undefined;

  const endWith = (summary: string, detail: string) => {
    ended ??= { summary, detail, cause: "batch" };
  };
  const follow = Effect.fn("MergeBatchAgent.follow")(function* <R>(
    outcome: Effect.Effect<TurnOutcome, WorktreeLandingAgentError, R>,
  ) {
    openTurns += 1;
    yield* outcome.pipe(
      Effect.match({
        onFailure: ({ message }) =>
          endWith("The agent failed", `Cake could not reach the agent of this batch: ${message}`),
        onSuccess: (outcome) => {
          if (outcome === "failed")
            endWith("The agent failed", "The turn of this batch's agent ended with an error.");
          else if (outcome === "aborted")
            endWith("The agent was stopped", "Somebody stopped the agent of this batch.");
          else if (outcome === undefined)
            endWith("The agent failed", "Cake cannot tell how the agent's turn ended.");
        },
      }),
      Effect.ensuring(Effect.sync(() => void (openTurns -= 1))),
      Effect.forkChild,
    );
  });
  const publish = (agent: BatchAgent) =>
    updateBatch(repository, (batch) =>
      batch.running?.batchId === batchId
        ? { ...batch, running: { ...batch.running, activity: "repairing", agent } }
        : batch,
    );
  const current = batchOf(repository).pipe(Effect.map((batch) => batch?.running?.agent));

  /** Why the batch cannot rely on its agent any more. */
  const problem = Effect.gen(function* () {
    if (ended || !session) return ended;
    const decision = (yield* current)?.decision;
    if (decision?.kind === "stop") {
      endWith("The agent stopped the batch", decision.reason);
      return ended;
    }
    const gone = yield* managerProblem(session.projectPath, session.sessionId);
    if (gone) endWith("The agent is gone", `The agent of this batch cannot go on: ${gone}.`);
    return ended;
  });

  /** Gives it the batch, and from the second time on what happened since. */
  const ask = Effect.fn("MergeBatchAgent.ask")(function* ({ title, text, ...about }: Handover) {
    if (session) {
      yield* publish({ ...about, ...session, deciding: true });
      yield* follow(sessions.promptAndWait({ sessionId: session.sessionId, text }));
      return;
    }
    yield* updateBatch(repository, (batch) =>
      batch.running ? { ...batch, running: { ...batch.running, activity: "repairing" } } : batch,
    );
    const services =
      yield* Effect.context<Effect.Services<ReturnType<typeof history.recordAgent>>>();
    const started = yield* sessions
      .startSession({
        projectPath: about.projectPath,
        title,
        text,
        beforeTurn: ({ sessionId, workingDirectory }) =>
          Effect.gen(function* () {
            const since = yield* Clock.currentTimeMillis;
            session = { sessionId, workingDirectory, projectPath: about.projectPath, since };
            yield* history.recordAgent(batchId, {
              sessionId,
              worktreePath: workingDirectory,
              startedAt: since,
            });
            yield* publish({ ...about, ...session, deciding: true });
          }).pipe(
            Effect.provideContext(services),
            Effect.provideService(WorktreeLandingCoordinator, coordinator),
          ),
      })
      .pipe(Effect.result);
    if (started._tag === "Failure") {
      // It can exist already, and the history forgets it.
      const begun = begunSession();
      if (begun)
        yield* resolveSession(begun.workingDirectory).pipe(
          Effect.ignore({ log: "Warn", message: "Merge batch agent was not resolved" }),
        );
      session = undefined;
      yield* history.recordAgent(batchId, undefined);
      endWith(
        "No agent could start",
        `Cake could not start an agent for this batch: ${started.failure.message}`,
      );
      return;
    }
    const { sessionId, outcome } = started.success;
    yield* follow(outcome);
    yield* Effect.logInfo("Merge batch agent started", { repository, batchId, sessionId });
  });

  /** Answers something that it asked for, after which it decides again. */
  const answer = Effect.fn("MergeBatchAgent.answer")(function* (text: string) {
    const agent = yield* current;
    if (!agent) return;
    yield* publish({ ...agent, deciding: true });
    yield* follow(sessions.promptAndWait({ sessionId: agent.sessionId, text }));
  });

  const take = SubscriptionRef.modify(
    state,
    (state): readonly [NextDecision | undefined, WorktreeLandingCoordinatorState] => {
      const batch = state.mergeBatches?.get(repository);
      const agent = batch?.running?.agent;
      if (!batch?.running || !agent?.decision || agent.decision.kind === "stop")
        return [undefined, state];
      const { decision, ...rest } = agent;
      return [
        decision,
        {
          ...state,
          mergeBatches: new Map(state.mergeBatches).set(repository, {
            ...batch,
            running: { ...batch.running, agent: { ...rest, deciding: false } },
          }),
        },
      ];
    },
  );
  /** Undefined if nothing is left to decide, or if `problem` says why it cannot. */
  const decision = Effect.fn("MergeBatchAgent.decision")(function* <E, R>(
    wanted: Effect.Effect<boolean, E, R>,
  ) {
    let quiet = 0;
    while (true) {
      if ((yield* problem) || !(yield* wanted)) return undefined;
      const taken = yield* take;
      if (taken) return taken;
      quiet =
        openTurns === 0 && session && (yield* workIn(session.workingDirectory)) === undefined
          ? quiet + 1
          : 0;
      if (quiet >= QUIET_LOOKS) {
        endWith(
          "The agent did not decide",
          "The agent of this batch ended its turn without saying how the batch goes on.",
        );
        return undefined;
      }
      yield* Effect.sleep("1 second");
    }
  });

  /** Waits for the end of the turn that decided. It can still fail, or take the decision back. */
  const settled = Effect.fn("MergeBatchAgent.settled")(function* <E, R>(
    wanted: Effect.Effect<boolean, E, R>,
  ) {
    while (openTurns > 0) {
      if ((yield* problem) || !(yield* wanted)) return false;
      yield* Effect.sleep("250 millis");
    }
    return (yield* problem) === undefined;
  });

  /** A turn that outlives its batch has nothing to decide any more. */
  const close = Effect.gen(function* () {
    if (!session || openTurns === 0) return;
    const running = (yield* batchOf(repository))?.running;
    if (running?.agent?.decision?.kind === "stop") return;
    const reason = "Its merge batch ended.";
    const stop: TurnStop =
      running?.stoppedBy === "user" ? { by: "user", reason } : { by: "unattributed" };
    yield* sessions
      .stopSession(session.sessionId, stop)
      .pipe(Effect.ignore({ log: "Warn", message: "Merge batch agent was not stopped" }));
  });

  return {
    problem,
    stands: Effect.map(problem, (problem) => problem === undefined),
    session: () => Option.fromNullishOr(begunSession()),
    ask,
    answer,
    decision,
    settled,
    close,
  };
});
