import { Context, Schema, type Effect, type Stream } from "effect";
import type { SourceUpdateStep } from "../../contracts/application/source-update";

export class SourceBuildError extends Schema.TaggedError<SourceBuildError>()("SourceBuildError", {
  message: Schema.String,
  details: Schema.String,
}) {}

/** The checkout that this Cake was built from, and the builds that Cake makes of it. */
export class SourceBuilds extends Context.Service<
  SourceBuilds,
  {
    /** How many commits the checkout is ahead of the running build. 0 on another branch. */
    readonly newerCommits: () => Effect.Effect<number>;
    /** Emits whenever the checkout may be at another commit. */
    readonly checkoutChanges: () => Stream.Stream<void>;
    /**
     * Builds the current commit with its own dependencies, in a new directory. Neither the checkout
     * nor the running build changes. Waits for no validation queue.
     */
    readonly build: (
      onStep: (step: SourceUpdateStep) => Effect.Effect<void>,
    ) => Effect.Effect<string, SourceBuildError>;
    /** The running build works. Once this succeeds, `pnpm start` uses it also after a power loss. */
    readonly selectRunning: () => Effect.Effect<void, SourceBuildError>;
    /** Only once the launcher can't return to an earlier build and the next start uses this one. */
    readonly deleteOthers: () => Effect.Effect<void, SourceBuildError>;
  }
>()("cake/services/source-builds/SourceBuilds") {}
