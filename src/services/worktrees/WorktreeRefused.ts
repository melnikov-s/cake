import { Schema } from "effect";

/**
 * Cake left the worktree alone because its state does not allow the operation. Nothing broke, and
 * the message tells the user what to change. `ManagedWorktreesLive` adds the operation.
 */
export class WorktreeRefused extends Schema.TaggedError<WorktreeRefused>()("WorktreeRefused", {
  message: Schema.String,
}) {}

export const internalError = (message: string) => new WorktreeRefused({ message });
