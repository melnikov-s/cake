import { Schema, Struct } from "effect";
import { SessionSubject } from "../project-sessions/session-subject";
import { SessionReport } from "../cake-chats/session-report";
import { SessionPurpose, sessionPurpose } from "../project-sessions/session-purpose";
import { MessageReference } from "../conversations/message-reference";
import { StoredPassiveNotice } from "../conversations/passive-notice";
import { PendingReport, ReportHandlingReceipt } from "../conversations/pending-report";
import { BoardDelivery } from "../artifacts/board-delivery";
import { AutoMergeOutcome, AutoMergeRequest } from "../worktrees/auto-merge";
import { CompletionInboxItem } from "../conversations/completion-inbox";
import { ResultDelivery } from "../conversations/result-delivery";
import { TurnStop } from "../conversations/turn-stop";
import {
  CakeChatLaunchReport,
  CakeChatLaunchStatus,
  AgentReviewHold,
  LandingHold,
  SessionCompletionReport,
  SessionRequester,
} from "../project-sessions/session-reporting";

const BoundedId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const BoundedPath = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096));

export const NOTICE_DELIVERY_MAX_FAILURES = 3;
export const NoticeDeliveryRetry = Schema.Struct({ id: BoundedId });
export interface NoticeDeliveryRetry extends Schema.Schema.Type<typeof NoticeDeliveryRetry> {}

export const SessionFamilyChild = Schema.Struct({
  sessionId: BoundedId,
  parentSessionId: BoundedId,
  requestId: BoundedId,
  workingDirectory: BoundedPath,
  managedWorktreePath: Schema.optionalKey(BoundedPath),
  /** Assignment-first reservations survive restart before durable admission. */
  assignmentTopic: Schema.optionalKey(BoundedId),
  /** Exact creation-owned entry; retained when delivery scans only newer entries. */
  assignmentSequence: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  resultDelivery: Schema.optionalKey(ResultDelivery),
  createdAt: Schema.String,
});
export interface SessionFamilyChild extends Schema.Schema.Type<typeof SessionFamilyChild> {}

