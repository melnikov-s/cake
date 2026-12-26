import { Context, Schema, type Effect, type Scope, type Stream } from "effect";
import type { ChangeFeedResync } from "../change-feeds/ChangeFeed";
import type {
  ReviewAnchor,
  ReviewThread,
  ReviewThreadRecord,
} from "../../contracts/reviews/review-contract";

export class ReviewStorageError extends Schema.TaggedError<ReviewStorageError>()(
  "ReviewStorageError",
  { operation: Schema.String, message: Schema.String },
) {}

export interface ReviewStorageChange {
  readonly _tag: "Changed";
  readonly workspacePath: string;
  readonly sessionId: string;
}

export interface ReviewStorageService {
  /** Subscribe before reading the parent's records. Resync means notices were missed. */
  readonly subscribeChanges: (
    workspacePath: string,
    sessionId: string,
  ) => Effect.Effect<Stream.Stream<ReviewStorageChange | ChangeFeedResync>, never, Scope.Scope>;
  readonly agentSessionDirectory: (
    workingDirectory: string,
    sessionId: string,
    threadId: string,
  ) => string;
  readonly reviewContextPath: (workingDirectory: string, sessionId: string) => string;
  readonly discussionParentContextPath: (
    workingDirectory: string,
    sessionId: string,
    threadId: string,
  ) => string;
  readonly deleteSession: (
    workingDirectory: string,
    sessionId: string,
  ) => Effect.Effect<void, ReviewStorageError>;
  readonly listSession: (
    workingDirectory: string,
    sessionId: string,
  ) => Effect.Effect<ReadonlyArray<ReviewThread>, ReviewStorageError>;
  readonly listDiscussionRecords: (
    workingDirectory: string,
    sessionId: string,
  ) => Effect.Effect<ReadonlyArray<ReviewThreadRecord>, ReviewStorageError>;
  readonly get: (
    workingDirectory: string,
    sessionId: string,
    threadId: string,
  ) => Effect.Effect<ReviewThreadRecord | undefined, ReviewStorageError>;
  readonly createDiscussion: (
    workingDirectory: string,
    sessionId: string,
    anchor: ReviewAnchor,
    id?: string,
  ) => Effect.Effect<ReviewThreadRecord, ReviewStorageError>;
  /** Atomically returns the existing thread for an anchor path or creates it. */
  readonly ensureDiscussion: (
    workingDirectory: string,
    sessionId: string,
    anchor: ReviewAnchor,
  ) => Effect.Effect<ReviewThreadRecord, ReviewStorageError>;
  readonly linkDiscussionSidecar: (
    workingDirectory: string,
    sessionId: string,
    threadId: string,
    /** A side chat of a permanent chat has no transcript file of its own. */
    sidecar: { readonly sessionId: string; readonly sessionFile?: string },
  ) => Effect.Effect<ReviewThreadRecord, ReviewStorageError>;
  readonly setDiscussionTitle: (
    workingDirectory: string,
    sessionId: string,
    threadId: string,
    title: string,
  ) => Effect.Effect<void, ReviewStorageError>;
  readonly resolve: (
    workingDirectory: string,
    sessionId: string,
    threadId: string,
    resolved: boolean,
  ) => Effect.Effect<ReviewThread, ReviewStorageError>;
  readonly refreshDiscussionContext: (
    workingDirectory: string,
    sessionId: string,
  ) => Effect.Effect<void, ReviewStorageError>;
}

export class ReviewStorage extends Context.Service<ReviewStorage, ReviewStorageService>()(
  "cake/services/storage/ReviewStorage",
) {}
