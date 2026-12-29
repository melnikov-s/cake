import { Context, Schema, type Effect, type Scope } from "effect";
import type { TurnStop } from "../../contracts/conversations/turn-stop";
import type { IdleCompactionResult } from "../../contracts/project-sessions/session-compaction";

export class WorktreeLandingAgentError extends Schema.TaggedError<WorktreeLandingAgentError>()(
  "WorktreeLandingAgentError",
  {
    operation: Schema.String,
    message: Schema.String,
  },
) {}

/** Undefined when the runtime no longer knows it. */
export type TurnOutcome = "complete" | "failed" | "aborted" | undefined;

/** What another turn of a session would cost. */
export interface PromptContext {
  readonly estimatedTokens: number | undefined;
  readonly cacheWarm: boolean;
  /** How long a warm cache probably lasts. */
  readonly cacheRemainingMs?: number;
  readonly canToolPrune: boolean;
}

export class WorktreeLandingAgent extends Context.Service<
  WorktreeLandingAgent,
  {
    readonly promptContext: (
      sessionId: string,
    ) => Effect.Effect<PromptContext, WorktreeLandingAgentError>;
    /** Deterministic dialogue-only pruning; never model compaction. */
    readonly toolPrune: (
      sessionId: string,
    ) => Effect.Effect<IdleCompactionResult, WorktreeLandingAgentError>;
    /** Accepts one ordinary Project Session turn and waits until that turn and its settlement
     * hooks finish. Undefined when the runtime no longer knows the outcome. */
    readonly promptAndWait: (input: {
      readonly sessionId: string;
      readonly text: string;
      /** Sends nothing to a resolved session, which a message would otherwise reopen. */
      readonly onlyIfOpen?: boolean;
    }) => Effect.Effect<TurnOutcome, WorktreeLandingAgentError>;
    /**
     * Starts a session in a worktree of its own for the merge queue. Nobody delegated it, so what it
     * commits there never merges by itself. `outcome` waits for its first turn. The session stays
     * loaded as long as the scope is open, so that Cake can tell how its turns end.
     */
    readonly startSession: (input: {
      readonly projectPath: string;
      readonly title: string;
      readonly text: string;
      /** Runs before its first turn, which can use what this gives the session. */
      readonly beforeTurn: (session: {
        readonly sessionId: string;
        readonly workingDirectory: string;
      }) => Effect.Effect<void>;
    }) => Effect.Effect<
      {
        readonly sessionId: string;
        readonly workingDirectory: string;
        readonly outcome: Effect.Effect<TurnOutcome, WorktreeLandingAgentError>;
      },
      WorktreeLandingAgentError,
      Scope.Scope
    >;
    /** Ends its running turn, if there is one. */
    readonly stopSession: (
      sessionId: string,
      stop: TurnStop,
    ) => Effect.Effect<void, WorktreeLandingAgentError>;
  }
>()("cake/services/worktrees/WorktreeLandingAgent") {}
