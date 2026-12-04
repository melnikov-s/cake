import { Context, Schema, type Effect } from "effect";

export class GitError extends Schema.TaggedError<GitError>()("GitError", {
  operation: Schema.String,
  workingDirectory: Schema.String,
  message: Schema.String,
}) {}

/** Extra process inputs for the few plumbing commands that need them. */
export interface GitRunOptions {
  /** Merged over the inherited environment. */
  readonly env?: Readonly<Record<string, string>>;
  readonly stdin?: string;
}

export interface GitService {
  readonly run: (
    workingDirectory: string,
    arguments_: ReadonlyArray<string>,
    options?: GitRunOptions,
  ) => Effect.Effect<string, GitError>;
}

/** Process-scoped authority for invoking Git and reporting Git facts. */
export class Git extends Context.Service<Git, GitService>()("cake/services/git/Git") {}

/** Injectable Promise boundary used only by the Git Live adapter and its integration tests. */
export type GitRunner = (
  workingDirectory: string,
  arguments_: ReadonlyArray<string>,
  options?: GitRunOptions,
) => Promise<string>;