export const SessionFamily = Schema.Struct({
  familyId: BoundedId,
  parentSessionId: BoundedId,
  projectPath: BoundedPath,
  workingDirectory: BoundedPath,
  managedWorktreePath: Schema.optionalKey(BoundedPath),
  createdAt: Schema.String,
  children: Schema.Array(SessionFamilyChild),
  /** Entries already accounted for in durable delivery batches, including irrelevant posts. */
  boardDeliveryThrough: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export interface SessionFamily extends Schema.Schema.Type<typeof SessionFamily> {}

export interface SessionFamilyMember {
  readonly sessionId: string;
  readonly parentSessionId?: string;
  readonly workingDirectory: string;
  readonly managedWorktreePath?: string;
}

export const familyMember = (
  family: SessionFamily,
  sessionId: string,
): SessionFamilyMember | undefined => {
  if (family.parentSessionId === sessionId) {
    const root: SessionFamilyMember = {
      sessionId,
      workingDirectory: family.workingDirectory,
    };
    if (family.managedWorktreePath !== undefined)
      Object.assign(root, { managedWorktreePath: family.managedWorktreePath });
    return root;
  }
  return family.children.find((child) => child.sessionId === sessionId);
};

/** Who gave a delegated session its task, and hears how it ends. */
export function taskOwner(document: SessionFamilyDocument, sessionId: string) {
  if (sessionPurpose(document, sessionId) !== "delegated") return undefined;
  const family = document.families.find((item) => familyMember(item, sessionId));
  return (
    document.sessionPurposes?.find((item) => item.sessionId === sessionId)?.delegatedBySessionId ??
    (family && familyMember(family, sessionId)?.parentSessionId) ??
    document.spawnedSessions.find((item) => item.sessionId === sessionId)?.requester.sessionId
  );
}

export const familyChildren = (family: SessionFamily, parentSessionId: string) =>
  family.children.filter((child) => child.parentSessionId === parentSessionId);

export const familyMemberIds = (family: SessionFamily) => [
  family.parentSessionId,
  ...family.children.map((child) => child.sessionId),
];

export const familyDepth = (family: SessionFamily, sessionId: string) => {
  let depth = 0;
  let member = familyMember(family, sessionId);
  const visited = new Set<string>();
  while (member?.parentSessionId !== undefined) {
    if (visited.has(member.sessionId)) return undefined;
    visited.add(member.sessionId);
    depth += 1;
    member = familyMember(family, member.parentSessionId);
  }
  return member ? depth : undefined;
};

export const SpawnedSession = Schema.Struct({
  sessionId: BoundedId,
  /** Launch label retained independently of Pi content for metadata-only discovery. */
  title: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
  projectPath: BoundedPath,
  workingDirectory: BoundedPath,
  requester: SessionRequester,
  /** Only the owning Project Chat sets or releases it. Independent of delivery and follow-ups. */
  landingHold: Schema.optionalKey(LandingHold),
  /** Its finished work does not wait for the merge queue. Only the owning Project Chat sets it. */
  mergeDirectly: Schema.optionalKey(Schema.Literal(true)),
  reportDelivered: Schema.Boolean,
  /** A factual stop notice is a settled handoff, but not a successful result report. */
  handoffSettled: Schema.Boolean,
  launchedAt: Schema.optionalKey(Schema.String),
  resultDelivery: Schema.optionalKey(ResultDelivery),
  /** Latest result Cake Chat received (immediately or by digest), for status surfaces. */
  lastReport: Schema.optionalKey(CakeChatLaunchReport),
});
export interface SpawnedSession extends Schema.Schema.Type<typeof SpawnedSession> {}

/**
 * One pending reply obligation. Cake records it only when an accepted incoming
 * message selected reply or notification; the turn that consumes that
 * message owes exactly one result (or one factual failure notice), after which
 * the record is removed. Turns without a record never notify anyone.
 */
export const FamilyTurn = Schema.Struct({
  report: Schema.optionalKey(SessionCompletionReport),
  /** What the session said last, for a caller that gets no result. Empty if it said nothing. */
  lastMessage: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
  /** Settlement snapshot for idempotent result delivery. */
  landingHold: Schema.optionalKey(AgentReviewHold),
  /** The session executing the request. */
  sessionId: BoundedId,
  /** The session that asked for the response. */
  senderSessionId: BoundedId,
  turnId: BoundedId,
  requestMessageId: BoundedId,
  threadId: BoundedId,
  reported: Schema.Boolean,
  deliveryTurnId: Schema.optionalKey(BoundedId),
  /** Last failed handoff attempt; the obligation remains open for retry. */
  deliveryError: Schema.optionalKey(Schema.String),
  /** Exhausted deliveries remain durable until explicitly retried. */
  deliveryFailureCount: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  replyMessageIds: Schema.optionalKey(Schema.Array(BoundedId)),
  outcome: Schema.optionalKey(Schema.Literals(["complete", "failed", "aborted"])),
  resultDelivery: Schema.optionalKey(ResultDelivery),
  /** Who deliberately stopped an aborted turn. Absent on an unexpected interruption. */
  stop: Schema.optionalKey(TurnStop),
  /** Taken over by a new owner while running, or started by Cake to go on with the task; its final
   * answer is that owner's result. */
  adopted: Schema.optionalKey(Schema.Boolean),
  /** Every turn the same reply settles, this one included. Together they owe one result. */
  answeredTurnIds: Schema.optionalKey(Schema.Array(BoundedId)),
});
export interface FamilyTurn extends Schema.Schema.Type<typeof FamilyTurn> {}

/** Execution failure/stop must not promote an earlier progress report to success. */
export const deliverableReport = (turn: FamilyTurn) =>
  turn.outcome === "complete" ||
  (turn.outcome === "failed" && turn.report?.outcome === "failed") ||
  (turn.outcome === "aborted" && turn.report?.outcome === "stopped")
    ? turn.report
    : undefined;

/** Cancellation must not consume an answer, an attempted delivery or a correlated reply. */
export const isWithdrawableRequest = (turn: FamilyTurn) =>
  !turn.reported &&
  (turn.outcome === undefined || turn.outcome === "aborted") &&
  !turn.report &&
  turn.deliveryTurnId === undefined &&
  !turn.replyMessageIds?.length &&
  turn.deliveryError === undefined &&
  !turn.deliveryFailureCount;

/** What a caller hears of a request that Resolve withdrew before the session answered it. */
export const RESOLVED_UNANSWERED: SessionCompletionReport = {
  outcome: "stopped",
  text: "The session was resolved before it answered this request.",
};

export const DELETED_UNANSWERED: SessionCompletionReport = {
  outcome: "stopped",
  text: "The session was deleted before it answered this request.",
};

/** Digest lines of Cake's own reminder about an idle session, not of a result. */
export const STALL_PREFIX = "stall:";
/** One quiet status line waiting for the user's next Cake Chat message. */
export const CoordinatorDigestItem = Schema.Struct({
  /** Absent denotes the global chat, including existing persisted inbox items. */
  coordinatorSessionId: Schema.optionalKey(BoundedId),
  /** Backend outcomes may wait for real user input without scheduling a wake. */
  userInputOnly: Schema.optionalKey(Schema.Boolean),
  /** The settled obligation's turn ID; digesting is idempotent per turn. */
  id: BoundedId,
  sessionId: BoundedId,
  title: Schema.String.check(Schema.isMaxLength(500)),
  resultMessageRef: Schema.optionalKey(MessageReference),
  status: CakeChatLaunchStatus,
  autoMergeOutcome: Schema.optionalKey(AutoMergeOutcome),
  summary: Schema.String.check(Schema.isMaxLength(2000)),
  /** The whole report, until the chat that remembers it has it. */
  report: Schema.optionalKey(Schema.Struct(Struct.pick(SessionReport.fields, ["text", "missing"]))),
  reportedAt: Schema.String,
});
/** A result its caller still has to hear, unlike reminders, board news and merge outcomes. */
export const isOwedResult = (item: CoordinatorDigestItem) =>
  !item.userInputOnly &&
  !item.autoMergeOutcome &&
  !item.id.startsWith(STALL_PREFIX) &&
  !item.id.startsWith("board:");
export interface CoordinatorDigestItem extends Schema.Schema.Type<typeof CoordinatorDigestItem> {}
/**
 * One open batch timer per recipient conversation. Opened when the first deferred update
 * arrives in an empty batch; delivered at dueAt or carried by the next user message.
 * turnId records an admission attempt so a restart reconciles instead of resending.
 */
export const UpdateBatch = Schema.Struct({
  recipientSessionId: BoundedId,
  openedAt: Schema.String,
  dueAt: Schema.String,
  turnId: Schema.optionalKey(BoundedId),
  digestIds: Schema.optionalKey(Schema.Array(BoundedId)),
  reportIds: Schema.optionalKey(Schema.Array(BoundedId)),
});
export interface UpdateBatch extends Schema.Schema.Type<typeof UpdateBatch> {}
/**
 * An attention click Cake admitted while it can still be withdrawn. Canceling that input
 * restores the to-do's attention and its held reports; consuming it settles the record.
 */
export const QueuedAttention = Schema.Struct({
  turnId: BoundedId,
  recipientSessionId: BoundedId,
  scope: BoundedPath,
  todoId: BoundedId,
  attentionReason: Schema.String,
  attentionRequestId: Schema.optionalKey(Schema.String),
  reportIds: Schema.Array(BoundedId),
});
export interface QueuedAttention extends Schema.Schema.Type<typeof QueuedAttention> {}
/** Creation provenance only; independent sessions do not become family members. */
export const SessionParent = Schema.Struct({
  sessionId: BoundedId,
  parentSessionId: BoundedId,
  kind: Schema.optionalKey(Schema.Literal("side-chat")),
  projectPath: Schema.optionalKey(BoundedPath),
});
export interface SessionParent extends Schema.Schema.Type<typeof SessionParent> {}

export const SessionRelationship = Schema.Struct({
  subject: Schema.optionalKey(SessionSubject),
  focusExited: Schema.optionalKey(Schema.Literal(true)),
  /** Pi has no binding record. Don't admit a second owner before its first transcript appears. */
  subjectIntegration: Schema.optionalKey(BoundedId),
  sessionId: BoundedId,
  projectPath: BoundedPath,
  purpose: SessionPurpose,
  /** Creation intent is retained across purpose changes. */
  createdPurpose: SessionPurpose,
  movedToUserAt: Schema.optionalKey(Schema.String),
  /** Explicit re-delegation supersedes spawn provenance for automatic landing. */
  delegatedBySessionId: Schema.optionalKey(Schema.NullOr(BoundedId)),
  /** Latest successful assignment without structured merge readiness; not a report receipt. */
  taskCompletion: Schema.optionalKey(
    Schema.Struct({ turnId: BoundedId, workspacePath: BoundedPath, settledAt: Schema.String }),
  ),
});
export interface SessionRelationship extends Schema.Schema.Type<typeof SessionRelationship> {}

export const SessionFamilyDocument = Schema.Struct({
  sessionPurposes: Schema.optionalKey(Schema.Array(SessionRelationship)),
  sessionParents: Schema.optionalKey(Schema.Array(SessionParent)),
  families: Schema.Array(SessionFamily),
  turns: Schema.Array(FamilyTurn),
  spawnedSessions: Schema.Array(SpawnedSession),
  /** Cake Chat's inbox of digest-policy results, drained into its next user message. */
  coordinatorDigest: Schema.optionalKey(Schema.Array(CoordinatorDigestItem)),
  deferredReferences: Schema.optionalKey(Schema.Array(PendingReport)),
  passiveNotices: Schema.optionalKey(Schema.Array(StoredPassiveNotice)),
  handledReports: Schema.optionalKey(Schema.Array(ReportHandlingReceipt)),
  boardDeliveries: Schema.optionalKey(Schema.Array(BoardDelivery)),
  /** Write-ahead fence across independent session journals; never contains prompt text. */
  pendingWithdrawals: Schema.optionalKey(Schema.Array(BoundedId)),
  /** Material parked by Resolve, not eligible for restart, delivery, or automatic retry. */
  retainedResolution: Schema.optionalKey(
    Schema.Struct({
      turns: Schema.Array(FamilyTurn),
      deferredReferences: Schema.Array(PendingReport),
      passiveNotices: Schema.Array(StoredPassiveNotice),
      coordinatorDigest: Schema.Array(CoordinatorDigestItem),
    }),
  ),
  boardDeliveryPaused: Schema.optionalKey(Schema.Array(BoundedId)),
  completionInbox: Schema.optionalKey(Schema.Array(CompletionInboxItem)),
  autoMergeRequests: Schema.optionalKey(Schema.Array(AutoMergeRequest)),
  updateBatches: Schema.optionalKey(Schema.Array(UpdateBatch)),
  queuedAttention: Schema.optionalKey(Schema.Array(QueuedAttention)),
});
export interface SessionFamilyDocument extends Schema.Schema.Type<typeof SessionFamilyDocument> {}

/** Why Project Chat holds the session's landing, apart from a review of its own. */
export function landingHoldReason(
  { spawnedSessions }: Pick<SessionFamilyDocument, "spawnedSessions">,
  sessionId: string,
) {
  const hold = spawnedSessions.find((spawn) => spawn.sessionId === sessionId)?.landingHold;
  return hold && hold !== "agent-review" ? hold.reason : undefined;
}

/** What Project Chat chose. Whether the project allows it is `directMergeProblem`. */
export const mergesDirectly = (
  { spawnedSessions }: Pick<SessionFamilyDocument, "spawnedSessions">,
  sessionId: string,
) => spawnedSessions.some((spawn) => spawn.sessionId === sessionId && spawn.mergeDirectly);

export const landingHeld = (reason: string) => `Project Chat holds it: ${reason}`;

/** Family membership survives closing Focus. Only promotion publishes this
 * visit and its descendants; a child's own purpose is still delegated. */
export function focusSessionIds(state: SessionFamilyDocument) {
  const ids = new Set(
    state.sessionPurposes
      ?.filter((item) => item.subject?.mode === "focus")
      .map((item) => item.sessionId),
  );
  if (ids.size)
    for (const family of state.families) {
      if (ids.has(family.parentSessionId))
        for (const member of family.children) ids.add(member.sessionId);
    }
  return ids;
}
