import { Context, Schema, type Effect } from "effect";
import type { IdleCompactionResult } from "../../contracts/project-sessions/session-compaction";

export class WorktreeLandingAgentError extends Schema.TaggedError<WorktreeLandingAgentError>()(
  "WorktreeLandingAgentError",
  {
    operation: Schema.String,
    message: Schema.String,
  },
) {}

export class WorktreeLandingAgent extends Context.Service<
  WorktreeLandingAgent,
  {
    readonly promptContext: (sessionId: string) => Effect.Effect<
      {
        readonly estimatedTokens: number | undefined;
        readonly cacheWarm: boolean;
        readonly canToolPrune: boolean;
      },
      WorktreeLandingAgentError
    >;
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
    }) => Effect.Effect<"complete" | "failed" | "aborted" | undefined, WorktreeLandingAgentError>;
  }
>()("cake/services/worktrees/WorktreeLandingAgent") {}
