import { Schema } from "effect";
import { CheckoutRetentionKind } from "./managed-worktree-cleanup-data";

export class ManagedWorktreeError extends Schema.TaggedError<ManagedWorktreeError>()(
  "ManagedWorktreeError",
  {
    operation: Schema.String,
    message: Schema.String,
    retentionKind: Schema.optionalKey(CheckoutRetentionKind),
  },
) {}
