import type { AutomationError } from "../../contracts/automations/automation-data";
import type { DiscussionSessionError } from "../../contracts/discussion-sessions/discussion-session-data";
import type { ProjectError } from "../../contracts/projects/project-error";
import type { SubagentError } from "../../contracts/subagents/subagent-data";
import type { DiscussionSessionEnvironmentError } from "../discussion-sessions/DiscussionSessionEnvironment";
import type { SessionFamilyStorageError } from "../../contracts/storage/session-family-storage-errors";
import type { SessionCoordinationStorageError } from "../../contracts/storage/session-coordination-storage-errors";
import type { SessionBindingError } from "../storage/SessionBindingStorage";
import type { SessionArchiveStorageError } from "../storage/SessionArchiveStorage";
import type { ProjectSessionRuntimeHostError } from "../pi/ProjectSessionRuntimeHost";
import type { PiSdkError } from "../pi/PiSdkError";
import type { TurnStop } from "../../contracts/conversations/turn-stop";
import type { InternalInput } from "../../contracts/conversations/internal-input";
import type { IdleCompactionResult } from "../../contracts/project-sessions/session-compaction";
import type { RuntimeRecoveryInput } from "../storage/RuntimeRecoveryStorage";
import type { SessionFileSnapshot } from "../storage/session-files";
import type { CakeOperationOptions } from "../../contracts/agent/cake-operation-options";
import type { CakeOperationInvocation } from "../../contracts/agent/cake-operation";
import type { Scope } from "effect";
import { Context, type Effect, Schema, type Stream } from "effect";
import type {
  PiPendingMessageReorder,
  PiPendingMessages,
  PiQueuedMessages,
} from "../../contracts/conversations/pending-message-data";
import type { ArtifactPointer } from "../../contracts/artifacts/artifact-contract";
import type { JsonObject, JsonValue } from "../../contracts/serialization/json-contract";
import type {
  QueuedSessionCommandReceipt,
  SessionInspectionQuery,
} from "../../contracts/conversations/session-query-data";
import type {
  Attachment,
  UiPart,
  ChatConfiguration,
  PiSettingUpdate,
  PiSessionPreview,
  ConversationSnapshot,
  PiSessionSummary,
  ThinkingLevel,
  UtilityModel,
} from "../../contracts/conversations/session-contract";
import type { SubagentProjectReadsFactory } from "../../contracts/subagents/subagent-project-reads";
import type { MemoryLookup } from "../../contracts/cake-chats/chat-memory-operations";
import type {
  NativePendingMessages,
  CakeSessionRuntimeOptions,
} from "../pi/runtime/cake-session-runtime";
import type { SessionContextMetadata } from "../../contracts/conversations/session-context-metadata";
import type { ConversationLifecycle } from "../../contracts/conversations/conversation-data";
import type { WorkspacePiSessionPreviewOptions } from "../pi/runtime/session-discovery";
import type { ReviewParentContext } from "../pi/runtime/sidecar-runtime";
import type { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";
import type { ConversationResponseMode } from "../../contracts/conversations/response-mode-reminders";
import type { PiTurnResult } from "../../contracts/pi/turn-result-data";
import type { ScheduledInputReceipt } from "../../contracts/scheduled-messages/scheduled-input-receipt";
import { modelUnavailableField } from "../../contracts/conversations/model-unavailable";
import { sharedRunField } from "../../contracts/conversations/shared-run";
import type { SessionDialogue } from "./dialogue";
import type { PresentationEvent } from "./projection";
import type { SendStep } from "./send-step";

/** Cake's internal product service, never exposed to integration modules. */
export const SessionRuntimeQuery = Schema.Struct({
  workingDirectory: Schema.String,
  sessionDirectory: Schema.String,
  resolvedSessionDirectory: Schema.optionalKey(Schema.String),
  direct: Schema.optionalKey(Schema.Boolean),
  excludedSessionIds: Schema.optionalKey(Schema.Array(Schema.String)),
  cakeChatSessionId: Schema.optionalKey(Schema.String),
});
export interface SessionRuntimeQuery extends Schema.Schema.Type<typeof SessionRuntimeQuery> {}
export type SessionIdentityLocation = Pick<
  SessionRuntimeQuery,
  "workingDirectory" | "sessionDirectory"
>;

export const SessionRuntimeTarget = Schema.Struct({
  workingDirectory: Schema.String,
  sessionId: Schema.String,
  sessionDirectory: Schema.String,
  resolvedSessionDirectory: Schema.optionalKey(Schema.String),
  direct: Schema.optionalKey(Schema.Boolean),
  cakeChatSessionId: Schema.optionalKey(Schema.String),
});
export interface SessionRuntimeTarget extends Schema.Schema.Type<typeof SessionRuntimeTarget> {}

export class SessionRuntimeError extends Schema.TaggedError<SessionRuntimeError>()(
  "SessionRuntimeError",
  {
    operation: Schema.String,
    message: Schema.String,
    reason: Schema.optionalKey(Schema.Literals(["resolution-blocked", "stopped-subagent-parent"])),
    /** A failed send that cannot be treated as a rejection or retried automatically. */
    acceptanceUnknown: Schema.optionalKey(Schema.Boolean),
    ...sharedRunField,
    ...modelUnavailableField,
  },
) {}

export type SessionRuntimeEvent =
  | Exclude<
      typeof PresentationEvent.Type,
      { type: "snapshot-updated" | "turn-accepted" | "turn-settled" }
    >
  | {
      readonly type: "snapshot-updated";
      readonly snapshot: ConversationSnapshot;
    }
  | {
      readonly type: "turn-accepted";
      readonly sessionId: string;
      readonly turnId: string;
      readonly delivery: "prompt" | "steer" | "follow-up";
    }
  | {
      readonly type: "turn-settled";
      readonly sessionId: string;
      readonly turnId: string;
      readonly outcome: "complete" | "failed" | "aborted";
      readonly stopped?: boolean;
      readonly message?: string;
    };

export type SessionRuntimeLifecycleEvent = Extract<
  SessionRuntimeEvent,
  {
    readonly type: "streaming" | "turn-accepted" | "turn-settled";
  }
>;

export type SessionRuntimeUpdate =
  | { readonly _tag: "Snapshot"; readonly snapshot: ConversationSnapshot }
  | { readonly _tag: "Event"; readonly event: SessionRuntimeEvent };

import type { SessionHistoryHandoff } from "../pi/runtime/session-history";

/** Cake composition inputs. The constructor consumes controls before entering the Pi runtime. */
export type CakeSessionRuntimeSetup = CakeSessionRuntimeOptions & CakeOperationOptions;

/**
 * Runtime construction is a Pi adapter concern. The semantic profile is
 * mandatory so callers cannot assemble Pi extension/tool policy ad hoc.
 */
export interface CakeSessionRuntimeAcquireOptions {
  readonly profile: {
    readonly _tag:
      | "ProjectSession"
      | "AutomationSession"
      | "DiscussionSession"
      | "CakeChatSession"
      /** An ordinary session that a permanent chat runs on. */
      | "ChatSourceSession"
      | "SubagentSession";
  };
  readonly runtime: Omit<
    CakeSessionRuntimeSetup,
    "onEvent" | "onTurnResult" | "onInitialTranscriptPersisted" | "onDialogue"
  >;
  readonly dialogue?: {
    readonly projectChatId: string;
    readonly capture: (batch: SessionDialogue) => Effect.Effect<void>;
  };
  /** The session this one works for, such as a side chat's parent. Its work also counts as theirs. */
  readonly ownerSessionId?: string;
  /** What a Project Chat lets its read-only subagents look up in its own project. */
  readonly subagentProjectReads?: SubagentProjectReadsFactory;
  /** Activates this candidate only when constructing the shared runtime, never on a cache hit. */
  readonly onInitialize?: Effect.Effect<void, ProjectSessionRuntimeHostError | PiSdkError>;
  /** Finalizes this candidate on construction failure or after the final shared runtime lease. */
  readonly onRelease?: Effect.Effect<void, ProjectSessionRuntimeHostError>;
  /** Recheck lifecycle authority for execution paths that don't create a new turn. */
  readonly checkExecution?: Effect.Effect<
    void,
    | SessionBindingError
    | SessionArchiveStorageError
    | SessionFamilyStorageError
    | AutomationError
    | SubagentError
  >;
  readonly admitTurn?: (
    input: {
      readonly turnId: string;
      readonly text: string;
      readonly delivery: "prompt" | "steer" | "follow-up";
      readonly internal?: InternalInput;
    },
    accept: Effect.Effect<void, SessionRuntimeError>,
  ) => Effect.Effect<
    void,
    | SessionBindingError
    | SessionArchiveStorageError
    | SessionFamilyStorageError
    | SessionRuntimeError
    | AutomationError
    | SessionCoordinationStorageError
    | DiscussionSessionEnvironmentError
    | DiscussionSessionError
    | ProjectError
  >;
  readonly onTurnSettled?: (event: {
    readonly sessionId: string;
    readonly turnId: string;
    readonly outcome: "complete" | "failed" | "aborted";
    readonly result?: PiTurnResult;
    readonly message?: string;
    /** Present only on an aborted turn that a user or agent deliberately stopped. */
    readonly stop?: TurnStop;
    /** The user had asked to stop after this step, so nothing that waits may start the next turn. */
    readonly stoppedAfterStep?: true;
    /** An integration ended the turn early and says why in `message`, or gives the replies so far
     * in `result`. Never set for Pi, whose aborted result is only text that was cut off. */
    readonly handedOver?: boolean;
    readonly withdrawnByResolve?: boolean;
    /** Its task went on in the background after it, and another message was accepted meanwhile. */
    readonly followed?: boolean;
    /** What it left in the background was lost, so nothing it declared is confirmed. */
    readonly workLost?: boolean;
  }) => Effect.Effect<
    void,
    | SessionCoordinationStorageError
    | SessionFamilyStorageError
    | SessionRuntimeError
    | AutomationError
    | DiscussionSessionEnvironmentError
  >;
  /** Whether a finished turn settles only once what it left in the background has ended. */
  readonly waitsForBackground?: Effect.Effect<boolean, SessionFamilyStorageError>;
  /** Work that the agent left in the background ended with its program, and no turn says so. */
  readonly onBackgroundLost?: (message: string) => Effect.Effect<void, SessionFamilyStorageError>;
  /** Publishes lightweight activity after accepted turns start or settle. */
  readonly onTurnActivityChanged?: Effect.Effect<void>;
  /** Publishes kind-specific catalog metadata after shared conversation mutations. */
  readonly onSessionChanged?: Effect.Effect<void, DiscussionSessionEnvironmentError>;
  /** New regular session's first durable conversation message, never a renderer selection. */
  readonly onSessionCreated?: Effect.Effect<void, SessionBindingError>;
}

import type { SessionModel } from "../../utils/chat-session-end";
import type {
  BackgroundJob,
  BackgroundJobCommand,
  BackgroundJobOutput,
  BackgroundWork,
} from "../../contracts/conversations/background-work";
import type { SessionModelSwitchStatus } from "../../contracts/conversations/session-model-switch";

export interface CakeSessionHandle {
  readonly nativeRef?: string;
  readonly switchModel: (
    configuration: ChatConfiguration,
    afterToolCallId?: string,
  ) => Effect.Effect<SessionModelSwitchStatus, SessionRuntimeError>;
  readonly modelSwitchStatus: () => Effect.Effect<SessionModelSwitchStatus | undefined>;
  readonly currentTurnIds: () => Effect.Effect<ReadonlyArray<string>>;
  readonly recover: (
    inputs: ReadonlyArray<RuntimeRecoveryInput>,
    paused?: boolean,
  ) => Effect.Effect<void, SessionRuntimeError>;
  /** Admit a new input with its owner's durable ID; unlike recover, this is explicit continuation. */
  readonly submit: (
    input: RuntimeRecoveryInput & { skipPausedQueue?: boolean; human?: boolean },
  ) => Effect.Effect<string, SessionRuntimeError>;
  /** Why a `submit` that has not answered yet is still waiting, if the owner knows. */
  readonly sendStep?: () => SendStep | undefined;
  /** Permanent-chat receipt metadata; other profiles do not expose a digest inbox. */
  readonly admittedDigestIds?: () => Effect.Effect<ReadonlyArray<string>, SessionRuntimeError>;
  readonly cancelScheduledInput?: (turnId: string) => Effect.Effect<void, SessionRuntimeError>;
  readonly scheduledInputReceipt?: (
    turnId: string,
  ) => Effect.Effect<ScheduledInputReceipt | undefined, SessionRuntimeError>;
  readonly inputReceipt?: (
    turnId: string,
  ) => Effect.Effect<"consumed" | "canceled" | "pending" | undefined, SessionRuntimeError>;
  readonly hasAdmittedInput?: (turnId: string) => Effect.Effect<boolean, SessionRuntimeError>;
  readonly profile: CakeSessionRuntimeAcquireOptions["profile"]["_tag"];
  readonly reviewChat?: boolean;
  readonly updates: Stream.Stream<SessionRuntimeUpdate, SessionRuntimeError>;
  readonly lifecycle: Stream.Stream<ConversationLifecycle, SessionRuntimeError>;
  readonly snapshot: () => Effect.Effect<ConversationSnapshot, SessionRuntimeError>;
  readonly prompt: (
    text: string,
    attachments?: ReadonlyArray<Attachment>,
    renderUserMessageAsMarkdown?: boolean,
    presentationMode?: ProjectSessionPresentationMode,
    automaticTitle?: boolean,
    responseMode?: ConversationResponseMode,
  ) => Effect.Effect<string, SessionRuntimeError>;
  readonly steer: (
    text: string,
    attachments?: ReadonlyArray<Attachment>,
    renderUserMessageAsMarkdown?: boolean,
    presentationMode?: ProjectSessionPresentationMode,
    responseMode?: ConversationResponseMode,
  ) => Effect.Effect<string, SessionRuntimeError>;
  readonly followUp: (
    text: string,
    attachments?: ReadonlyArray<Attachment>,
    renderUserMessageAsMarkdown?: boolean,
    presentationMode?: ProjectSessionPresentationMode,
    responseMode?: ConversationResponseMode,
  ) => Effect.Effect<string, SessionRuntimeError>;
  readonly history?: (
    cursor: string,
  ) => Effect.Effect<
    { parts: UiPart[]; cursor?: string; newerCursor?: string },
    SessionRuntimeError
  >;
  readonly listQueuedMessages: () => Effect.Effect<PiQueuedMessages, SessionRuntimeError>;
  readonly pendingMessages: (
    includeTransport?: boolean,
  ) => Effect.Effect<NativePendingMessages, SessionRuntimeError>;
  readonly reorderPendingMessage: (
    input: PiPendingMessageReorder,
  ) => Effect.Effect<PiPendingMessages, SessionRuntimeError>;
  readonly clearQueue: () => Effect.Effect<PiQueuedMessages, SessionRuntimeError>;
  readonly cancelSteering: () => Effect.Effect<PiQueuedMessages, SessionRuntimeError>;
  readonly updateQueuedMessage: (
    partId: string,
    text: string,
  ) => Effect.Effect<PiQueuedMessages, SessionRuntimeError>;
  readonly setQueuePaused: (paused: boolean) => Effect.Effect<void, SessionRuntimeError>;
  readonly removeQueuedMessage: (
    partId: string,
  ) => Effect.Effect<PiQueuedMessages, SessionRuntimeError>;
  readonly steerQueuedMessage: (
    partId: string,
  ) => Effect.Effect<PiQueuedMessages, SessionRuntimeError>;
  /** Ends the current run first, so it needs `confirmSharedRun` like `abort`. */
  readonly sendQueuedMessageNow: (
    partId?: string,
    confirmSharedRun?: string,
  ) => Effect.Effect<PiQueuedMessages, SessionRuntimeError>;
  /** Replaces the last user message with a new turn, and returns once that turn is accepted. */
  readonly editMessage: (
    entryId: string,
    text: string,
    attachments: ReadonlyArray<Attachment>,
    renderUserMessageAsMarkdown: boolean,
    presentationMode?: ProjectSessionPresentationMode,
    responseMode?: ConversationResponseMode,
    turnId?: string,
  ) => Effect.Effect<void, SessionRuntimeError>;
  readonly setUserMessageMarkdown: (
    entryId: string,
    renderAsMarkdown: boolean,
  ) => Effect.Effect<void, SessionRuntimeError>;
  /**
   * A `stop` attributes a deliberate stop; omitted, the abort is an unexpected interruption.
   * Fails with `sharedRun`, stopping nothing, if the run includes other people's work and
   * `confirmSharedRun` is not that run's confirmation.
   */
  readonly abort: (
    stop?: TurnStop,
    confirmSharedRun?: string,
  ) => Effect.Effect<void, SessionRuntimeError>;
  /** Lets the current step finish, or takes that back. The user is the only one who asks for it.
   * Absent where the runtime has no such boundary. Shared runs are confirmed as in `abort`. */
  readonly stopAfterStep?: (
    stop: boolean,
    confirmSharedRun?: string,
  ) => Effect.Effect<void, SessionRuntimeError>;
  /** Closes the session for every holder, with the background work that would keep it open, and
   * waits for it. Absent if giving it up does the same. */
  readonly end?: Effect.Effect<void>;
  /** What its agent runs in the background now, which `end` stops. */
  readonly backgroundWork?: () => BackgroundWork | undefined;
  /** The latest output of a job that this session left running. Fails for any other. */
  readonly backgroundJobOutput?: (
    jobId: string,
  ) => Effect.Effect<BackgroundJobOutput, SessionRuntimeError>;
  /** What such a job runs, if the integration told. */
  readonly backgroundJobCommand?: (jobId: string) => BackgroundJobCommand | undefined;
  /** What of that a permanent chat would stop to go on with this model. */
  readonly workStoppedBy?: (next: SessionModel) => BackgroundWork | undefined;
  /** Fails as `abort` would, without stopping anything. Absent where runs are never shared. */
  readonly checkStop?: (confirmSharedRun?: string) => Effect.Effect<void, SessionRuntimeError>;
  readonly queueCommand: (
    command: string,
  ) => Effect.Effect<QueuedSessionCommandReceipt, SessionRuntimeError>;
  readonly inspectSession: (
    query: SessionInspectionQuery,
  ) => Effect.Effect<JsonValue, SessionRuntimeError>;
  readonly executeCommand: (
    command: string,
    arguments_: string,
  ) => Effect.Effect<string | undefined, SessionRuntimeError>;
  readonly applyConfiguration: (
    configuration: ChatConfiguration,
  ) => Effect.Effect<void, SessionRuntimeError>;
  readonly setModel: (
    provider: string,
    modelId: string,
  ) => Effect.Effect<void, SessionRuntimeError>;
  readonly setFastMode: (enabled: boolean) => Effect.Effect<void, SessionRuntimeError>;
  readonly setThinkingLevel: (level: ThinkingLevel) => Effect.Effect<void, SessionRuntimeError>;
  readonly setPiSetting: (update: PiSettingUpdate) => Effect.Effect<void, SessionRuntimeError>;
  readonly navigate: (
    entryId: string,
    options: { readonly summarize: boolean; readonly customInstructions?: string },
  ) => Effect.Effect<void, SessionRuntimeError>;
  readonly compact: (instructions?: string) => Effect.Effect<void, SessionRuntimeError>;
  readonly compactIfIdle: (
    instructions?: string,
  ) => Effect.Effect<IdleCompactionResult, SessionRuntimeError>;
  readonly toolPruneIfIdle: () => Effect.Effect<IdleCompactionResult, SessionRuntimeError>;
  readonly rename: (
    name: string,
    onlyIfUnnamed?: boolean,
  ) => Effect.Effect<void, SessionRuntimeError>;
  readonly fork: (
    entryId: string,
    title: string,
  ) => Effect.Effect<
    {
      readonly sessionId: string;
      readonly sessionFile: string;
      readonly artifactPointers: ReadonlyArray<ArtifactPointer>;
    },
    SessionRuntimeError
  >;
  readonly toolPrune: (
    entryId: string,
  ) => Effect.Effect<
    { readonly sessionId: string; readonly sessionFile: string },
    SessionRuntimeError
  >;
  readonly reviewParentContext: () => Effect.Effect<ReviewParentContext, SessionRuntimeError>;
  readonly notifySubagentCompletion: (
    result: Schema.Schema.Type<typeof Schema.Json>,
    completionId?: string,
  ) => Effect.Effect<void, SessionRuntimeError>;
  /** Answers a question from a permanent chat's memory, as Markdown. Only such a chat has it. */
  readonly lookUp?: (
    lookup: MemoryLookup,
    model: UtilityModel,
  ) => Effect.Effect<string, SessionRuntimeError>;
  readonly reload: () => Effect.Effect<void, SessionRuntimeError>;
  readonly publishSessionChanged: () => Effect.Effect<void, SessionRuntimeError>;
  readonly callCakeOperation: (
    command: string,
    input: JsonObject,
  ) => Effect.Effect<JsonValue, SessionRuntimeError>;
  readonly callCakeTool: (
    command: string,
    input: JsonObject,
  ) => Effect.Effect<CakeOperationInvocation, SessionRuntimeError>;
  readonly dispatchExtensionCompanionAction: (
    id: string,
    action: string,
    value: Schema.Schema.Type<typeof Schema.Json>,
  ) => Effect.Effect<void, SessionRuntimeError>;
}

export type SessionResolutionTarget = SessionRuntimeTarget & {
  readonly profile?: "ProjectSession" | "AutomationSession" | "SubagentSession";
};

type ResolutionInputIdentity = Pick<RuntimeRecoveryInput, "turnId" | "text">;

/** Reconcile durable evidence only; these callbacks must never deliver or resume work. */
export interface ResolutionReconciliation<E> {
  readonly canceled: (
    sessionId: string,
    inputs: readonly ResolutionInputIdentity[],
  ) => Effect.Effect<void, E>;
  readonly settled: (
    sessionId: string,
    input: ResolutionInputIdentity,
    result: PiTurnResult,
  ) => Effect.Effect<void, E>;
}

export interface CakeSessionRuntimeStatus {
  /** Start of the current accepted/executing stretch, not transcript modification time. */
  readonly workingStartedAt?: number;
  readonly recoveryIssue?: string;
  readonly latestTurnOutcome?: "complete" | "failed" | "aborted";
  readonly lastCompletedAt?: number;
  readonly streaming: boolean;
  /** Native command, cleanup, or other work can still own the session after streaming stops. */
  readonly writing?: boolean;
  readonly pending: boolean;
  readonly persisted: boolean;
  /** No turn is running, but its task goes on in what the last one left in the background. */
  readonly waitingForBackground?: boolean;
  /** What the session left running in the background, also while a turn runs. */
  readonly backgroundJobs?: readonly BackgroundJob[];
}

/** One session that is open now, whatever kind it is and whoever opened it. */
export interface LiveSession {
  readonly sessionId: string;
  readonly workingDirectory: string;
  readonly ownerSessionId?: string;
  /** Running, or about to run an accepted message. Paused and queued messages are not work. */
  readonly working: boolean;
  /** Nothing runs or follows by itself, but messages wait in its paused queue. */
  readonly onlyHolds?: boolean;
  /** Its agent left a command running, such as a test run or a server. That alone is not `working`. */
  readonly backgroundCommand?: boolean;
  /** To-dos whose discussion is queued or running, or that this chat's reply is creating. */
  readonly openedTodoIds?: readonly string[];
  /** When the session last reported anything or accepted a message, in epoch milliseconds. */
  readonly lastEventAt: number;
}

export class CakeSessionRuntimes extends Context.Service<
  CakeSessionRuntimes,
  {
    readonly createHistoryHandoff?: () => SessionHistoryHandoff;
    /** Bind an existing external session by its native reference after a cold
     * `history.inspect`. Never opens a live client or submits. Reuses an existing live
     * binding of the same reference at the same location. */
    readonly attach?: (request: {
      readonly integration: string;
      readonly nativeRef: string;
      readonly workingDirectory: string;
      readonly sessionDirectory: string;
    }) => Effect.Effect<
      { readonly sessionId: string; readonly attached: boolean },
      SessionRuntimeError
    >;
    readonly sessionIds: (query: SessionRuntimeQuery) => Stream.Stream<string, SessionRuntimeError>;
    /** `sessionIds` for many locations, in the order given. Asking for each location separately
     * costs seconds with thousands of old worktrees. */
    readonly sessionIdsAt: (
      locations: ReadonlyArray<SessionIdentityLocation>,
    ) => Effect.Effect<ReadonlyArray<ReadonlyArray<string>>, SessionRuntimeError>;
    readonly catalog: (
      query: SessionRuntimeQuery,
    ) => Stream.Stream<PiSessionSummary, SessionRuntimeError>;
    /** Regular-Pi discovery evidence owned by one catalog generation, never recovery authority. */
    readonly catalogSnapshot: (
      query: SessionRuntimeQuery,
    ) => Effect.Effect<SessionFileSnapshot, SessionRuntimeError>;
    readonly catalogEntry: (
      query: SessionRuntimeQuery,
      sessionId: string,
      fileSnapshot?: SessionFileSnapshot,
    ) => Effect.Effect<PiSessionSummary | undefined, SessionRuntimeError>;
    /** Recovery authority only: exact filename/collision checks and shared-root cwd discovery,
     * without title/transcript projection. A permanent chat has one once it has saved messages. */
    readonly hasTranscript: (
      target: Pick<
        SessionRuntimeTarget,
        "workingDirectory" | "sessionDirectory" | "sessionId" | "direct"
      >,
    ) => Effect.Effect<boolean, SessionRuntimeError>;
    readonly inspect: (
      target: SessionRuntimeTarget,
      options?: WorkspacePiSessionPreviewOptions,
    ) => Effect.Effect<PiSessionPreview, SessionRuntimeError>;
    /** The context size and prompt cache of a session, idle or running, for lists of sessions.
     * Never starts an integration's program. `undefined` when there is no measurement. */
    readonly contextMetadata: (
      target: SessionRuntimeTarget,
      options?: Pick<WorkspacePiSessionPreviewOptions, "sessionFile">,
    ) => Effect.Effect<SessionContextMetadata | undefined, SessionRuntimeError>;
    /** Only after a serialized first start with no previous owner definitely failed
     * and its acquisition scope has closed. Never deletes an integration's native data. */
    readonly rollbackUnacceptedStart?: (
      sessionId: string,
    ) => Effect.Effect<void, SessionRuntimeError>;
    readonly acquire: (
      options: CakeSessionRuntimeAcquireOptions,
    ) => Effect.Effect<CakeSessionHandle, SessionRuntimeError, Scope.Scope>;
    /** Reopen a retained turn through the integration using its exact original profile. */
    readonly currentOptions?: (
      sessionId: string,
      target?: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionDirectory">,
    ) => Effect.Effect<CakeSessionRuntimeAcquireOptions, SessionRuntimeError>;
    readonly acquireCurrent: (
      target: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionId" | "sessionDirectory">,
    ) => Effect.Effect<CakeSessionHandle, SessionRuntimeError, Scope.Scope>;
    /** Acquires an assembled primary-session runtime by its globally unique Pi Session ID. */
    readonly acquireSession: (
      sessionId: string,
    ) => Effect.Effect<CakeSessionHandle, SessionRuntimeError, Scope.Scope>;
    /** Tests runtime presence without loading history, recovery state, or acquiring a lease. */
    readonly hasCurrent: (
      target: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionId" | "sessionDirectory">,
    ) => Effect.Effect<boolean>;
    /** Reads an already-acquired runtime without constructing or retaining one. */
    readonly currentStatus: (
      target: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionId" | "sessionDirectory">,
    ) => Effect.Effect<CakeSessionRuntimeStatus | undefined>;
    /** Check actual runtime work and freeze idle native queues through the archive commit.
     * Withdraw under the caller's family admission lock; never signal Stop. */
    readonly prepareResolution: (targets: readonly SessionResolutionTarget[]) => Effect.Effect<
      {
        readonly withdraw: <E>(
          authorize: Effect.Effect<void, E>,
          reconciliation?: ResolutionReconciliation<E>,
        ) => Effect.Effect<void, E | SessionRuntimeError>;
      },
      SessionRuntimeError,
      Scope.Scope
    >;
    /** Every open session. Does not read history/recovery or acquire runtimes. */
    readonly liveSessions: () => Effect.Effect<ReadonlyArray<LiveSession>>;
    /** Emits once subscribed, then whenever `liveSessions` may differ. Bursts are merged. */
    readonly liveSessionChanges: () => Stream.Stream<void>;
    /** Live activity only, without sessions that are `onlyHolds`; does not read history/recovery
     * or acquire runtimes. */
    readonly activeWorkingDirectories: () => Effect.Effect<ReadonlyArray<string>>;
    /** Last transcript write of an already-acquired runtime: one stat, never a transcript parse. */
    readonly currentModifiedAt: (
      target: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionId" | "sessionDirectory">,
    ) => Effect.Effect<string | undefined>;
    readonly currentTurnIds: (
      target: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionId" | "sessionDirectory">,
    ) => Effect.Effect<ReadonlyArray<string>>;
    readonly executingTurnIds: (
      target: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionId" | "sessionDirectory">,
    ) => Effect.Effect<ReadonlyArray<string>>;
    /** "running" until the turn and its settlement hooks finish; "unknown" once the runtime
     * no longer holds the turn or its outcome. */
    readonly turnSettlement: (
      target: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionId" | "sessionDirectory">,
      turnId: string,
    ) => Effect.Effect<"running" | "complete" | "failed" | "aborted" | "unknown">;
    /** Called after permanent session/worker deletion, never on ordinary runtime release. */
    readonly forgetRecovery: (sessionId: string) => Effect.Effect<void, SessionRuntimeError>;
    /** Follows from now on what can make a session start that could not. The returned Effect waits
     * for the next such change: of the models or extensions, or something else started it. */
    readonly startChanges: (
      sessionId: string,
    ) => Effect.Effect<Effect.Effect<void>, never, Scope.Scope>;
    readonly refreshModels: () => Effect.Effect<void, SessionRuntimeError>;
    readonly reloadWorkingDirectory: (
      workingDirectory: string,
    ) => Effect.Effect<void, SessionRuntimeError>;
    readonly reloadAll: () => Effect.Effect<void, SessionRuntimeError>;
    readonly reloadCakeChatContext: () => Effect.Effect<void, SessionRuntimeError>;
    /** Reads durable pointers from every Pi Session under the supplied roots. */
    readonly durableArtifactReferences: (
      sessionRoots: ReadonlyArray<string>,
    ) => Effect.Effect<
      { readonly sessionIds: ReadonlyArray<string>; readonly lineageIds: ReadonlyArray<string> },
      SessionRuntimeError
    >;
  }
>()("cake/services/integrations/CakeSessionRuntimes") {}
