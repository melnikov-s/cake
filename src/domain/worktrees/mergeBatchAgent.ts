import { Clock, Effect, Exit, FiberMap, Option, Scope, Struct, SubscriptionRef } from "effect";
import type { TurnStop } from "../../contracts/conversations/turn-stop";
import { agentsOf, type MergeQueueProblem } from "../../contracts/worktrees/merge-queue-history";
import type { MergeAgentRun } from "../../contracts/worktrees/merge-queue-work";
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
> & {
  readonly title: string;
  readonly text: string;
  /** In a few words, for the history of a new session. */
  readonly failure?: string;
};
type AgentSession = Pick<BatchAgent, "sessionId" | "workingDirectory" | "projectPath" | "since">;

/** Looks without a turn, a background job or a decision before Cake stops waiting. */
const QUIET_LOOKS = 2;
/** A turn that Cake asked for can begin a moment later, so only a longer silence is shown as idle. */
const IDLE_MS = 5_000;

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
 * Resolves the agents that have nothing to decide any more: of batches that are over, however they
 * ended, and those that a new one replaced. It goes by the history, so it also finds a batch that
 * an earlier run of Cake began and none goes on with. A last turn may end. Messages that only wait
 * in a paused queue, such as the result of a command, have no such turn: resolving keeps them.
 */
