import { Schema } from "effect";

/**
 * How it stands with finished work of a session that is not merged yet. A session without such work
 * has none. Every window and the backend judge a to-do by it.
 */
export const SessionLanding = Schema.Struct({
  sessionId: Schema.String,
  state: Schema.Literals([
    /** Cake lands it without the user, or Project Chat holds it. */
    "underway",
    /** In the merge queue of a project where only the user starts batches. */
    "waits-for-start",
    /** In the merge queue, and nothing merges it until somebody acts. */
    "stopped",
    /** Declared ready, and Cake does not merge it by itself. */
    "unmerged",
    "failed",
    /** Merged, but its session is still open. */
    "unresolved",
  ]),
  /** Why the merge queue stopped, unless somebody stopped it on purpose. */
  problem: Schema.optionalKey(Schema.String),
});
export interface SessionLanding extends Schema.Schema.Type<typeof SessionLanding> {}
