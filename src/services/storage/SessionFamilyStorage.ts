import {
  isProjectChatDelegation,
  landsByProjectSettings,
} from "../../contracts/worktrees/auto-merge-delegation";
import { isPermanentChatId } from "../../contracts/cake-chats/cake-chat-identity";
import {
  autoMergeOutcomeLabel,
  type AutoMergeOutcome,
  type AutoMergeRequest,
} from "../../contracts/worktrees/auto-merge";
import type { MergeReturn } from "../../contracts/worktrees/merge-queue-work";
import { ReadableMessageReference } from "../../contracts/conversations/message-reference";
import type { StoredPassiveNotice } from "../../contracts/conversations/passive-notice";
import {
  pendingReportRef,
  reportPresentationKey,
  samePendingResponse,
  type PendingReport,
  type ReportHandlingReceipt,
} from "../../contracts/conversations/pending-report";
import type { BoardDelivery } from "../../contracts/artifacts/board-delivery";
import type { CompletionInboxItem } from "../../contracts/conversations/completion-inbox";
import {
  strongestResultDelivery,
  type ResultDelivery,
} from "../../contracts/conversations/result-delivery";
import type { TurnStop } from "../../contracts/conversations/turn-stop";
import {
  Clock,
  Context,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Layer,
  type Option,
  Path,
  Schema,
  Semaphore,
  RcMap,
  Scope,
  Exit,
  Struct,
  type Stream,
  SubscriptionRef,
} from "effect";
import { makeJournaledDocument } from "./internal/journaledDocument";
import { timedStorageRead } from "./internal/timedStorageRead";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import { SessionFamilyStorageError } from "../../contracts/storage/session-family-storage-errors";

import type {
  CakeChatLaunchReport,
  SessionCompletionReport,
  SessionRequester,
} from "../../contracts/project-sessions/session-reporting";
import {
  sessionPurpose,
  type SessionPurpose,
} from "../../contracts/project-sessions/session-purpose";

import {
  type SessionFamily,
  type SessionFamilyChild,
  SessionFamilyDocument,
  familyMember,
  familyMemberIds,
  type FamilyTurn,
  deliverableReport,
  isOwedResult,
  isWithdrawableRequest,
  landingHoldReason,
  onFastTrack,
  workTitle,
  DELETED_UNANSWERED,
  RESOLVED_UNANSWERED,
  STALL_PREFIX,
  type SpawnedSession,
  type SessionParent,
  type SessionRelationship,
  type CoordinatorDigestItem,
  type UpdateBatch,
  type QueuedAttention,
} from "../../contracts/session-families/session-family-document";
import {
  DOCUMENT_VERSION,
  JOURNAL_VERSION,
  decodeSessionFamilyDocument,
  storageError,
  validateDocument,
} from "./sessionFamilyDocumentCodec";

type AutoMergeExpectation = Pick<AutoMergeRequest, "state" | "attempt" | "readyToMerge"> &
  Partial<Pick<AutoMergeRequest, "epoch">>;