export const closeEndedAgents = Effect.fn("MergeBatchAgent.closeEndedAgents")(function* () {
  const { batches } = yield* SubscriptionRef.get((yield* MergeQueueStorage).state);
  const open = batches.flatMap((batch) =>
    (batch.endedAt === undefined ? (batch.earlierAgents ?? []) : agentsOf(batch))
      .filter(({ closed }) => !closed)
      .map((agent) => ({ batchId: batch.id, agent })),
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
        Effect.andThen(history.markClosed(batchId, sessionId)),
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
 * The session that decides about a batch whose check failed. It only decides: the batch keeps
 * combining, checking and publishing. Once a turn of it fails or is stopped, `problem` stays set,
 * and the batch merges nothing any more. `replace` lets the next handover start a new session, and
 * from then on nothing of the old one counts.
 */
export const makeBatchAgent = Effect.fn("MergeBatchAgent.make")(function* (
  repository: string,
  batchId: string,
) {
  const sessions = yield* WorktreeLandingAgent;
  const worktrees = yield* ManagedWorktrees;
  const coordinator = yield* WorktreeLandingCoordinator;
  const { state } = coordinator;
  let session: AgentSession | undefined;
  /** Keeps `session` loaded. */
  let loaded: Scope.Closeable | undefined;
  /** `beforeTurn` sets it where TypeScript does not see that. */
  const begunSession = () => session;
  let openTurns = 0;
  let ended: MergeQueueProblem | undefined;
  let closed = false;

  const endWith = (summary: string, why: string, fix?: string) => {
    ended ??= {
      summary,
      detail: `The merge check failed, and an agent had to find out how the batch goes on. ${why}`,
      ...(fix ? { fix } : null),
      cause: "batch",
    };
  };
  const follow = Effect.fn("MergeBatchAgent.follow")(function* <R>(
    outcome: Effect.Effect<TurnOutcome, WorktreeLandingAgentError, R>,
  ) {
    const of = session;
    openTurns += 1;
    yield* outcome.pipe(
      Effect.match({
        onFailure: ({ message }) => {
          if (session === of)
            endWith("The agent failed", `Cake could not reach that agent: ${message}`);
        },
        onSuccess: (outcome) => {
          if (session !== of) return;
          if (outcome === "failed")
            endWith("The agent failed", "Its turn ended with an error before the batch was done.");
          else if (outcome === "aborted")
            endWith("The agent was stopped", "Somebody stopped it before the batch was done.");
          else if (outcome === undefined)
            endWith(
              "The agent failed",
              "Cake cannot tell how its turn ended, so it does not rely on it.",
            );
        },
      }),
      Effect.ensuring(
        Effect.sync(() => {
          if (session === of) openTurns -= 1;
        }),
      ),
      Effect.forkChild,
    );
  });
  const publish = (agent: BatchAgent) =>
    worktrees.recordCombinedCommit(agent.workingDirectory, agent.combined).pipe(
      // Only the line counts of its session need it.
      Effect.ignore({ log: "Warn", message: "Combined commit was not recorded" }),
      Effect.andThen(
        updateBatch(repository, (batch) =>
          batch.running?.batchId === batchId
            ? { ...batch, running: { ...batch.running, activity: "repairing", agent } }
            : batch,
        ),
      ),
    );
  const current = batchOf(repository).pipe(Effect.map((batch) => batch?.running?.agent));
  /** What the user and other agents see of its session, beside what it has to decide. */
  const show = (sessionId: string, now: Pick<BatchAgent, "run" | "idleSince">) =>
    updateBatch(repository, (batch) =>
      batch.running?.batchId === batchId && batch.running.agent?.sessionId === sessionId
        ? {
            ...batch,
            running: {
              ...batch.running,
              agent: { ...Struct.omit(batch.running.agent, ["run", "idleSince"]), ...now },
            },
          }
        : batch,
    );
  /** Shows what Cake runs for the agent for as long as that runs. */
  const during = Effect.fn("MergeBatchAgent.during")(function* <A, E, R>(
    run: MergeAgentRun,
    effect: Effect.Effect<A, E, R>,
  ) {
    const agent = yield* current;
    if (!agent) return yield* effect;
    yield* show(agent.sessionId, { run });
    return yield* effect.pipe(Effect.ensuring(show(agent.sessionId, {})));
  });
  let quietSince: number | undefined;
  /** What its session does while Cake waits for it. Without anything for a while, it shows as idle. */
  const lookAtSession = Effect.gen(function* () {
    if (!session) return undefined;
    const { sessionId, workingDirectory } = session;
    const work = yield* workIn(workingDirectory);
    const now = yield* Clock.currentTimeMillis;
    quietSince = work ? undefined : (quietSince ?? now);
    const idleSince =
      quietSince !== undefined && now - quietSince >= IDLE_MS ? quietSince : undefined;
    const agent = yield* current;
    if (agent?.sessionId === sessionId && agent.idleSince !== idleSince)
      yield* show(sessionId, idleSince === undefined ? {} : { idleSince });
    return work;
  });

  /** Why the batch cannot rely on its agent any more. */
  const problem = Effect.gen(function* () {
    if (ended || !session) return ended;
    const decision = (yield* current)?.decision;
    if (decision?.kind === "stop") {
      endWith(
        "The agent stopped the batch",
        `It gave up, for this reason:\n${decision.reason}`,
        "What the agent describes has to be solved, or the session that causes it left out.",
      );
      return ended;
    }
    const gone = yield* managerProblem(session.projectPath, session.sessionId);
    if (gone) endWith("The agent is gone", `It cannot go on: ${gone}.`);
    return ended;
  });

  /** Gives it the batch, and from the second time on what happened since. */
  const ask = Effect.fn("MergeBatchAgent.ask")(function* ({
    title,
    text,
    failure,
    ...about
  }: Handover) {
    quietSince = undefined;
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
    const scope = yield* Scope.fork(yield* Effect.scope);
    loaded = scope;
    const started = yield* sessions
      .startSession({
        projectPath: about.projectPath,
        title,
        text,
        beforeTurn: Effect.fn("MergeBatchAgent.beforeTurn")(({ sessionId, workingDirectory }) =>
          Effect.gen(function* () {
            const since = yield* Clock.currentTimeMillis;
            session = { sessionId, workingDirectory, projectPath: about.projectPath, since };
            yield* history.recordAgent(batchId, {
              sessionId,
              worktreePath: workingDirectory,
              startedAt: since,
              ...(failure === undefined ? null : { failure }),
            });
            yield* publish({ ...about, ...session, deciding: true });
          }).pipe(
            Effect.provideContext(services),
            Effect.provideService(WorktreeLandingCoordinator, coordinator),
          ),
        ),
      })
      .pipe(Effect.provideService(Scope.Scope, scope), Effect.result);
    if (started._tag === "Failure") {
      // It can exist already, and the history forgets it.
      const begun = begunSession();
      if (begun)
        yield* resolveSession(begun.workingDirectory).pipe(
          Effect.ignore({ log: "Warn", message: "Merge batch agent was not resolved" }),
        );
      session = undefined;
      yield* history.recordAgent(batchId, undefined);
      endWith("No agent could start", `Cake could not start one: ${started.failure.message}`);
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
    quietSince = undefined;
    yield* publish({ ...Struct.omit(agent, ["idleSince"]), deciding: true });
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
      const work = yield* lookAtSession;
      quiet = openTurns === 0 && session && work === undefined ? quiet + 1 : 0;
      if (quiet >= QUIET_LOOKS) {
        endWith("The agent did not decide", "It ended its turn without a decision.");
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
      yield* lookAtSession;
      yield* Effect.sleep("250 millis");
    }
    return (yield* problem) === undefined;
  });

  const stopTurn = (sessionId: string, stop: TurnStop) =>
    sessions
      .stopSession(sessionId, stop)
      .pipe(Effect.ignore({ log: "Warn", message: "Merge batch agent was not stopped" }));

  /** Takes the batch from its session, unless that just gave up or failed. `closeEndedAgents` then
   * resolves it. */
  const replace = Effect.gen(function* () {
    // First, so that it cannot decide anything between the two.
    yield* updateBatch(repository, (batch) =>
      batch.running?.batchId === batchId && batch.running.agent?.decision?.kind !== "stop"
        ? { ...batch, running: { ...Struct.omit(batch.running, ["agent"]), activity: "repairing" } }
        : batch,
    );
    const previous = session;
    if (!previous || (yield* problem)) return;
    const stop = openTurns ? stopTurn(previous.sessionId, { by: "unattributed" }) : Effect.void;
    const unload = loaded ? Scope.close(loaded, Exit.void) : Effect.void;
    session = undefined;
    loaded = undefined;
    openTurns = 0;
    yield* history.replaceAgent(batchId);
    // The next session does not wait for this.
    yield* stop.pipe(Effect.andThen(unload), Effect.forkChild);
    yield* Effect.logInfo("Merge batch agent replaced", {
      repository,
      batchId,
      sessionId: previous.sessionId,
    });
  });

  /** A turn that outlives its batch has nothing to decide any more. */
  const close = Effect.gen(function* () {
    if (closed || !session || openTurns === 0) return;
    const running = (yield* batchOf(repository))?.running;
    if (running?.agent?.decision?.kind === "stop" && !running.mergeNow) return;
    closed = true;
    const reason = running?.mergeNow ? "The user merged its batch." : "Its merge batch ended.";
    yield* stopTurn(
      session.sessionId,
      running?.stoppedBy === "user" || running?.mergeNow
        ? { by: "user", reason }
        : { by: "unattributed" },
    );
  });

  return {
    problem,
    stands: Effect.map(problem, (problem) => problem === undefined),
    session: () => Option.fromNullishOr(begunSession()),
    ask,
    answer,
    during,
    decision,
    settled,
    replace,
    close,
  };
});