export class SessionFamilyStorage extends Context.Service<
  SessionFamilyStorage,
  {
    readonly state: () => Effect.Effect<SessionFamilyDocument, SessionFamilyStorageError>;
    /** Invalidations only; observing never admits or handles incoming content. */
    readonly changes: () => Stream.Stream<number>;
    readonly authorizeAutoMerge: (
      runId: string,
      epoch: string,
      projectPath: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly retireProjectAutoMerge: (
      projectPath: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly recordAutoMerge: (
      request: AutoMergeRequest,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly updateAutoMerge: (
      id: string,
      state: AutoMergeRequest["state"],
      message?: string,
      outcome?: AutoMergeOutcome,
      expected?: AutoMergeExpectation,
      readyToMerge?: boolean,
      returned?: MergeReturn,
    ) => Effect.Effect<boolean, SessionFamilyStorageError>;
    /** Puts a ready declaration into the merge queue. */
    readonly queueAutoMerge: (
      request: AutoMergeRequest,
      queuedAt: number,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Puts work into the merge queue for the user, in place of what its worktree declared. */
    readonly addToMergeQueue: (
      request: AutoMergeRequest,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Takes a waiting declaration out of the merge queue, so that it lands by itself. The queue
     * outlives app runs, so the declaration gets the current authorization. */
    readonly unqueueAutoMerge: (
      request: AutoMergeRequest,
      authorization: Pick<AutoMergeRequest, "runId" | "epoch">,
    ) => Effect.Effect<boolean, SessionFamilyStorageError>;
    /** Tells a Project Chat once why its merge queue stopped with these declarations in it. */
    readonly recordMergeQueueStop: (
      requestIds: ReadonlyArray<string>,
      notice: CoordinatorDigestItem,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Tells a permanent chat something with its next updates. The same notice waits only once. */
    readonly recordNotice: (
      notice: CoordinatorDigestItem,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Takes back notices that did not arrive yet, and lets the same stops be told again. */
    readonly clearMergeQueueStops: (
      noticeIds: ReadonlyArray<string>,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly invalidateAutoMerge: (
      workspacePath: string,
      id?: string,
      message?: string,
      admittingSessionId?: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly advanceBoardDelivery: (
      familyId: string,
      through: number,
      assignments: ReadonlyArray<{ readonly sessionId: string; readonly sequence: number }>,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly recordBoardDelivery: (
      delivery: BoardDelivery,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly updateBoardDelivery: (
      turnId: string,
      status: BoardDelivery["status"],
      issue?: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly setBoardDeliveryPaused: (
      sessionId: string,
      paused: boolean,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly recordCompletion: (
      item: CompletionInboxItem,
      digest?: CoordinatorDigestItem,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Resolution closes every result these sessions reported, with its digest line.
     * Restoring never reopens them: later work reports a new result. */
    readonly closeResolvedCompletions: (
      sessionIds: ReadonlyArray<string>,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Serializes one create request through admission, independently of family turn admission. */
    readonly withCreationLock: <A, E, R>(
      key: string,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    readonly withMemberLock: <A, E, R>(
      sessionId: string,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | SessionFamilyStorageError, R>;
    readonly recordTurn: (turn: FamilyTurn) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly handoffOwnership: (
      sourceId: string,
      successorId: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** First creation wins; opening, resuming and human messages never change purpose. */
    readonly registerPurpose: (
      relationship: SessionRelationship,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly convertSubject: (
      chatId: string,
      topicId: string,
      todoId: string,
      ownsChat: (path: string) => boolean,
    ) => Effect.Effect<readonly SessionRelationship[], SessionFamilyStorageError>;
    readonly transitionSubject: (
      sessionId: string,
      change:
        | { integration: string }
        | { retiredId: string; replacement: string }
        | { focusExited: false },
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** One atomic purpose transition; never touches Pi or running work. */
    readonly setPurpose: (
      input: SessionPurposeTransition,
    ) => Effect.Effect<SessionPurposeTransitionResult, SessionFamilyStorageError>;
    readonly registerParent: (
      parent: SessionParent,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Returns why it cannot be held, or nothing once it is. */
    readonly holdLanding: (
      sessionId: string,
      projectChatId: string,
      reason: string,
    ) => Effect.Effect<string | undefined, SessionFamilyStorageError>;
    /** Returns why it cannot be changed, or nothing once it is. */
    readonly setFastTrack: (
      sessionId: string,
      projectChatId: string,
      enabled: boolean,
    ) => Effect.Effect<string | undefined, SessionFamilyStorageError>;
    /** Returns nothing if this Project Chat has no hold to release now. */
    readonly releaseLanding: (
      sessionId: string,
      projectChatId: string,
    ) => Effect.Effect<
      { readonly freshReadinessRequired: boolean } | undefined,
      SessionFamilyStorageError
    >;
    readonly registerSpawn: (
      session: SpawnedSession,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly recordReport: (
      turnId: string,
      report: SessionCompletionReport,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly settleTurn: (
      turnId: string,
      outcome: "complete" | "failed" | "aborted",
      report?: SessionCompletionReport,
      stop?: TurnStop,
      projectTask?: ProjectTaskSettlement,
      answeredTurnIds?: ReadonlyArray<string>,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly pendingResponseRequest: (
      sessionId: string,
      executingTurnIds: ReadonlyArray<string>,
      threadId?: string,
      requestMessageId?: string,
      senderSessionId?: string,
    ) => Effect.Effect<FamilyTurn | undefined, SessionFamilyStorageError>;
    readonly prepareResponse: (
      sessionId: string,
      targetSessionId: string,
      requestMessageId: string,
      responseMessageId: string,
      executingTurnIds: ReadonlyArray<string>,
    ) => Effect.Effect<boolean, SessionFamilyStorageError>;
    readonly confirmResponse: (
      responseMessageId: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly markNoticeAttempt: (
      turnId: string,
      deliveryTurnId: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Fence startup and admission. What the resolved sessions owe each other is parked. What they
     * owe anyone else stays due, and lifting the fence settles requests that got no answer.
     * `resolvedBy` is the session that resolved them itself, which needs no notice of that. */
    readonly fenceResolution: (
      sessionIds: readonly string[],
      pending: boolean,
      resolvedBy?: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly completeNotice: (turnId: string) => Effect.Effect<void, SessionFamilyStorageError>;
    /** The obligation to deliver for a finished turn. Turns that one reply settled for the same
     * recipient become one obligation, with the strongest delivery any of them chose. Nothing when
     * another turn carries it, it is already settled, or one of those turns has yet to settle. */
    readonly claimReportDelivery: (
      turnId: string,
    ) => Effect.Effect<FamilyTurn | undefined, SessionFamilyStorageError>;
    /** Settles a Cake Chat obligation into the digest inbox instead of starting a turn. */
    readonly digestNotice: (
      turnId: string,
      item: CoordinatorDigestItem,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Atomically retains an exact notification and settles its optional report obligation. */
    readonly deferPassiveNotice: (
      item: StoredPassiveNotice,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly markPassiveNoticeAdmission: (
      ids: ReadonlyArray<string>,
      turnId: string,
      delivered?: boolean,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly deferReferenceNotice: (
      item: PendingReport,
      turnIds?: ReadonlyArray<string>,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly releaseAttentionReports: (
      recipientSessionId: string,
      todoId: string,
      ids: readonly string[],
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly markReferenceAdmissions: (
      ids: ReadonlyArray<string>,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Undoes one markReferenceAdmissions for a withdrawn attention input; re-holds under todoId. */
    readonly restoreAttentionReports: (
      recipientSessionId: string,
      ids: readonly string[],
      todoId?: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Settles reports held for the attention of a to-do that is done. Their receipts keep a
     * delayed retry of the same report from arriving in the chat instead. */
    readonly closeAttentionReports: (
      recipientSessionId: string,
      ids: readonly string[],
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Upserts the restore point for an attention input that Pi may still withdraw. */
    readonly recordQueuedAttention: (
      item: QueuedAttention,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly settleQueuedAttention: (
      turnId: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly acknowledgeReports: (
      receipts: ReadonlyArray<ReportHandlingReceipt>,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly recordLaunchReport: (
      sessionId: string,
      report: CakeChatLaunchReport,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Opens or replaces the recipient's batch timer record. */
    readonly saveUpdateBatch: (
      batch: UpdateBatch,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Cancels the recipient's batch timer after its items were delivered. */
    readonly closeUpdateBatch: (
      recipientSessionId: string,
      admittedTurnId?: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Drops everything still waiting for a resolved conversation, including its batch timer. */
    readonly discardUpdates: (
      recipientSessionId: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Removes digest items once they were attached to an accepted Cake Chat message. */
    readonly removeDigest: (
      ids: ReadonlyArray<string>,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Hands merge outcomes on, because the session that should hear of them is gone. They wake
     * nobody. */
    readonly redirectOutcomes: (
      ids: ReadonlyArray<string>,
      coordinatorSessionId: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** What a session without a result said last. The first reading is the one that is sent. */
    readonly recordLastMessage: (
      turnId: string,
      text: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly markNoticeFailure: (
      turnId: string,
      message: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly retryNoticeDelivery: (
      recipientSessionId: string,
      turnId: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /**
     * Serializes one recipient's notice admission with explicit queue withdrawal, not model
     * execution. Each recipient has its own lock, so a stalled delivery to one chat cannot
     * block another. `operation` is a fixed label for slow-lock warnings, never an ID.
     */
    readonly withNoticeDelivery: <A, E, R>(
      recipientSessionId: string,
      operation: string,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    /** The same lock for work a person waits on: a lock that stays busy fails clearly. */
    readonly withNoticeDeliveryDeadline: <A, E, R>(
      recipientSessionId: string,
      operation: string,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | SessionFamilyStorageError, R>;
    /** Keeps one recipient's person-sent messages in order, independently of notice delivery. */
    readonly withUserDelivery: <A, E, R>(
      recipientSessionId: string,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    /** The same lock only when it is free right now; `None` means another delivery holds it.
     * A person's message uses this so it never waits behind another delivery. */
    readonly withNoticeDeliveryIfAvailable: <A, E, R>(
      recipientSessionId: string,
      operation: string,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<Option.Option<A>, E, R>;
    /** For a delivery that takes the updates waiting for one recipient: a person's message or
     * the timed batch. `None` means another delivery is taking them right now. */
    readonly takePendingUpdates: <A, E, R>(
      recipientSessionId: string,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<Option.Option<A>, E, R>;
    readonly withdrawNotices: (
      recipientSessionId: string,
      messageIds: ReadonlyArray<string>,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly removeUnmaterializedChild: (
      sessionId: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly forgetDeletedSessions: (
      sessionIds: readonly string[],
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    /** Deletes what belongs to a project and its chat. A caller elsewhere still hears how the
     * sessions that it started there ended. */
    readonly removeProject: (
      projectPath: string,
      projectChatId: string,
    ) => Effect.Effect<void, SessionFamilyStorageError>;
    readonly list: () => Effect.Effect<ReadonlyArray<SessionFamily>, SessionFamilyStorageError>;
    readonly familyForMember: (
      sessionId: string,
    ) => Effect.Effect<SessionFamily | undefined, SessionFamilyStorageError>;
    readonly addChild: (input: {
      readonly familyId: string;
      readonly parentSessionId: string;
      readonly parentWorkingDirectory: string;
      readonly parentManagedWorktreePath?: string;
      readonly childSessionId: string;
      readonly assignmentTopic?: string;
      readonly childWorkingDirectory: string;
      readonly resultDelivery?: ResultDelivery;
      readonly childManagedWorktreePath?: string;
      readonly requestId: string;
      readonly projectPath: string;
      readonly createdAt: string;
    }) => Effect.Effect<SessionFamily, SessionFamilyStorageError>;
  }
>()("cake/services/storage/SessionFamilyStorage") {}

interface ProjectTaskSettlement {
  readonly sessionId: string;
  readonly workspacePath: string;
  readonly mergeReady: boolean;
  /** Another message was accepted after this turn, which had retired its review by then. */
  readonly followed?: boolean;
  /** Its background work was lost, so it failed. Nothing goes on by itself, so it needs a review. */
  readonly workLost?: boolean;
}

function retireTaskReviews(
  document: SessionFamilyDocument,
  matches: (sessionId: string) => boolean,
  admitting = false,
): SessionFamilyDocument {
  const sessionPurposes = document.sessionPurposes?.map((item) =>
    item.taskCompletion && matches(item.sessionId) ? Struct.omit(item, ["taskCompletion"]) : item,
  );
  const autoMergeRequests = document.autoMergeRequests?.map((item) =>
    !item.reviewSuperseded &&
    matches(item.sessionId) &&
    // A disarmed landing still owns an in-flight repair outcome.
    !(admitting && item.state === "landing" && !item.readyToMerge)
      ? { ...item, reviewSuperseded: true }
      : item,
  );
  if (
    !sessionPurposes?.some((item, i) => item !== document.sessionPurposes?.[i]) &&
    !autoMergeRequests?.some((item, i) => item !== document.autoMergeRequests?.[i])
  )
    return document;
  return {
    ...document,
    ...(sessionPurposes ? { sessionPurposes } : null),
    ...(autoMergeRequests ? { autoMergeRequests } : null),
  };
}

export interface SessionPurposeTransition {
  readonly sessionId: string;
  readonly projectPath: string;
  readonly purpose: SessionPurpose;
  /** Delegated only: the new owner receives results of these in-flight turns. */
  readonly owner?: {
    readonly sessionId: string;
    readonly resultDelivery: ResultDelivery;
    readonly turnIds: ReadonlyArray<string>;
    /** Permanent-chat owners also become the launch requester for status surfaces. */
    readonly requester?: SessionRequester;
    readonly workingDirectory: string;
    readonly title?: string;
  };
}

export interface SessionPurposeTransitionResult {
  readonly previousPurpose: SessionPurpose;
  readonly changed: boolean;
  /** Open obligations retired by moving to User. */
  readonly retired: ReadonlyArray<FamilyTurn>;
  readonly adoptedTurnIds: ReadonlyArray<string>;
  /** Awaiting auto-merge declarations canceled because User Sessions never auto-merge. */
  readonly canceledAutoMergeIds: ReadonlyArray<string>;
}

/** One reply settled both, and the same session is owed it. */
const sharesAnswer = (turn: FamilyTurn, other: FamilyTurn) => {
  if (turn.turnId === other.turnId) return true;
  const ref = turn.report?.resultMessageRef;
  return (
    !other.reported &&
    turn.sessionId === other.sessionId &&
    turn.senderSessionId === other.senderSessionId &&
    // A reply the session sent itself settles only the requests it was prepared for.
    String(turn.replyMessageIds ?? []) === String(other.replyMessageIds ?? []) &&
    (turn.answeredTurnIds?.includes(other.turnId) === true ||
      other.answeredTurnIds?.includes(turn.turnId) === true ||
      (ref !== undefined && ref === other.report?.resultMessageRef))
  );
};

/** Finished work, then a declared outcome, tells the requester most. */
const reportStanding = (turn: FamilyTurn) => {
  if (turn.outcome !== "complete") return 0;
  const report = deliverableReport(turn);
  return !report ? 1 : report.outcome === "result" ? 2 : 3;
};

/** The turn whose report goes out for these, and those that add nothing to it. Reports that
 * were declared for one request each and differ are separate results. */
const answerOwner = (turns: ReadonlyArray<FamilyTurn>) => {
  const owner = turns.reduce((best, turn) =>
    reportStanding(turn) > reportStanding(best) ? turn : best,
  );
  const report = deliverableReport(owner);
  return {
    owner,
    covered: turns.filter((turn) => {
      if (turn === owner) return false;
      const own = deliverableReport(turn);
      return (
        reportStanding(turn) < reportStanding(owner) ||
        (own?.outcome === report?.outcome && own?.text === report?.text)
      );
    }),
  };
};

/** The initial assignment's obligation is the spawned session's one handoff to Cake Chat. */
const settleHandoffs = (
  spawnedSessions: ReadonlyArray<SpawnedSession>,
  turns: ReadonlyArray<FamilyTurn>,
  reportDelivered: (turn: FamilyTurn) => boolean,
): ReadonlyArray<SpawnedSession> =>
  spawnedSessions.map((spawn) => {
    const initial = turns.find(
      (turn) => turn.sessionId === spawn.sessionId && turn.requestMessageId === spawn.sessionId,
    );
    return initial
      ? { ...spawn, handoffSettled: true, reportDelivered: reportDelivered(initial) }
      : spawn;
  });

/** A delivery lock held or awaited this long is logged, including while it is still stuck. */
const NOTICE_DELIVERY_SLOW = Duration.seconds(5);
/** How long work a person is waiting on may queue behind another delivery to the same chat. */
const NOTICE_DELIVERY_WAIT_TIMEOUT = Duration.seconds(30);

const withNoticeDeliveryLock = <A, E, R, E2>(
  locks: RcMap.RcMap<string, Semaphore.Semaphore>,
  recipientSessionId: string,
  operation: string,
  effect: Effect.Effect<A, E, R>,
  waitFor: (take: Effect.Effect<void, never, Scope.Scope>) => Effect.Effect<void, E2, Scope.Scope>,
): Effect.Effect<A, E | E2, R> =>
  Effect.acquireUseRelease(
    Scope.make(),
    (leaseScope) =>
      Effect.gen(function* () {
        const clock = yield* Clock.Clock;
        const startedAt = clock.currentTimeMillisUnsafe();
        let acquiredAt: number | undefined;
        let completed = false;
        // Fixed labels and durations only: never record IDs or content.
        const timing = () => {
          const now = clock.currentTimeMillisUnsafe();
          return {
            operation,
            phase: acquiredAt === undefined ? ("wait" as const) : ("hold" as const),
            waitMs: (acquiredAt ?? now) - startedAt,
            holdMs: acquiredAt === undefined ? 0 : now - acquiredAt,
          };
        };
        // A delivery that never finishes must still leave evidence while it is stuck.
        yield* Effect.sleep(NOTICE_DELIVERY_SLOW).pipe(
          Effect.andThen(
            Effect.suspend(() => Effect.logWarning("Notice delivery still pending", timing())),
          ),
          Effect.forkIn(leaseScope),
        );
        return yield* Effect.gen(function* () {
          const lock = yield* RcMap.get(locks, recipientSessionId).pipe(
            Effect.provideService(Scope.Scope, leaseScope),
          );
          yield* waitFor(lock.takeScoped(1)).pipe(Effect.provideService(Scope.Scope, leaseScope));
          acquiredAt = clock.currentTimeMillisUnsafe();
          const result = yield* effect;
          completed = true;
          return result;
        }).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              const measured = timing();
              return measured.waitMs + measured.holdMs < Duration.toMillis(NOTICE_DELIVERY_SLOW)
                ? Effect.void
                : Effect.logWarning("Slow notice delivery", { ...measured, completed });
            }),
          ),
        );
      }),
    (leaseScope) => Scope.close(leaseScope, Exit.void),
  );

export const makeSessionFamilyStorageLive = (
  documentPath: string,
  /** False while a build that reads neither journals nor newer receipts may have to take over. */
  mayChangeFormat: () => boolean = () => true,
) =>
  Layer.effect(
    SessionFamilyStorage,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const lock = yield* Semaphore.make(1);
      const noticeDeliveryLocks = yield* RcMap.make({
        lookup: (_recipientSessionId: string) => Semaphore.make(1),
      });
      const userDeliveryLocks = yield* RcMap.make({
        lookup: (_recipientSessionId: string) => Semaphore.make(1),
      });
      const pendingUpdateLocks = yield* RcMap.make({
        lookup: (_recipientSessionId: string) => Semaphore.make(1),
      });
      const revision = yield* SubscriptionRef.make(0);

      // Every record of every session is in this document, so an update saves only what changed.
      const stored = makeJournaledDocument({
        fileSystem,
        path,
        documentPath,
        version: DOCUMENT_VERSION,
        journal: { version: JOURNAL_VERSION, mayStart: mayChangeFormat },
      });
      // Pending delivery and other workflows share this document. Decode it again only after a change.
      let decoded:
        | { readonly source: JsonValue; readonly document: SessionFamilyDocument }
        | undefined;
      const loadUnlocked = Effect.fn("SessionFamilyStorage.loadUnlocked")(function* () {
        const source = yield* stored
          .read()
          .pipe(Effect.mapError((cause) => storageError("load", cause)));
        if (source === undefined)
          return { families: [], turns: [], spawnedSessions: [] } satisfies SessionFamilyDocument;
        if (decoded?.source === source) return decoded.document;
        const document = yield* decodeSessionFamilyDocument(source);
        decoded = { source, document };
        return document;
      });

      const saveUnlocked = Effect.fn("SessionFamilyStorage.saveUnlocked")(function* (
        document: SessionFamilyDocument,
      ) {
        const validated = yield* Effect.try({
          try: () => validateDocument(document),
          catch: (cause) => storageError("save", cause),
        });
        const data = yield* Schema.encodeEffect(SessionFamilyDocument)(validated).pipe(
          Effect.mapError((cause) => storageError("save", cause)),
        );
        // Many updates rebuild the document without changing a record. Those write nothing.
        yield* stored
          .write(data, {
            onCommitted: () => SubscriptionRef.update(revision, (value) => value + 1),
          })
          .pipe(Effect.mapError((cause) => storageError(`save:${cause.stage}`, cause)));
      });

      const list = Effect.fn("SessionFamilyStorage.list")(() =>
        lock
          .withPermits(1)(loadUnlocked())
          .pipe(Effect.map((document) => document.families)),
      );
      const familyForMember = Effect.fn("SessionFamilyStorage.familyForMember")(
        (sessionId: string) =>
          list().pipe(
            Effect.map((families) =>
              families.find(
                (family) =>
                  family.parentSessionId === sessionId ||
                  family.children.some((child) => child.sessionId === sessionId),
              ),
            ),
          ),
      );
      const addChild = Effect.fn("SessionFamilyStorage.addChild")(function* (
        input: Parameters<SessionFamilyStorage["Service"]["addChild"]>[0],
      ) {
        return yield* lock.withPermits(1)(
          Effect.gen(function* () {
            const document = yield* loadUnlocked();
            const retried = document.families.find((family) =>
              family.children.some((child) => child.requestId === input.requestId),
            );
            if (retried) return retried;
            const childOwner = document.families.find(
              (family) => familyMember(family, input.parentSessionId) !== undefined,
            );
            const conflictingMember = document.families.some(
              (family) =>
                family.parentSessionId === input.childSessionId ||
                family.children.some((child) => child.sessionId === input.childSessionId),
            );
            if (conflictingMember)
              return yield* storageError(
                "addChild",
                `Session ${input.childSessionId} already belongs to a family`,
              );
            if (childOwner && childOwner.projectPath !== input.projectPath)
              return yield* storageError(
                "addChild",
                "Session Family Project binding cannot change",
              );
            const parent = childOwner && familyMember(childOwner, input.parentSessionId);
            if (
              parent &&
              (parent.workingDirectory !== input.parentWorkingDirectory ||
                parent.managedWorktreePath !== input.parentManagedWorktreePath)
            )
              return yield* storageError(
                "addChild",
                "Session Family parent Working Directory binding cannot change",
              );
            const child: SessionFamilyChild = {
              sessionId: input.childSessionId,
              parentSessionId: input.parentSessionId,
              requestId: input.requestId,
              workingDirectory: input.childWorkingDirectory,
              resultDelivery: input.resultDelivery ?? "notification",
              ...(input.assignmentTopic ? { assignmentTopic: input.assignmentTopic } : null),
              createdAt: input.createdAt,
            };
            if (input.childManagedWorktreePath !== undefined)
              Object.assign(child, { managedWorktreePath: input.childManagedWorktreePath });
            let family: SessionFamily;
            if (childOwner) family = { ...childOwner, children: [...childOwner.children, child] };
            else {
              family = {
                familyId: input.familyId,
                parentSessionId: input.parentSessionId,
                projectPath: input.projectPath,
                workingDirectory: input.parentWorkingDirectory,
                createdAt: input.createdAt,
                children: [child],
              };
              if (input.parentManagedWorktreePath !== undefined)
                Object.assign(family, { managedWorktreePath: input.parentManagedWorktreePath });
            }
            const families = childOwner
              ? document.families.map((candidate) =>
                  candidate.familyId === childOwner.familyId ? family : candidate,
                )
              : [...document.families, family];
            yield* saveUnlocked({ ...document, families });
            return family;
          }),
        );
      });

      const state = Effect.fn("SessionFamilyStorage.state")(() =>
        timedStorageRead("SessionFamilyStorage.state", lock, loadUnlocked()),
      );
      const memberLocks = yield* RcMap.make({
        lookup: (parentSessionId: string) =>
          Semaphore.make(1).pipe(
            Effect.withSpan("SessionFamilyStorage.lock", { attributes: { parentSessionId } }),
          ),
      });
      const withKeyLock: SessionFamilyStorage["Service"]["withCreationLock"] = (key, effect) =>
        Effect.acquireUseRelease(
          Scope.make(),
          (leaseScope) =>
            Effect.gen(function* () {
              const memberLock = yield* RcMap.get(memberLocks, key).pipe(
                Effect.provideService(Scope.Scope, leaseScope),
              );
              return yield* memberLock.withPermits(1)(effect);
            }),
          (leaseScope) => Scope.close(leaseScope, Exit.void),
        );
      const withMemberLock: SessionFamilyStorage["Service"]["withMemberLock"] = Effect.fn(
        "SessionFamilyStorage.withMemberLock",
      )(function* (sessionId, effect) {
        const family = yield* familyForMember(sessionId);
        return yield* withKeyLock(family?.parentSessionId ?? sessionId, effect);
      });
      const update = Effect.fn("SessionFamilyStorage.update")(
        (change: (document: SessionFamilyDocument) => SessionFamilyDocument) =>
          lock.withPermits(1)(
            Effect.gen(function* () {
              const document = yield* loadUnlocked();
              const changed = change(document);
              if (changed !== document) yield* saveUnlocked(changed);
            }),
          ),
      );
      const advanceBoardDelivery = Effect.fn("SessionFamilyStorage.advanceBoardDelivery")(
        (
          familyId: string,
          through: number,
          assignments: ReadonlyArray<{ readonly sessionId: string; readonly sequence: number }>,
        ) =>
          update((document) => {
            const family = document.families.find((item) => item.familyId === familyId);
            if (!family) return document;
            const children = family.children.map((child) => {
              const assignment = assignments.find((item) => item.sessionId === child.sessionId);
              return assignment && child.assignmentSequence === undefined
                ? { ...child, assignmentSequence: assignment.sequence }
                : child;
            });
            if (
              through <= (family.boardDeliveryThrough ?? 0) &&
              children.every((child, i) => child === family.children[i])
            )
              return document;
            return {
              ...document,
              families: document.families.map((item) =>
                item === family
                  ? {
                      ...item,
                      children,
                      boardDeliveryThrough: Math.max(through, family.boardDeliveryThrough ?? 0),
                    }
                  : item,
              ),
            };
          }),
      );
      const recordBoardDelivery = Effect.fn("SessionFamilyStorage.recordBoardDelivery")(
        (delivery: BoardDelivery) =>
          update((document) =>
            document.boardDeliveries?.some((item) => item.turnId === delivery.turnId)
              ? document
              : {
                  ...document,
                  boardDeliveries: [
                    ...(document.boardDeliveries ?? []),
                    document.boardDeliveryPaused?.includes(delivery.recipientSessionId)
                      ? {
                          ...delivery,
                          status: "canceled" as const,
                          issue: "Session explicitly stopped; this board batch will not restart it",
                        }
                      : delivery,
                  ],
                },
          ),
      );
      const updateBoardDelivery = Effect.fn("SessionFamilyStorage.updateBoardDelivery")(
        (turnId: string, status: BoardDelivery["status"], issue?: string) =>
          update((document) => ({
            ...document,
            passiveNotices:
              status === "canceled" || status === "retired"
                ? (document.passiveNotices ?? []).map((notice) =>
                    notice.id === turnId ? { ...notice, delivered: true, text: "" } : notice,
                  )
                : (document.passiveNotices ?? []),
            boardDeliveries: (document.boardDeliveries ?? []).map((item) => {
              if (
                item.turnId !== turnId ||
                !["pending", "admitted", "deferred"].includes(item.status)
              )
                return item;
              return {
                ...Struct.omit(item, ["issue"]),
                status,
                ...(issue ? { issue: issue.slice(0, 2000) } : null),
              };
            }),
          })),
      );
      const setBoardDeliveryPaused = Effect.fn("SessionFamilyStorage.setBoardDeliveryPaused")(
        (sessionId: string, paused: boolean) =>
          update((document) => ({
            ...document,
            passiveNotices: (document.passiveNotices ?? []).map((notice) =>
              paused &&
              document.boardDeliveries?.some(
                (delivery) =>
                  delivery.turnId === notice.id &&
                  delivery.recipientSessionId === sessionId &&
                  ["pending", "deferred"].includes(delivery.status),
              )
                ? { ...notice, delivered: true, text: "" }
                : notice,
            ),
            boardDeliveryPaused: paused
              ? [...new Set([...(document.boardDeliveryPaused ?? []), sessionId])]
              : (document.boardDeliveryPaused ?? []).filter((id) => id !== sessionId),
            boardDeliveries: (document.boardDeliveries ?? []).map((item) =>
              paused &&
              item.recipientSessionId === sessionId &&
              ["pending", "deferred"].includes(item.status)
                ? {
                    ...item,
                    status: "canceled" as const,
                    issue: "Session stopped or failed before board delivery admission",
                  }
                : item,
            ),
          })),
      );
      const authorizeAutoMerge = Effect.fn("SessionFamilyStorage.authorizeAutoMerge")(
        (runId: string, epoch: string, projectPath: string) =>
          update((document) => ({
            ...document,
            autoMergeRequests: (document.autoMergeRequests ?? []).map((item) => {
              if (
                !item.readyToMerge ||
                item.runId !== runId ||
                item.projectPath !== projectPath ||
                !landsByProjectSettings(document, item) ||
                item.state === "landing" ||
                item.state === "landed"
              )
                return item;
              const next = { ...Struct.omit(item, ["outcome"]), epoch };
              if (item.state !== "failed" && item.state !== "canceled") return next;
              // A new attempt joins the merge queue anew.
              return {
                ...Struct.omit(next, ["queuedAt"]),
                state: "ready" as const,
                attempt: (item.attempt ?? 0) + 1,
              };
            }),
          })),
      );
      const retireProjectAutoMerge = Effect.fn("SessionFamilyStorage.retireProjectAutoMerge")(
        (projectPath: string) =>
          update((document) => ({
            ...document,
            // Documents that never recorded auto-merge have no array; never encode undefined.
            autoMergeRequests: (document.autoMergeRequests ?? []).map((item) =>
              item.projectPath === projectPath && item.readyToMerge && item.state !== "landed"
                ? {
                    ...item,
                    readyToMerge: false,
                    ...(item.outcome
                      ? null
                      : {
                          state: "canceled" as const,
                          message: "Project was removed; fresh readiness required",
                        }),
                  }
                : item,
            ),
          })),
      );
      const recordAutoMerge = Effect.fn("SessionFamilyStorage.recordAutoMerge")(
        (request: AutoMergeRequest) =>
          update((document) => {
            const requests = document.autoMergeRequests ?? [];
            const earlier = requests.find((item) => item.id === request.id);
            if (!earlier) return { ...document, autoMergeRequests: [...requests, request] };
            // A task can go on after it declared, for example once its background tests failed.
            const replaces =
              earlier.commit !== request.commit &&
              earlier.state === "pending" &&
              earlier.readyToMerge &&
              earlier.sessionId === request.sessionId &&
              earlier.workspacePath === request.workspacePath &&
              earlier.projectPath === request.projectPath &&
              earlier.runId === request.runId;
            if (!replaces) return document;
            // It stays part of the repair that it was declared for.
            const repair = Struct.pick(earlier, ["repairAttempt", "repairOfRequestId"]);
            return {
              ...document,
              autoMergeRequests: requests.map((item) =>
                item === earlier ? { ...request, ...repair } : item,
              ),
            };
          }),
      );
      const updateAutoMerge = Effect.fn("SessionFamilyStorage.updateAutoMerge")(function* (
        id: string,
        state: AutoMergeRequest["state"],
        message?: string,
        outcome?: AutoMergeOutcome,
        expected?: AutoMergeExpectation,
        readyToMerge?: boolean,
        returned?: MergeReturn,
      ) {
        let applied = false;
        const reportedAt = DateTime.formatIso(yield* DateTime.now);
        yield* update((document) => {
          const request = document.autoMergeRequests?.find((item) => item.id === id);
          if (
            !request ||
            (expected &&
              (request.state !== expected.state ||
                request.attempt !== expected.attempt ||
                (expected.epoch !== undefined && request.epoch !== expected.epoch) ||
                request.readyToMerge !== expected.readyToMerge)) ||
            // A hold that was set just before wins. Giving work back for repair lands nothing.
            (state === "landing" &&
              request.state !== "landing" &&
              !returned &&
              landingHoldReason(document, request.sessionId) !== undefined) ||
            (request.state === state &&
              request.message === message &&
              (readyToMerge === undefined || request.readyToMerge === readyToMerge) &&
              (!outcome || request.outcome))
          )
            return document;
          applied = true;
          const changed = {
            ...Struct.omit(request, ["message"]),
            state,
            readyToMerge: readyToMerge ?? request.readyToMerge,
            // Keep evidence when reconciling an older ready declaration into a terminal state.
            ...(request.settledAt === undefined &&
            (request.state === "ready" || request.state === "landing")
              ? { settledAt: null }
              : null),
          };
          if (message) Object.assign(changed, { message });
          if (outcome) Object.assign(changed, { outcome });
          if (returned) Object.assign(changed, { returned });
          const next = {
            ...document,
            autoMergeRequests: document.autoMergeRequests?.map((item) =>
              item.id === id ? changed : item,
            ),
          };
          // Persist the backend result and its outbox atomically. The original report is
          // untouched; this single quiet system reminder survives source-session resolution.
          if (outcome && !request.outcome && request.coordinatorSessionId) {
            const digest = document.coordinatorDigest ?? [];
            const digestId = `auto-merge:${id}${request.attempt ? `:${request.attempt}` : ""}`;
            if (!digest.some((item) => item.id === digestId))
              next.coordinatorDigest = [
                ...digest,
                {
                  id: digestId,
                  coordinatorSessionId: request.coordinatorSessionId,
                  sessionId: request.sessionId,
                  title: workTitle(document, request.sessionId) ?? `Session ${request.sessionId}`,
                  status: outcome.merged && outcome.resolutionSucceeded ? "completed" : "blocked",
                  summary: autoMergeOutcomeLabel(outcome),
                  autoMergeOutcome: outcome,
                  reportedAt,
                  // A permanent chat finds a failure in its to-dos. An ordinary session that
                  // delegated the work has none, so a failure wakes it.
                  ...(isPermanentChatId(request.coordinatorSessionId) ||
                  (outcome.merged && outcome.resolutionSucceeded)
                    ? { userInputOnly: true }
                    : null),
                },
              ];
          }
          return next;
        });
        return applied;
      });
      const queueAutoMerge = Effect.fn("SessionFamilyStorage.queueAutoMerge")(
        (request: AutoMergeRequest, queuedAt: number) =>
          update((document) => {
            const current = document.autoMergeRequests?.find((item) => item.id === request.id);
            if (
              current?.state !== "ready" ||
              !current.readyToMerge ||
              current.attempt !== request.attempt ||
              current.queuedAt !== undefined
            )
              return document;
            const queued = { ...current, queuedAt, message: "Waiting in the merge queue" };
            return {
              ...document,
              autoMergeRequests: document.autoMergeRequests?.map((item) =>
                item === current ? queued : item,
              ),
            };
          }),
      );
      const addToMergeQueue = Effect.fn("SessionFamilyStorage.addToMergeQueue")(
        (request: AutoMergeRequest) =>
          update((current) => {
            const document = retireTaskReviews(
              current,
              (sessionId) => sessionId === request.sessionId,
            );
            return {
              ...document,
              autoMergeRequests: [
                ...(document.autoMergeRequests ?? []).map((item) =>
                  item.workspacePath === request.workspacePath &&
                  item.readyToMerge &&
                  (item.state === "ready" || item.state === "pending")
                    ? {
                        ...item,
                        readyToMerge: false,
                        state: "canceled" as const,
                        message: "The user added this work to the merge queue",
                        settledAt: item.settledAt ?? null,
                      }
                    : item,
                ),
                request,
              ],
            };
          }),
      );
      const unqueueAutoMerge = Effect.fn("SessionFamilyStorage.unqueueAutoMerge")(function* (
        request: AutoMergeRequest,
        { runId, epoch }: Pick<AutoMergeRequest, "runId" | "epoch">,
      ) {
        let applied = false;
        yield* update((document) => {
          const current = document.autoMergeRequests?.find((item) => item.id === request.id);
          if (
            current?.state !== "ready" ||
            !current.readyToMerge ||
            current.attempt !== request.attempt ||
            current.queuedAt === undefined ||
            !onFastTrack(document, current.sessionId) ||
            landingHoldReason(document, current.sessionId) !== undefined
          )
            return document;
          applied = true;
          const fastTracked = {
            // A repair of an earlier landing became ordinary work when it joined the queue.
            ...Struct.omit(current, [
              "queuedAt",
              "stopNoticeId",
              "repairAttempt",
              "repairOfRequestId",
            ]),
            runId,
            epoch,
            message: "Merging on the fast track",
          };
          return {
            ...document,
            autoMergeRequests: document.autoMergeRequests?.map((item) =>
              item === current ? fastTracked : item,
            ),
          };
        });
        return applied;
      });
      const recordMergeQueueStop = Effect.fn("SessionFamilyStorage.recordMergeQueueStop")(
        (requestIds: ReadonlyArray<string>, notice: CoordinatorDigestItem) =>
          update((document) => {
            const affected = (document.autoMergeRequests ?? []).filter((item) =>
              requestIds.includes(item.id),
            );
            if (affected.every((item) => item.stopNoticeId === notice.id)) return document;
            const told = affected.some((item) => item.stopNoticeId === notice.id);
            return {
              ...document,
              autoMergeRequests: document.autoMergeRequests?.map((item) =>
                affected.includes(item) ? { ...item, stopNoticeId: notice.id } : item,
              ),
              ...(told
                ? null
                : { coordinatorDigest: [...(document.coordinatorDigest ?? []), notice] }),
            };
          }),
      );
      const recordNotice = Effect.fn("SessionFamilyStorage.recordNotice")(
        (notice: CoordinatorDigestItem) =>
          update((document) => {
            const digest = document.coordinatorDigest ?? [];
            return digest.some(({ id }) => id === notice.id)
              ? document
              : { ...document, coordinatorDigest: [...digest, notice] };
          }),
      );
      const clearMergeQueueStops = Effect.fn("SessionFamilyStorage.clearMergeQueueStops")(
        (noticeIds: ReadonlyArray<string>) =>
          update((document) => ({
            ...document,
            ...(document.coordinatorDigest && {
              coordinatorDigest: document.coordinatorDigest.filter(
                (item) => !noticeIds.includes(item.id),
              ),
            }),
            ...(document.autoMergeRequests && {
              autoMergeRequests: document.autoMergeRequests.map((item) =>
                item.stopNoticeId !== undefined && noticeIds.includes(item.stopNoticeId)
                  ? Struct.omit(item, ["stopNoticeId"])
                  : item,
              ),
            }),
          })),
      );
      const invalidateAutoMerge = Effect.fn("SessionFamilyStorage.invalidateAutoMerge")(
        (workspacePath: string, id?: string, message?: string, admittingSessionId?: string) =>
          update((current) => {
            const document = admittingSessionId
              ? retireTaskReviews(current, (sessionId) => sessionId === admittingSessionId, true)
              : current;
            const requests = document.autoMergeRequests?.map((item) => {
              if (item.workspacePath !== workspacePath || (id && item.id !== id)) return item;
              if (item.readyToMerge && item.state !== "landed")
                return {
                  ...item,
                  readyToMerge: false,
                  state: "canceled" as const,
                  message: message ?? "New input invalidated merge readiness",
                  // A queued/parked legacy automatic landing had already settled.
                  ...(item.settledAt === undefined &&
                  (item.state === "ready" || item.state === "landing")
                    ? { settledAt: null }
                    : null),
                };
              // The repair predecessor already gave up Git permission. Retain a later
              // explicit cancellation instead of leaving its temporary repair status behind.
              return id &&
                message &&
                item.state === "canceled" &&
                item.settledAt !== undefined &&
                !item.outcome &&
                item.message !== message
                ? { ...item, message }
                : item;
            });
            return requests?.some((item, i) => item !== document.autoMergeRequests?.[i])
              ? { ...document, autoMergeRequests: requests }
              : document;
          }),
      );
      const recordCompletion = Effect.fn("SessionFamilyStorage.recordCompletion")(
        (item: CompletionInboxItem, digest?: CoordinatorDigestItem) =>
          update((document) => {
            // A delivery pass can outlive the source or recipient's Resolve.
            // Its retained turn is not permission to recreate a result or wake.
            if (document.retainedResolution?.turns.some((turn) => turn.turnId === item.id))
              return document;
            const inbox = document.completionInbox ?? [];
            const existing = inbox.find((entry) => entry.id === item.id);
            if (existing) {
              // Repair a crash/older summary-only record before settling its source.
              if (
                existing.resultMessageRef ||
                existing.resultText ||
                (!item.resultMessageRef && !item.resultText)
              )
                return document;
              return {
                ...document,
                completionInbox: inbox.map((entry) =>
                  entry.id === item.id
                    ? {
                        ...entry,
                        ...(item.resultMessageRef
                          ? { resultMessageRef: item.resultMessageRef }
                          : { resultText: item.resultText }),
                      }
                    : entry,
                ),
              };
            }
            return {
              ...document,
              completionInbox: [...inbox, item],
              coordinatorDigest:
                !digest || document.coordinatorDigest?.some((existing) => existing.id === item.id)
                  ? (document.coordinatorDigest ?? [])
                  : [...(document.coordinatorDigest ?? []), digest],
            };
          }),
      );
      const closeResolvedCompletions = Effect.fn("SessionFamilyStorage.closeResolvedCompletions")(
        (sessionIds: ReadonlyArray<string>) =>
          update((current) => {
            const document = retireTaskReviews(current, (sessionId) =>
              sessionIds.includes(sessionId),
            );
            const closed = new Set(
              (document.completionInbox ?? [])
                .filter((item) => sessionIds.includes(item.sessionId) && !item.closed)
                .map((item) => item.id),
            );
            if (!closed.size) return document;
            // The review is over, but a result still on its way to its caller stays queued.
            return {
              ...document,
              completionInbox: document.completionInbox?.map((item) =>
                closed.has(item.id) ? { ...item, closed: true } : item,
              ),
              coordinatorDigest: document.coordinatorDigest?.filter(
                (item) => !closed.has(item.id) || !item.id.startsWith(STALL_PREFIX),
              ),
            };
          }),
      );
      const recordTurn = Effect.fn("SessionFamilyStorage.recordTurn")((turn: FamilyTurn) =>
        update((document) => ({
          ...document,
          turns: document.turns.some((item) => item.turnId === turn.turnId)
            ? document.turns
            : [...document.turns, turn],
        })),
      );
      // The binding is already durable. Keep the historical purpose and provenance, but
      // move (never copy) the launch and its review hold. Replaying after a crash is safe.
      const handoffOwnership = Effect.fn("SessionFamilyStorage.handoffOwnership")(
        (sourceId: string, successorId: string) =>
          update((current) => {
            const document = retireTaskReviews(current, (id) => id === sourceId);
            const purpose = document.sessionPurposes?.find((item) => item.sessionId === sourceId);
            const parent = document.sessionParents?.find((item) => item.sessionId === sourceId);
            return {
              ...document,
              ...(purpose &&
              !document.sessionPurposes?.some((item) => item.sessionId === successorId)
                ? {
                    sessionPurposes: [
                      ...(document.sessionPurposes ?? []),
                      { ...Struct.omit(purpose, ["subjectIntegration"]), sessionId: successorId },
                    ],
                  }
                : null),
              ...(parent && !document.sessionParents?.some((item) => item.sessionId === successorId)
                ? {
                    sessionParents: [
                      ...(document.sessionParents ?? []),
                      { ...parent, sessionId: successorId },
                    ],
                  }
                : null),
              ...(document.completionInbox
                ? {
                    completionInbox: document.completionInbox.map((item) =>
                      item.sessionId === sourceId && item.kind === "agent-review" && !item.closed
                        ? { ...item, sessionId: successorId }
                        : item,
                    ),
                  }
                : null),
              spawnedSessions: document.spawnedSessions.map((spawn) =>
                spawn.sessionId === sourceId
                  ? { ...Struct.omit(spawn, ["lastReport"]), sessionId: successorId }
                  : spawn,
              ),
            };
          }),
      );
      const registerPurpose = Effect.fn("SessionFamilyStorage.registerPurpose")(
        (relationship: SessionRelationship) =>
          update((document) =>
            document.sessionPurposes?.some((item) => item.sessionId === relationship.sessionId)
              ? document
              : {
                  ...document,
                  sessionPurposes: [...(document.sessionPurposes ?? []), relationship],
                },
          ),
      );
      const setPurpose = Effect.fn("SessionFamilyStorage.setPurpose")(function* (
        input: SessionPurposeTransition,
      ) {
        const now = DateTime.formatIso(yield* DateTime.now);
        let result: SessionPurposeTransitionResult = {
          previousPurpose: "user",
          changed: false,
          retired: [],
          adoptedTurnIds: [],
          canceledAutoMergeIds: [],
        };
        yield* update((current) => {
          const previousPurpose = sessionPurpose(current, input.sessionId);
          const document =
            previousPurpose !== input.purpose
              ? retireTaskReviews(current, (sessionId) => sessionId === input.sessionId)
              : current;
          result = { ...result, previousPurpose };
          if (previousPurpose === input.purpose) return document;
          const existing = document.sessionPurposes?.find(
            (item) => item.sessionId === input.sessionId,
          );
          // Legacy sessions have no record and read as User Sessions created as such.
          const base: SessionRelationship = existing ?? {
            sessionId: input.sessionId,
            projectPath: input.projectPath,
            purpose: "user",
            createdPurpose: "user",
          };
          const relationship: SessionRelationship =
            input.purpose === "user"
              ? {
                  ...Struct.omit(base, ["delegatedBySessionId"]),
                  purpose: "user",
                  movedToUserAt: now,
                }
              : {
                  ...Struct.omit(base, ["movedToUserAt"]),
                  purpose: "delegated",
                  delegatedBySessionId: input.owner?.requester?.sessionId ?? null,
                };
          const sessionPurposes = existing
            ? (document.sessionPurposes ?? []).map((item) =>
                item.sessionId === input.sessionId ? relationship : item,
              )
            : [...(document.sessionPurposes ?? []), relationship];
          if (input.purpose === "user") {
            const retired = document.turns.filter(
              (turn) => turn.sessionId === input.sessionId && !turn.reported,
            );
            // Retire in-flight permission as well, so transferring back cannot revive it.
            const canceled = (document.autoMergeRequests ?? []).filter(
              (item) =>
                item.sessionId === input.sessionId &&
                (item.state === "landing" ||
                  (item.readyToMerge && (item.state === "pending" || item.state === "ready"))),
            );
            result = {
              ...result,
              changed: true,
              retired,
              canceledAutoMergeIds: canceled.map((item) => item.id),
            };
            return {
              ...document,
              sessionPurposes,
              ...(canceled.length
                ? {
                    autoMergeRequests: document.autoMergeRequests?.map((item) =>
                      canceled.includes(item)
                        ? {
                            ...item,
                            readyToMerge: false,
                            state: "canceled" as const,
                            message:
                              "Moved to My sessions, which only the user merges or adds to the merge queue",
                          }
                        : item,
                    ),
                  }
                : null),
              // Retire existing assignment obligations without interrupting Pi or deleting provenance.
              turns: document.turns.map((turn) =>
                turn.sessionId === input.sessionId ? { ...turn, reported: true } : turn,
              ),
              spawnedSessions: document.spawnedSessions.map((spawn) =>
                spawn.sessionId === input.sessionId
                  ? {
                      ...Struct.omit(spawn, ["landingHold", "fastTrack"]),
                      reportDelivered: true,
                      handoffSettled: true,
                    }
                  : spawn,
              ),
            };
          }
          const owner = input.owner;
          // One obligation per turn: work already owed to someone keeps that owner.
          const adopted =
            owner && owner.resultDelivery !== "ignore"
              ? owner.turnIds.filter((id) => !document.turns.some((turn) => turn.turnId === id))
              : [];
          result = { ...result, changed: true, adoptedTurnIds: adopted };
          const spawn = document.spawnedSessions.find((item) => item.sessionId === input.sessionId);
          const requester = owner?.requester;
          return {
            ...document,
            sessionPurposes,
            turns: [
              ...document.turns,
              ...adopted.map((turnId): FamilyTurn => ({
                sessionId: input.sessionId,
                senderSessionId: owner!.sessionId,
                turnId,
                requestMessageId: turnId,
                threadId: turnId,
                reported: false,
                resultDelivery: owner!.resultDelivery,
                adopted: true,
              })),
            ],
            spawnedSessions: !requester
              ? document.spawnedSessions
              : spawn
                ? document.spawnedSessions.map((item) =>
                    item === spawn
                      ? {
                          ...item,
                          requester,
                          resultDelivery: owner.resultDelivery,
                          reportDelivered: false,
                          handoffSettled: true,
                        }
                      : item,
                  )
                : [
                    ...document.spawnedSessions,
                    {
                      sessionId: input.sessionId,
                      ...(owner.title ? { title: owner.title.slice(0, 500) } : null),
                      projectPath: input.projectPath,
                      workingDirectory: owner.workingDirectory,
                      requester,
                      reportDelivered: false,
                      // Adopted turns are not the initial handoff; nothing to recover on restart.
                      handoffSettled: true,
                      launchedAt: now,
                      resultDelivery: owner.resultDelivery,
                    },
                  ],
          };
        });
        return result;
      });
      const registerParent = Effect.fn("SessionFamilyStorage.registerParent")(
        (parent: SessionParent) =>
          update((document) => {
            const existing = document.sessionParents?.find(
              (item) => item.sessionId === parent.sessionId,
            );
            return existing?.parentSessionId === parent.parentSessionId
              ? document
              : {
                  ...document,
                  sessionParents: [...(document.sessionParents ?? []), parent],
                };
          }),
      );
      const ownsLanding = (
        document: SessionFamilyDocument,
        spawn: SpawnedSession,
        projectChatId: string,
      ) =>
        isProjectChatDelegation(
          document,
          {
            sessionId: spawn.sessionId,
            projectPath: spawn.projectPath,
            workspacePath: spawn.workingDirectory,
          },
          projectChatId,
        );
      /** Why this Project Chat cannot decide now how the session's work lands. */
      const landingControlProblem = (
        document: SessionFamilyDocument,
        spawn: SpawnedSession | undefined,
        projectChatId: string,
      ) =>
        !spawn || !ownsLanding(document, spawn, projectChatId)
          ? "Only the Project Chat that delegated a session can decide how its work lands."
          : spawn.workingDirectory === spawn.projectPath
            ? "The session has no worktree, so nothing of it lands."
            : // The queue's own `landing` means that the session repairs its work.
              document.autoMergeRequests?.some(
                  (item) =>
                    item.sessionId === spawn.sessionId &&
                    item.state === "landing" &&
                    item.queuedAt === undefined,
                )
              ? "Cake is already landing its work."
              : undefined;
      const setFastTrack = Effect.fn("SessionFamilyStorage.setFastTrack")(function* (
        sessionId: string,
        projectChatId: string,
        enabled: boolean,
      ) {
        let problem: string | undefined;
        yield* update((document) => {
          const spawn = document.spawnedSessions.find((item) => item.sessionId === sessionId);
          problem = landingControlProblem(document, spawn, projectChatId);
          if (problem !== undefined || (spawn?.fastTrack ?? false) === enabled) return document;
          return {
            ...document,
            spawnedSessions: document.spawnedSessions.map((item) =>
              item !== spawn
                ? item
                : enabled
                  ? { ...item, fastTrack: true as const }
                  : Struct.omit(item, ["fastTrack"]),
            ),
          };
        });
        return problem;
      });
      const holdLanding = Effect.fn("SessionFamilyStorage.holdLanding")(function* (
        sessionId: string,
        projectChatId: string,
        reason: string,
      ) {
        let problem: string | undefined;
        yield* update((document) => {
          const spawn = document.spawnedSessions.find((item) => item.sessionId === sessionId);
          problem =
            landingControlProblem(document, spawn, projectChatId) ??
            (spawn?.landingHold === "agent-review"
              ? "It is already on hold for your review. Release that first."
              : undefined);
          if (problem !== undefined) return document;
          return {
            ...document,
            spawnedSessions: document.spawnedSessions.map((item) =>
              item === spawn ? { ...item, landingHold: { reason } } : item,
            ),
            // Work that finished without readiness waits for Project Chat now, not for the user.
            ...(document.sessionPurposes && {
              sessionPurposes: document.sessionPurposes.map((item) =>
                item.sessionId === sessionId && item.taskCompletion
                  ? Struct.omit(item, ["taskCompletion"])
                  : item,
              ),
            }),
          };
        });
        return problem;
      });
      const releaseLanding = Effect.fn("SessionFamilyStorage.releaseLanding")(function* (
        sessionId: string,
        projectChatId: string,
      ) {
        let released: { readonly freshReadinessRequired: boolean } | undefined;
        yield* update((document) => {
          const spawn = document.spawnedSessions.find((item) => item.sessionId === sessionId);
          if (!spawn?.landingHold || !ownsLanding(document, spawn, projectChatId)) return document;
          const working = document.turns.some(
            (turn) => turn.sessionId === sessionId && !turn.outcome,
          );
          const spawnedSessions = document.spawnedSessions.map((item) =>
            item === spawn ? Struct.omit(item, ["landingHold"]) : item,
          );
          if (spawn.landingHold !== "agent-review") {
            const latest = document.autoMergeRequests?.findLast(
              (item) => item.sessionId === sessionId,
            );
            released = {
              freshReadinessRequired:
                !working &&
                !(
                  latest &&
                  (latest.state === "landing" ||
                    latest.state === "landed" ||
                    (latest.readyToMerge &&
                      (latest.state === "pending" || latest.state === "ready")))
                ),
            };
            return {
              ...document,
              spawnedSessions,
              // What ended during the hold is Project Chat's to continue, not the user's to review.
              ...(document.autoMergeRequests && {
                autoMergeRequests: document.autoMergeRequests.map((item) =>
                  item.sessionId === sessionId && item.state === "canceled"
                    ? { ...item, reviewSuperseded: true }
                    : item,
                ),
              }),
            };
          }
          if (
            working ||
            // A reply may already have reached Project Chat before the delivery receipt
            // retires its obligation. The completion record precedes that delivery.
            (!spawn.handoffSettled &&
              !document.completionInbox?.some(
                (item) =>
                  item.sessionId === sessionId &&
                  item.coordinatorSessionId === projectChatId &&
                  item.kind === "agent-review",
              ))
          )
            return document;
          released = { freshReadinessRequired: true };
          return {
            ...document,
            spawnedSessions,
            completionInbox: (document.completionInbox ?? []).map((item) =>
              item.sessionId === sessionId &&
              item.coordinatorSessionId === projectChatId &&
              item.kind === "agent-review"
                ? { ...item, closed: true }
                : item,
            ),
          };
        });
        return released;
      });
      const registerSpawn = Effect.fn("SessionFamilyStorage.registerSpawn")(
        (session: SpawnedSession) =>
          update((document) => ({
            ...document,
            spawnedSessions: document.spawnedSessions.some(
              (item) => item.sessionId === session.sessionId,
            )
              ? document.spawnedSessions
              : [...document.spawnedSessions, session],
          })),
      );
      const settledTurn = (
        turn: FamilyTurn,
        outcome: "complete" | "failed" | "aborted",
        report: SessionCompletionReport | undefined,
        stop: TurnStop | undefined,
        answeredTurnIds: ReadonlyArray<string> | undefined,
        landingHold?: FamilyTurn["landingHold"],
      ): FamilyTurn => {
        const evidence =
          outcome !== "complete" || turn.report?.outcome === "result"
            ? (report ?? turn.report)
            : (turn.report ?? report);
        const source =
          report?.resultMessageRef && (outcome === "failed" || !turn.report?.resultMessageRef)
            ? report.resultMessageRef
            : undefined;
        return {
          ...turn,
          outcome,
          ...(landingHold ? { landingHold } : null),
          ...(answeredTurnIds ? { answeredTurnIds } : null),
          // The settled answer and its source are one piece of evidence.
          ...(evidence
            ? { report: { ...evidence, ...(source ? { resultMessageRef: source } : null) } }
            : null),
          ...(stop && outcome === "aborted" ? { stop } : null),
        };
      };
      const recordReport = Effect.fn("SessionFamilyStorage.recordReport")(
        (turnId: string, report: SessionCompletionReport) =>
          update((document) => {
            const attach = (turn: FamilyTurn) =>
              turn.turnId === turnId &&
              !turn.reported &&
              (!turn.report || turn.report.outcome === "result") &&
              turn.outcome === undefined
                ? { ...turn, report }
                : turn;
            const retained = document.retainedResolution;
            return {
              ...document,
              turns: document.turns.map(attach),
              ...(retained
                ? { retainedResolution: { ...retained, turns: retained.turns.map(attach) } }
                : null),
            };
          }),
      );
      const settleTurn = Effect.fn("SessionFamilyStorage.settleTurn")(function* (
        turnId: string,
        outcome: "complete" | "failed" | "aborted",
        report?: SessionCompletionReport,
        stop?: TurnStop,
        projectTask?: ProjectTaskSettlement,
        answeredTurnIds?: ReadonlyArray<string>,
      ) {
        const settledAt = projectTask ? DateTime.formatIso(yield* DateTime.now) : undefined;
        yield* update((document) => {
          const retained = document.retainedResolution;
          const parked = retained?.turns.find((item) => item.turnId === turnId);
          if (retained && parked) {
            if (parked.outcome !== undefined) return document;
            // Retain late Pi evidence, but never run readiness, delivery or review
            // transitions on a turn that Resolve already removed from the live queue.
            return {
              ...document,
              retainedResolution: {
                ...retained,
                turns: retained.turns.map((item) =>
                  item === parked
                    ? settledTurn(item, outcome, report, stop, answeredTurnIds)
                    : item,
                ),
              },
            };
          }
          const turn = document.turns.find((item) => item.turnId === turnId);
          const request =
            projectTask &&
            document.autoMergeRequests?.find(
              (item) => item.id === turnId && item.state === "pending" && item.readyToMerge,
            );
          const ready =
            projectTask?.mergeReady &&
            outcome === "complete" &&
            turn?.report?.outcome !== "failed" &&
            turn?.report?.outcome !== "blocked";
          const owner =
            projectTask &&
            document.sessionPurposes?.find(
              (item) => item.sessionId === projectTask.sessionId && item.purpose === "delegated",
            );
          const spawn =
            owner &&
            document.spawnedSessions.find(
              (item) =>
                item.sessionId === owner.sessionId && item.projectPath === owner.projectPath,
            );
          // One answer can settle several messages, and the readiness is bound to one of them. The
          // others then don't lack it. That one's own settlement decides whether it holds.
          const declaredTogether =
            ready &&
            document.autoMergeRequests?.some(
              (item) =>
                item.id !== turnId &&
                answeredTurnIds?.includes(item.id) &&
                item.sessionId === projectTask.sessionId &&
                item.workspacePath === projectTask.workspacePath &&
                item.readyToMerge,
            );
          // A response obligation isn't itself an assignment. Only the original launch or
          // work explicitly adopted in flight owns implicit non-mergeable task completion.
          const finalResult =
            !turn?.report || turn.report.outcome === "result"
              ? report?.outcome === "result"
              : turn.report.outcome === "completed";
          // A held result is delivered normally, but never creates a missing-readiness
          // review for the human. Releasing later cannot resurrect that review on restart.
          const hold =
            spawn &&
            turn?.senderSessionId === spawn.requester.sessionId &&
            projectTask?.workspacePath === spawn.workingDirectory
              ? spawn.landingHold
              : undefined;
          const landingHold = hold === "agent-review" ? hold : undefined;
          const taskCompletion =
            !landingHold &&
            // Lost work is no finished work that waits. It needs somebody now.
            !(hold && outcome === "complete") &&
            !projectTask?.followed &&
            !declaredTogether &&
            (!request || !ready) &&
            projectTask &&
            settledAt &&
            owner &&
            spawn &&
            turn &&
            // An explicit final launch report can reach its owner before the turn settles.
            // A withdrawn or retired obligation is not evidence of a completed handoff.
            (!turn.reported ||
              (turn.report?.outcome === "completed" &&
                spawn.handoffSettled &&
                spawn.reportDelivered)) &&
            !turn.outcome &&
            turn.sessionId === owner.sessionId &&
            turn.senderSessionId === spawn.requester.sessionId &&
            (owner.delegatedBySessionId === undefined ||
              owner.delegatedBySessionId === turn.senderSessionId) &&
            (turn.adopted || turn.requestMessageId === spawn.sessionId) &&
            ((outcome === "complete" && finalResult) ||
              (outcome === "failed" && projectTask.workLost))
              ? { turnId, settledAt, workspacePath: projectTask.workspacePath }
              : undefined;
          return {
            ...document,
            ...(request && document.autoMergeRequests
              ? {
                  autoMergeRequests: document.autoMergeRequests.map((item) =>
                    item !== request
                      ? item
                      : ready && settledAt
                        ? { ...Struct.omit(item, ["message"]), state: "ready" as const, settledAt }
                        : {
                            ...item,
                            state: "canceled" as const,
                            readyToMerge: false,
                            message: "Task turn did not complete successfully",
                            // The other messages of its answer relied on it, so it needs a review.
                            ...(settledAt && answeredTurnIds && answeredTurnIds.length > 1
                              ? { settledAt }
                              : null),
                          },
                  ),
                }
              : null),
            ...(taskCompletion && document.sessionPurposes
              ? {
                  sessionPurposes: document.sessionPurposes.map((item) =>
                    item === owner ? { ...item, taskCompletion } : item,
                  ),
                }
              : null),
            turns: document.turns.flatMap((turn) =>
              turn.turnId !== turnId || turn.outcome !== undefined
                ? [turn]
                : turn.reported
                  ? []
                  : [settledTurn(turn, outcome, report, stop, answeredTurnIds, landingHold)],
            ),
          };
        });
      });
      const pendingResponseRequest = Effect.fn("SessionFamilyStorage.pendingResponseRequest")((
        sessionId: string,
        executingTurnIds: ReadonlyArray<string>,
        threadId?: string,
        requestMessageId?: string,
        senderSessionId?: string,
      ) => {
        const executing = new Set(executingTurnIds);
        const explicitlyCorrelated = threadId !== undefined || requestMessageId !== undefined;
        return state().pipe(
          Effect.map((document) =>
            [...document.turns]
              .reverse()
              .find(
                (turn) =>
                  turn.sessionId === sessionId &&
                  (senderSessionId === undefined || turn.senderSessionId === senderSessionId) &&
                  !turn.reported &&
                  (executing.has(turn.turnId) ||
                    (explicitlyCorrelated && turn.outcome !== undefined)) &&
                  (threadId === undefined || turn.threadId === threadId) &&
                  (requestMessageId === undefined || turn.requestMessageId === requestMessageId),
              ),
          ),
        );
      });
      const prepareResponse = Effect.fn("SessionFamilyStorage.prepareResponse")(function* (
        sessionId: string,
        targetSessionId: string,
        requestMessageId: string,
        responseMessageId: string,
        executingTurnIds: ReadonlyArray<string>,
      ) {
        let matched = false;
        const executing = new Set(executingTurnIds);
        yield* update((document) => {
          const requestedTurn = document.turns.find(
            (turn) =>
              turn.sessionId === sessionId &&
              turn.senderSessionId === targetSessionId &&
              turn.requestMessageId === requestMessageId &&
              !turn.reported,
          );
          if (!requestedTurn) return document;
          matched = true;
          // One model response covers all requests from this sender that Pi consumed into
          // the same run. Keep queued requests and requests from other family members open.
          const coversExecutingInputs = executing.has(requestedTurn.turnId);
          return {
            ...document,
            turns: document.turns.map((turn) => {
              const isRequestedTurn = turn === requestedTurn;
              const isCoveredExecutingInput =
                coversExecutingInputs &&
                turn.sessionId === sessionId &&
                turn.senderSessionId === targetSessionId &&
                !turn.reported &&
                executing.has(turn.turnId);
              if (!isRequestedTurn && !isCoveredExecutingInput) return turn;
              return {
                ...turn,
                replyMessageIds: [...(turn.replyMessageIds ?? []), responseMessageId],
              };
            }),
          };
        });
        return matched;
      });
      const confirmResponse = Effect.fn("SessionFamilyStorage.confirmResponse")(
        (responseMessageId: string) =>
          update((document) => {
            const answered = document.turns.filter((turn) =>
              turn.replyMessageIds?.includes(responseMessageId),
            );
            return {
              ...document,
              turns: document.turns.flatMap((turn) =>
                answered.includes(turn)
                  ? turn.outcome
                    ? []
                    : [{ ...turn, reported: true }]
                  : [turn],
              ),
              spawnedSessions: settleHandoffs(document.spawnedSessions, answered, () => true),
            };
          }),
      );
      const markNoticeAttempt = Effect.fn("SessionFamilyStorage.markNoticeAttempt")(
        (turnId: string, deliveryTurnId: string) =>
          update((document) => ({
            ...document,
            turns: document.turns.map((turn) =>
              turn.turnId === turnId ? { ...turn, deliveryTurnId } : turn,
            ),
          })),
      );
      const recordLastMessage = Effect.fn("SessionFamilyStorage.recordLastMessage")(
        (turnId: string, text: string) =>
          update((document) => ({
            ...document,
            turns: document.turns.map((turn) =>
              turn.turnId === turnId && turn.lastMessage === undefined
                ? { ...turn, lastMessage: text }
                : turn,
            ),
          })),
      );
      const markNoticeFailure = Effect.fn("SessionFamilyStorage.markNoticeFailure")(
        (turnId: string, message: string) =>
          update((document) => ({
            ...document,
            turns: document.turns.map((turn) =>
              turn.turnId === turnId && !turn.reported
                ? {
                    ...turn,
                    deliveryError: message.slice(0, 2000),
                    deliveryFailureCount: (turn.deliveryFailureCount ?? 0) + 1,
                  }
                : turn,
            ),
          })),
      );
      const retryNoticeDelivery = Effect.fn("SessionFamilyStorage.retryNoticeDelivery")(
        (recipientSessionId: string, turnId: string) =>
          update((document) => ({
            ...document,
            turns: document.turns.map((turn) => {
              if (turn.turnId !== turnId || turn.senderSessionId !== recipientSessionId)
                return turn;
              const { deliveryError: _error, deliveryFailureCount: _failures, ...rest } = turn;
              return rest;
            }),
          })),
      );
      const withoutNotice = (
        document: SessionFamilyDocument,
        turnId: string,
      ): SessionFamilyDocument => ({
        ...document,
        turns: document.turns.filter((turn) => turn.turnId !== turnId),
        spawnedSessions: settleHandoffs(
          document.spawnedSessions,
          document.turns.filter((turn) => turn.turnId === turnId && turn.outcome !== undefined),
          (turn) =>
            Boolean(
              turn.report &&
              (turn.outcome === "complete" ||
                (turn.outcome === "failed" && turn.report.outcome === "failed")),
            ),
        ),
      });
      const withLaunchReport = (
        spawnedSessions: SessionFamilyDocument["spawnedSessions"],
        sessionId: string,
        report: CakeChatLaunchReport,
      ) =>
        spawnedSessions.map((spawn) =>
          spawn.sessionId === sessionId
            ? {
                ...spawn,
                // A digest line may be longer. It must not make its own delivery fail.
                lastReport: { ...report, summary: report.summary.slice(0, 500) },
              }
            : spawn,
        );
      const fenceResolution = Effect.fn("SessionFamilyStorage.fenceResolution")(
        (sessionIds: readonly string[], pending: boolean, resolvedBy?: string) =>
          update((current) => {
            const ids = new Set(sessionIds);
            // Whoever is not resolved along with a session still hears how its request ended.
            const document = pending
              ? current
              : {
                  ...current,
                  turns: current.turns.map((turn) =>
                    turn.reported || turn.outcome || !ids.has(turn.sessionId)
                      ? turn
                      : resolvedBy !== undefined && resolvedBy === turn.senderSessionId
                        ? settledTurn(
                            turn,
                            "aborted",
                            undefined,
                            { by: "session", sessionId: resolvedBy, title: "its requester" },
                            undefined,
                          )
                        : settledTurn(turn, "aborted", RESOLVED_UNANSWERED, undefined, undefined),
                  ),
                };
            const fence = new Set(document.pendingWithdrawals);
            for (const id of ids) {
              if (pending) fence.add(id);
              else fence.delete(id);
            }
            const turns = document.turns.filter(
              (turn) => !turn.reported && ids.has(turn.sessionId) && ids.has(turn.senderSessionId),
            );
            const reports = (document.deferredReferences ?? []).filter((item) =>
              ids.has(item.recipientSessionId),
            );
            const notices = (document.passiveNotices ?? []).filter(
              (item) => !item.delivered && ids.has(item.recipientSessionId),
            );
            // What another session still owes a resolved one is settled when its batch is due.
            const digest = (document.coordinatorDigest ?? []).filter((item) =>
              item.coordinatorSessionId !== undefined && ids.has(item.coordinatorSessionId)
                ? ids.has(item.sessionId) || !isOwedResult(item)
                : ids.has(item.sessionId) && item.id.startsWith(STALL_PREFIX),
            );
            const retained = document.retainedResolution;
            return {
              ...document,
              pendingWithdrawals: [...fence],
              // The scanner may not have staged all existing Workboard entries.
              // Explicit user resumption already retires that unstaged suffix.
              ...(document.families.some((family) => ids.has(family.parentSessionId))
                ? {
                    boardDeliveryPaused: [
                      ...new Set([...(document.boardDeliveryPaused ?? []), ...ids]),
                    ],
                  }
                : null),
              ...(turns.length || reports.length || notices.length || digest.length
                ? {
                    retainedResolution: {
                      turns: [...(retained?.turns ?? []), ...turns],
                      deferredReferences: [...(retained?.deferredReferences ?? []), ...reports],
                      passiveNotices: [...(retained?.passiveNotices ?? []), ...notices],
                      coordinatorDigest: [...(retained?.coordinatorDigest ?? []), ...digest],
                    },
                  }
                : null),
              turns: document.turns.filter((turn) => !turns.includes(turn)),
              spawnedSessions: settleHandoffs(document.spawnedSessions, turns, () => false),
              ...(document.deferredReferences && {
                deferredReferences: document.deferredReferences.filter(
                  (item) => !reports.includes(item),
                ),
              }),
              ...(document.passiveNotices && {
                passiveNotices: document.passiveNotices.filter((item) => !notices.includes(item)),
              }),
              ...(document.coordinatorDigest && {
                coordinatorDigest: document.coordinatorDigest.filter(
                  (item) => !digest.includes(item),
                ),
              }),
              ...(document.updateBatches && {
                updateBatches: document.updateBatches.filter(
                  (item) => !ids.has(item.recipientSessionId),
                ),
              }),
              ...(document.boardDeliveries && {
                boardDeliveries: document.boardDeliveries.map((item) =>
                  ids.has(item.recipientSessionId) &&
                  ["pending", "admitted", "deferred"].includes(item.status)
                    ? {
                        ...item,
                        status: "retired" as const,
                        issue: "Session resolved; this batch will not replay",
                      }
                    : item,
                ),
              }),
            };
          }),
      );
      const completeNotice = Effect.fn("SessionFamilyStorage.completeNotice")((turnId: string) =>
        update((document) => withoutNotice(document, turnId)),
      );
      const claimReportDelivery = Effect.fn("SessionFamilyStorage.claimReportDelivery")(function* (
        turnId: string,
      ) {
        let claimed: FamilyTurn | undefined;
        yield* update((document) => {
          claimed = undefined;
          const turn = document.turns.find(
            (item) => item.turnId === turnId && item.outcome !== undefined && !item.reported,
          );
          if (
            !turn ||
            (document.pendingWithdrawals?.includes(turn.sessionId) && isWithdrawableRequest(turn))
          )
            return document;
          const ref = turn.report?.resultMessageRef;
          if (
            ref !== undefined &&
            document.completionInbox?.some(
              (item) =>
                item.id !== turnId &&
                item.sessionId === turn.sessionId &&
                item.coordinatorSessionId === turn.senderSessionId &&
                item.resultMessageRef === ref,
            )
          )
            return withoutNotice(document, turnId);
          const together = document.turns.filter((item) => sharesAnswer(turn, item));
          // Turns settle one by one. The next pass sees what the last of them asked for.
          if (together.some((item) => item.outcome === undefined)) return document;
          const { owner, covered } = answerOwner(together);
          if (!covered.includes(turn)) claimed = turn;
          if (!covered.length) return document;
          const resultDelivery = strongestResultDelivery(
            [owner, ...covered].map((item) => item.resultDelivery),
          );
          const kept = { ...owner, resultDelivery };
          if (turn === owner) claimed = kept;
          const settled = covered.reduce(
            (next, item) => withoutNotice(next, item.turnId),
            document,
          );
          return {
            ...settled,
            turns: settled.turns.map((item) => (item === owner ? kept : item)),
          };
        });
        return claimed;
      });
      const digestNotice = Effect.fn("SessionFamilyStorage.digestNotice")(
        (turnId: string, item: CoordinatorDigestItem) =>
          update((document) => {
            if (!document.turns.some((turn) => turn.turnId === turnId && !turn.reported))
              return document;
            const settled = withoutNotice(document, turnId);
            const digest = document.coordinatorDigest ?? [];
            return {
              ...settled,
              spawnedSessions: withLaunchReport(settled.spawnedSessions, item.sessionId, {
                status: item.status,
                summary: item.summary,
                reportedAt: item.reportedAt,
              }),
              // A retained completion proves this notification was already enqueued, even if a user
              // consumed it before a crash/retry settled the original obligation.
              coordinatorDigest:
                digest.some((existing) => existing.id === item.id) ||
                document.completionInbox?.some((existing) => existing.id === item.id)
                  ? digest
                  : [...digest, item],
            };
          }),
      );
      const deferPassiveNotice = Effect.fn("SessionFamilyStorage.deferPassiveNotice")(
        (item: StoredPassiveNotice) =>
          update((document) => {
            const retained = document.retainedResolution;
            if (retained?.passiveNotices.some((notice) => notice.id === item.id)) return document;
            if (document.pendingWithdrawals?.includes(item.recipientSessionId))
              return {
                ...document,
                retainedResolution: {
                  turns: retained?.turns ?? [],
                  deferredReferences: retained?.deferredReferences ?? [],
                  coordinatorDigest: retained?.coordinatorDigest ?? [],
                  passiveNotices: [...(retained?.passiveNotices ?? []), item],
                },
              };
            return document.passiveNotices?.some((notice) => notice.id === item.id)
              ? document
              : { ...document, passiveNotices: [...(document.passiveNotices ?? []), item] };
          }),
      );
      const markPassiveNoticeAdmission = Effect.fn(
        "SessionFamilyStorage.markPassiveNoticeAdmission",
      )((ids: ReadonlyArray<string>, turnId: string, delivered = false) =>
        update((document) => ({
          ...document,
          passiveNotices: (document.passiveNotices ?? []).map((notice) =>
            ids.includes(notice.id)
              ? {
                  ...notice,
                  admissionTurnId: turnId,
                  delivered,
                  ...(delivered ? { text: "" } : null),
                }
              : notice,
          ),
        })),
      );
      const deferReferenceNotice = Effect.fn("SessionFamilyStorage.deferReferenceNotice")(
        (item: PendingReport, turnIds: ReadonlyArray<string> = []) =>
          update((document) => {
            const parked = document.retainedResolution;
            if (parked?.deferredReferences.some((notice) => samePendingResponse(notice, item)))
              return document;
            if (document.pendingWithdrawals?.includes(item.recipientSessionId))
              return {
                ...document,
                retainedResolution: {
                  turns: parked?.turns ?? [],
                  passiveNotices: parked?.passiveNotices ?? [],
                  coordinatorDigest: parked?.coordinatorDigest ?? [],
                  deferredReferences: [...(parked?.deferredReferences ?? []), item],
                },
              };
            if (
              turnIds.length &&
              !document.turns.some((turn) => turnIds.includes(turn.turnId) && !turn.reported) &&
              !document.deferredReferences?.some((notice) => samePendingResponse(notice, item))
            )
              return document;
            if (
              document.handledReports?.some(
                (receipt) =>
                  receipt.recipientSessionId === item.recipientSessionId &&
                  (receipt.id === item.id ||
                    Boolean(item.responseKey && receipt.responseKey === item.responseKey)),
              )
            )
              return turnIds.reduce(withoutNotice, document);
            const candidate = pendingReportRef(item);
            const ref =
              candidate && Schema.is(ReadableMessageReference)(candidate) ? candidate : undefined;
            const notices = document.deferredReferences ?? [];
            const key = reportPresentationKey(item.recipientSessionId, ref);
            // Share presentation receipts across correlations, never merge their ACK obligations.
            const alreadyPresented =
              key &&
              (notices.some(
                (notice) =>
                  notice.admissions &&
                  reportPresentationKey(notice.recipientSessionId, pendingReportRef(notice)) ===
                    key,
              ) ||
                document.handledReports?.some(
                  (receipt) =>
                    reportPresentationKey(receipt.recipientSessionId, receipt.resultMessageRef) ===
                    key,
                ));
            const retained = {
              ...item,
              ...(ref ? { resultMessageRef: ref } : null),
              ...(alreadyPresented ? { admissions: Math.max(1, item.admissions ?? 0) } : null),
            };
            const existing = notices.find((notice) => samePendingResponse(notice, retained));
            return {
              ...turnIds.reduce(withoutNotice, document),
              deferredReferences: existing
                ? notices.map((notice) =>
                    notice !== existing
                      ? notice
                      : {
                          ...notice,
                          // Upgrade in place without reviving attention or replaying an admission.
                          ...(!Schema.is(ReadableMessageReference)(pendingReportRef(notice)) && ref
                            ? {
                                text: retained.text,
                                resultMessageRef: ref,
                                ...(retained.source ? { source: retained.source } : null),
                              }
                            : null),
                          ...(retained.responseKey ? { responseKey: retained.responseKey } : null),
                          ...(alreadyPresented
                            ? { admissions: Math.max(1, notice.admissions ?? 0) }
                            : null),
                        },
                  )
                : [...notices, retained],
            };
          }),
      );
      const releaseAttentionReports = Effect.fn("SessionFamilyStorage.releaseAttentionReports")(
        (recipientSessionId: string, todoId: string, ids: readonly string[]) =>
          update((document) => ({
            ...document,
            deferredReferences: document.deferredReferences?.map((item) => {
              if (
                item.recipientSessionId !== recipientSessionId ||
                item.attentionTodoId !== todoId ||
                !ids.includes(item.id)
              )
                return item;
              const { attentionTodoId: _todoId, ...released } = item;
              return released;
            }),
          })),
      );
      const withReferenceAdmissions = (
        document: SessionFamilyDocument,
        ids: readonly string[],
      ): SessionFamilyDocument => {
        const selected = new Set(ids);
        const presented = new Set(
          document.deferredReferences
            ?.filter((item) => selected.has(item.id))
            .map((item) => reportPresentationKey(item.recipientSessionId, pendingReportRef(item)))
            .filter((key) => key !== undefined),
        );
        return {
          ...document,
          deferredReferences: document.deferredReferences?.map((item) => {
            const key = reportPresentationKey(item.recipientSessionId, pendingReportRef(item));
            return selected.has(item.id) || (key && presented.has(key))
              ? { ...item, admissions: (item.admissions ?? 0) + 1 }
              : item;
          }),
        };
      };
      const markReferenceAdmissions = Effect.fn("SessionFamilyStorage.markReferenceAdmissions")(
        (ids: readonly string[]) => update((document) => withReferenceAdmissions(document, ids)),
      );
      const restoreAttentionReports = Effect.fn("SessionFamilyStorage.restoreAttentionReports")(
        (recipientSessionId: string, ids: readonly string[], todoId?: string) =>
          update((document) => {
            if (!ids.length || !document.deferredReferences) return document;
            const own = (item: PendingReport) =>
              item.recipientSessionId === recipientSessionId && ids.includes(item.id);
            // Mirror markReferenceAdmissions: the same aliases were counted once.
            const presented = new Set(
              document.deferredReferences
                .filter(own)
                .map((item) =>
                  reportPresentationKey(item.recipientSessionId, pendingReportRef(item)),
                )
                .filter((key) => key !== undefined),
            );
            return {
              ...document,
              deferredReferences: document.deferredReferences.map((item) => {
                const key = reportPresentationKey(item.recipientSessionId, pendingReportRef(item));
                if (!own(item) && !(key && presented.has(key))) return item;
                const { admissions, ...rest } = item;
                const remaining = Math.max(0, (admissions ?? 0) - 1);
                return {
                  ...rest,
                  ...(remaining ? { admissions: remaining } : null),
                  ...(own(item) && todoId ? { attentionTodoId: todoId } : null),
                };
              }),
            };
          }),
      );
      const closeAttentionReports = Effect.fn("SessionFamilyStorage.closeAttentionReports")(
        (recipientSessionId: string, ids: readonly string[]) =>
          update((document) => {
            const closed = (document.deferredReferences ?? []).filter(
              (item) =>
                item.recipientSessionId === recipientSessionId &&
                item.attentionTodoId !== undefined &&
                ids.includes(item.id),
            );
            if (!closed.length || !mayChangeFormat()) return document;
            return {
              ...document,
              deferredReferences: document.deferredReferences?.filter(
                (item) => !closed.includes(item),
              ),
              handledReports: [
                ...(document.handledReports ?? []),
                // Without the source: the chat never got this result, so another request that the
                // same answer settles must still be delivered.
                ...closed.map(({ id, responseKey }) => ({
                  id,
                  recipientSessionId,
                  ...(responseKey ? { responseKey } : null),
                  disposition: "to-do-closed" as const,
                })),
              ],
            };
          }),
      );
      const recordQueuedAttention = Effect.fn("SessionFamilyStorage.recordQueuedAttention")(
        (item: QueuedAttention) =>
          update((document) => ({
            ...document,
            queuedAttention: [
              ...(document.queuedAttention ?? []).filter((other) => other.turnId !== item.turnId),
              item,
            ],
          })),
      );
      const settleQueuedAttention = Effect.fn("SessionFamilyStorage.settleQueuedAttention")(
        (turnId: string) =>
          update((document) =>
            document.queuedAttention?.some((item) => item.turnId === turnId)
              ? {
                  ...document,
                  queuedAttention: document.queuedAttention.filter(
                    (item) => item.turnId !== turnId,
                  ),
                }
              : document,
          ),
      );
      const acknowledgeReports = Effect.fn("SessionFamilyStorage.acknowledgeReports")(
        (receipts: ReadonlyArray<ReportHandlingReceipt>) =>
          update((document) => {
            const matches = (item: { id: string; recipientSessionId: string }) =>
              receipts.some(
                (receipt) =>
                  receipt.id === item.id && receipt.recipientSessionId === item.recipientSessionId,
              );
            const handled = document.handledReports ?? [];
            return {
              ...document,
              deferredReferences: document.deferredReferences?.filter((item) => !matches(item)),
              handledReports: [
                ...handled,
                ...receipts
                  .map((receipt) => {
                    const pending = document.deferredReferences?.find(
                      (item) =>
                        item.recipientSessionId === receipt.recipientSessionId &&
                        item.id === receipt.id,
                    );
                    const ref = pending && pendingReportRef(pending);
                    return {
                      ...receipt,
                      ...(pending?.responseKey ? { responseKey: pending.responseKey } : null),
                      ...(ref && Schema.is(ReadableMessageReference)(ref)
                        ? { resultMessageRef: ref }
                        : null),
                    };
                  })
                  .filter(
                    (receipt) =>
                      !handled.some(
                        (item) =>
                          item.id === receipt.id &&
                          item.recipientSessionId === receipt.recipientSessionId,
                      ),
                  ),
              ],
            };
          }),
      );
      const recordLaunchReport = Effect.fn("SessionFamilyStorage.recordLaunchReport")(
        (sessionId: string, report: CakeChatLaunchReport) =>
          update((document) => ({
            ...document,
            spawnedSessions: withLaunchReport(document.spawnedSessions, sessionId, report),
          })),
      );
      const redirectOutcomes = Effect.fn("SessionFamilyStorage.redirectOutcomes")(
        (ids: ReadonlyArray<string>, coordinatorSessionId: string) =>
          update((document) => ({
            ...document,
            coordinatorDigest: (document.coordinatorDigest ?? []).map((item) =>
              ids.includes(item.id) ? { ...item, coordinatorSessionId, userInputOnly: true } : item,
            ),
          })),
      );
      const removeDigest = Effect.fn("SessionFamilyStorage.removeDigest")(
        (ids: ReadonlyArray<string>) =>
          update((document) =>
            document.coordinatorDigest === undefined
              ? document
              : {
                  ...document,
                  coordinatorDigest: document.coordinatorDigest.filter(
                    (item) => !ids.includes(item.id),
                  ),
                },
          ),
      );
      const saveUpdateBatch = Effect.fn("SessionFamilyStorage.saveUpdateBatch")(
        (batch: UpdateBatch) =>
          update((document) => {
            const batches = document.updateBatches ?? [];
            const index = batches.findIndex(
              (item) => item.recipientSessionId === batch.recipientSessionId,
            );
            return {
              ...document,
              updateBatches: index < 0 ? [...batches, batch] : batches.with(index, batch),
            };
          }),
      );
      const closeUpdateBatch = Effect.fn("SessionFamilyStorage.closeUpdateBatch")(
        (recipientSessionId: string, admittedTurnId?: string) =>
          update((document) => {
            const batch = document.updateBatches?.find(
              (item) => item.recipientSessionId === recipientSessionId,
            );
            if (!batch || (admittedTurnId && batch.turnId !== admittedTurnId)) return document;
            // Settle exactly the attempted page and drop its timer in one commit.
            // New arrivals and unacknowledged report bodies remain in the inbox.
            const admitted =
              admittedTurnId && batch.reportIds?.length
                ? withReferenceAdmissions(document, batch.reportIds)
                : document;
            return {
              ...admitted,
              ...(admittedTurnId && batch.digestIds?.length && document.coordinatorDigest
                ? {
                    coordinatorDigest: document.coordinatorDigest.filter(
                      (item) => !batch.digestIds?.includes(item.id),
                    ),
                  }
                : null),
              updateBatches: document.updateBatches?.filter(
                (item) => item.recipientSessionId !== recipientSessionId,
              ),
            };
          }),
      );
      const discardUpdates = Effect.fn("SessionFamilyStorage.discardUpdates")(
        (recipientSessionId: string) =>
          update((document) => ({
            ...document,
            ...(document.passiveNotices && {
              passiveNotices: document.passiveNotices.filter(
                (notice) => notice.delivered || notice.recipientSessionId !== recipientSessionId,
              ),
            }),
            ...(document.deferredReferences && {
              deferredReferences: document.deferredReferences.filter(
                (item) => item.recipientSessionId !== recipientSessionId,
              ),
            }),
            ...(document.coordinatorDigest && {
              coordinatorDigest: document.coordinatorDigest.filter(
                (item) => item.coordinatorSessionId !== recipientSessionId,
              ),
            }),
            ...(document.updateBatches && {
              updateBatches: document.updateBatches.filter(
                (item) => item.recipientSessionId !== recipientSessionId,
              ),
            }),
          })),
      );
      const withdrawNotices = Effect.fn("SessionFamilyStorage.withdrawNotices")(
        (recipientSessionId: string, messageIds: ReadonlyArray<string>) =>
          update((document) => {
            const withdrawn = document.turns.filter(
              (turn) =>
                turn.senderSessionId === recipientSessionId &&
                ((turn.deliveryTurnId !== undefined && messageIds.includes(turn.deliveryTurnId)) ||
                  turn.replyMessageIds?.some((id) => messageIds.includes(id))),
            );
            return {
              ...document,
              turns: document.turns.flatMap((turn) =>
                !withdrawn.includes(turn)
                  ? [turn]
                  : turn.outcome
                    ? []
                    : [{ ...turn, reported: true }],
              ),
              spawnedSessions: settleHandoffs(document.spawnedSessions, withdrawn, () => false),
            };
          }),
      );
      const removeUnmaterializedChild = Effect.fn("SessionFamilyStorage.removeUnmaterializedChild")(
        (sessionId: string) =>
          update((document) => ({
            ...document,
            families: document.families.map((family) => ({
              ...family,
              children: family.children.filter((child) => child.sessionId !== sessionId),
            })),
          })),
      );
      const filterRetained = (document: SessionFamilyDocument, ids: ReadonlySet<string>) => {
        const retained = document.retainedResolution;
        return {
          ...(document.pendingWithdrawals && {
            pendingWithdrawals: document.pendingWithdrawals.filter((id) => !ids.has(id)),
          }),
          ...(retained && {
            retainedResolution: {
              turns: retained.turns.filter(
                (turn) => !ids.has(turn.sessionId) && !ids.has(turn.senderSessionId),
              ),
              passiveNotices: retained.passiveNotices.filter(
                (item) => !ids.has(item.recipientSessionId),
              ),
              deferredReferences: retained.deferredReferences.filter(
                (item) => !ids.has(item.recipientSessionId),
              ),
              coordinatorDigest: retained.coordinatorDigest.filter(
                (item) =>
                  !ids.has(item.sessionId) &&
                  (item.coordinatorSessionId === undefined || !ids.has(item.coordinatorSessionId)),
              ),
            },
          }),
        };
      };
      const forgetDeletedSessions = Effect.fn("SessionFamilyStorage.forgetDeletedSessions")(
        (sessionIds: readonly string[]) =>
          update((document) => {
            const ids = new Set(sessionIds);
            return {
              ...document,
              ...filterRetained(document, ids),
              turns: document.turns.map((turn) =>
                ids.has(turn.sessionId) && turn.report?.resultMessageRef
                  ? { ...turn, report: Struct.omit(turn.report, ["resultMessageRef"]) }
                  : turn,
              ),
              ...(document.coordinatorDigest && {
                coordinatorDigest: document.coordinatorDigest.map((item) =>
                  ids.has(item.sessionId) && item.resultMessageRef
                    ? {
                        ...Struct.omit(item, ["resultMessageRef"]),
                        summary: (item.report?.text ?? item.summary).slice(0, 2000),
                      }
                    : item,
                ),
              }),
            };
          }),
      );
      const removeProject = Effect.fn("SessionFamilyStorage.removeProject")(
        (projectPath: string, projectChatId: string) =>
          update((document) => {
            const removedFamilies = document.families.filter(
              (family) => family.projectPath === projectPath,
            );
            const removedMembers = new Set(removedFamilies.flatMap(familyMemberIds));
            for (const spawn of document.spawnedSessions)
              if (spawn.projectPath === projectPath) removedMembers.add(spawn.sessionId);
            const survives = (callerId: string | undefined) =>
              callerId !== projectChatId && !(callerId && removedMembers.has(callerId));
            return {
              ...filterRetained(document, removedMembers),
              ...(document.sessionPurposes
                ? {
                    sessionPurposes: document.sessionPurposes.filter(
                      (item) => item.projectPath !== projectPath,
                    ),
                  }
                : null),
              ...(document.coordinatorDigest
                ? {
                    coordinatorDigest: document.coordinatorDigest.filter(
                      (item) =>
                        !removedMembers.has(item.sessionId) ||
                        (isOwedResult(item) && survives(item.coordinatorSessionId)),
                    ),
                  }
                : null),
              ...(document.deferredReferences
                ? {
                    deferredReferences: document.deferredReferences.filter(
                      (item) => !removedMembers.has(item.recipientSessionId),
                    ),
                  }
                : null),
              ...(document.updateBatches
                ? {
                    updateBatches: document.updateBatches.filter(
                      (item) => !removedMembers.has(item.recipientSessionId),
                    ),
                  }
                : null),
              ...(document.handledReports
                ? {
                    handledReports: document.handledReports.filter(
                      (item) => !removedMembers.has(item.recipientSessionId),
                    ),
                  }
                : null),
              ...(document.sessionParents
                ? {
                    sessionParents: document.sessionParents.filter(
                      (parent) => parent.projectPath !== projectPath,
                    ),
                  }
                : null),
              spawnedSessions: document.spawnedSessions.filter(
                (spawn) => spawn.projectPath !== projectPath,
              ),
              families: document.families.filter((family) => family.projectPath !== projectPath),
              turns: document.turns.flatMap((turn) =>
                !survives(turn.senderSessionId)
                  ? []
                  : removedMembers.has(turn.sessionId) && !turn.reported && !turn.outcome
                    ? [settledTurn(turn, "aborted", DELETED_UNANSWERED, undefined, undefined)]
                    : [turn],
              ),
            };
          }),
      );
      return SessionFamilyStorage.of({
        advanceBoardDelivery,
        recordBoardDelivery,
        updateBoardDelivery,
        setBoardDeliveryPaused,
        authorizeAutoMerge,
        retireProjectAutoMerge,
        recordAutoMerge,
        updateAutoMerge,
        queueAutoMerge,
        addToMergeQueue,
        unqueueAutoMerge,
        recordMergeQueueStop,
        recordNotice,
        clearMergeQueueStops,
        invalidateAutoMerge,
        recordCompletion,
        closeResolvedCompletions,
        list,
        familyForMember,
        addChild,
        state,
        changes: () => SubscriptionRef.changes(revision),
        withMemberLock,
        withCreationLock: (key, effect) => withKeyLock(`creation:${key}`, effect),
        recordTurn,
        fenceResolution,
        registerSpawn,
        holdLanding,
        setFastTrack,
        releaseLanding,
        handoffOwnership,
        registerPurpose,
        convertSubject: Effect.fn("SessionFamilyStorage.convertSubject")(
          (chatId, topicId, todoId, ownsChat) =>
            lock.withPermits(1)(
              Effect.gen(function* () {
                const document = yield* loadUnlocked();
                const changed: SessionRelationship[] = [];
                const sessionPurposes = document.sessionPurposes?.map((item) => {
                  if (
                    item.subject?.chatId !== chatId ||
                    item.subject.subjectId !== topicId ||
                    !ownsChat(item.projectPath)
                  )
                    return item;
                  changed.push(item);
                  return { ...item, subject: { ...item.subject, subjectId: todoId } };
                });
                if (sessionPurposes && changed.length)
                  yield* saveUnlocked({ ...document, sessionPurposes });
                return changed;
              }),
            ),
        ),
        transitionSubject: Effect.fn("SessionFamilyStorage.transitionSubject")(
          (sessionId, change) =>
            update((document) => {
              const sessionPurposes = document.sessionPurposes?.map((item) => {
                if (item.sessionId !== sessionId || !item.subject) return item;
                if ("focusExited" in change) return Struct.omit(item, ["focusExited"]);
                if ("integration" in change)
                  return { ...item, subjectIntegration: change.integration };
                return item.subject.subjectId === change.retiredId
                  ? { ...item, subject: { ...item.subject, subjectId: change.replacement } }
                  : item;
              });
              return sessionPurposes ? { ...document, sessionPurposes } : document;
            }),
        ),
        setPurpose,
        registerParent,
        recordReport,
        settleTurn,
        pendingResponseRequest,
        prepareResponse,
        confirmResponse,
        markNoticeAttempt,
        completeNotice,
        claimReportDelivery,
        digestNotice,
        deferReferenceNotice,
        deferPassiveNotice,
        markPassiveNoticeAdmission,
        releaseAttentionReports,
        closeAttentionReports,
        markReferenceAdmissions,
        restoreAttentionReports,
        recordQueuedAttention,
        settleQueuedAttention,
        acknowledgeReports,
        recordLaunchReport,
        removeDigest,
        redirectOutcomes,
        saveUpdateBatch,
        closeUpdateBatch,
        discardUpdates,
        recordLastMessage,
        markNoticeFailure,
        retryNoticeDelivery,
        withNoticeDelivery: (recipientSessionId, operation, effect) =>
          withNoticeDeliveryLock(
            noticeDeliveryLocks,
            recipientSessionId,
            operation,
            effect,
            (take) => take,
          ),
        withNoticeDeliveryDeadline: Effect.fn("SessionFamilyStorage.withNoticeDeliveryDeadline")(
          (recipientSessionId, operation, effect) =>
            withNoticeDeliveryLock(
              noticeDeliveryLocks,
              recipientSessionId,
              operation,
              effect,
              (take) =>
                take.pipe(
                  Effect.timeoutOrElse({
                    duration: NOTICE_DELIVERY_WAIT_TIMEOUT,
                    orElse: () =>
                      Effect.fail(
                        new SessionFamilyStorageError({
                          operation,
                          message:
                            "Another delivery to this conversation is still running. Try again shortly.",
                        }),
                      ),
                  }),
                ),
            ),
        ),
        withUserDelivery: (recipientSessionId, effect) =>
          Effect.scoped(
            RcMap.get(userDeliveryLocks, recipientSessionId).pipe(
              Effect.flatMap((order) => order.withPermits(1)(effect)),
            ),
          ),
        withNoticeDeliveryIfAvailable: Effect.fn(
          "SessionFamilyStorage.withNoticeDeliveryIfAvailable",
        )((recipientSessionId, operation, effect) =>
          Effect.scoped(
            Effect.gen(function* () {
              const lock = yield* RcMap.get(noticeDeliveryLocks, recipientSessionId);
              return yield* lock.withPermitsIfAvailable(1)(
                effect.pipe(
                  Effect.timed,
                  Effect.tap(([held]) =>
                    Duration.isLessThan(held, NOTICE_DELIVERY_SLOW)
                      ? Effect.void
                      : Effect.logWarning("Slow notice delivery", {
                          operation,
                          phase: "hold",
                          waitMs: 0,
                          holdMs: Duration.toMillis(held),
                          completed: true,
                        }),
                  ),
                  Effect.map(([, result]) => result),
                ),
              );
            }),
          ),
        ),
        takePendingUpdates: (recipientSessionId, effect) =>
          Effect.scoped(
            RcMap.get(pendingUpdateLocks, recipientSessionId).pipe(
              Effect.flatMap((taking) => taking.withPermitsIfAvailable(1)(effect)),
            ),
          ),
        withdrawNotices,
        removeUnmaterializedChild,
        forgetDeletedSessions,
        removeProject,
      });
    }),
  );
