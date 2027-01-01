import { SessionPurpose } from "./session-purpose";
import { validModelIdentity } from "../models/integration-model-data";
import { Schema } from "effect";
import { BackgroundJob } from "../conversations/background-work";
import { modelUnavailableField } from "../conversations/model-unavailable";
import { SessionContextMetadata } from "../conversations/session-context-metadata";
import {
  conversationSnapshotSchema,
  sessionUsageSchema,
  SESSION_TITLE_MAX_LENGTH,
} from "../conversations/session-contract";
import { IntegrationCapabilities } from "../integrations/plugins";
import { ManagedWorktreeContext } from "../worktrees/managed-worktree-data";
import { CakeChatLaunchReport } from "./session-reporting";
import {
  SessionChatConfiguration,
  SessionChatPromptInput,
} from "../conversations/conversation-data";

import { SessionSubject } from "./session-subject";

const boundedId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const boundedPath = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096));
const boundedText = Schema.String.check(Schema.isMaxLength(262_144));

export const ProjectSessionLocation = Schema.Struct({
  projectPath: boundedPath,
  projectName: Schema.String,
  workingDirectory: boundedPath,
  sessionDirectory: boundedPath,
  resolvedSessionDirectory: boundedPath,
  managedWorktree: Schema.optionalKey(ManagedWorktreeContext),
  worktreeName: Schema.optionalKey(Schema.String),
});
export interface ProjectSessionLocation extends Schema.Schema.Type<typeof ProjectSessionLocation> {}

export const ProjectSessionSummary = Schema.Struct({
  subject: Schema.optionalKey(SessionSubject),
  handoff: Schema.optionalKey(
    Schema.Struct({
      currentSessionId: boundedId,
      currentIntegration: boundedId,
      index: Schema.Int,
      count: Schema.Int,
    }),
  ),
  integration: Schema.optionalKey(boundedId),
  integrationUnavailable: Schema.optionalKey(Schema.Boolean),
  /** Cloud/remote integration: no local worktree, git, changes, Terminal or VS Code. */
  remoteWorkspace: Schema.optionalKey(Schema.Boolean),
  purpose: Schema.optionalKey(SessionPurpose),
  sessionId: boundedId,
  title: Schema.String.check(Schema.isMaxLength(SESSION_TITLE_MAX_LENGTH)),
  createdAt: Schema.String,
  modifiedAt: Schema.String,
  messageCount: Schema.Int,
  parentSessionId: Schema.optionalKey(boundedId),
  resolved: Schema.Boolean,
  unread: Schema.Boolean,
  running: Schema.Boolean,
  /** No turn is running, but the task goes on in a command or agent that the last one started. */
  waitingForBackground: Schema.optionalKey(Schema.Boolean),
  /** What the session left running, also while a turn runs. Absent when nothing is. */
  backgroundJobs: Schema.optionalKey(Schema.Array(BackgroundJob)),
  /** Runtime-owned start of this working stretch; absent when idle or unknown. */
  workingStartedAt: Schema.optionalKey(Schema.Number),
  /** Recovery paused safely; this session needs fresh user input, not automatic replay. */
  recoveryIssue: Schema.optionalKey(boundedText),
  latestTurnOutcome: Schema.optionalKey(Schema.Literals(["complete", "failed", "aborted"])),
  /** Runtime-owned completion time in epoch milliseconds; absent for legacy sessions. */
  lastCompletedAt: Schema.optionalKey(Schema.Number),
  projectPath: boundedPath,
  projectName: Schema.String,
  workingDirectory: boundedPath,
  worktreeName: Schema.optionalKey(Schema.String),
  familyId: Schema.optionalKey(boundedId),
  familyParentSessionId: Schema.optionalKey(boundedId),
  familyChildSessionIds: Schema.optionalKey(Schema.Array(boundedId)),
  familyChildOrder: Schema.optionalKey(Schema.Int),
  familyDepth: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  /** Present when Cake Chat launched this session; drives its header activity. */
  cakeChatLaunch: Schema.optionalKey(
    Schema.Struct({
      requesterSessionId: boundedId,
      launchedAt: Schema.optionalKey(Schema.String),
      lastReport: Schema.optionalKey(CakeChatLaunchReport),
    }),
  ),
});
export interface ProjectSessionSummary extends Schema.Schema.Type<typeof ProjectSessionSummary> {}

export const ProjectSessionCatalogQuery = Schema.Struct({
  projectPath: boundedPath,
  resolved: Schema.Boolean,
  /** Resolved root rows (with their families). Defaults to ten; zero requests only the total. */
  limit: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type ProjectSessionCatalogQuery = Schema.Schema.Type<typeof ProjectSessionCatalogQuery>;

export const ProjectSessionPreview = Schema.Struct({
  awaitingTranscript: Schema.optionalKey(Schema.Literal(true)),
  integration: Schema.optionalKey(boundedId),
  integrationCapabilities: Schema.optionalKey(IntegrationCapabilities),
  contextMetadata: Schema.optionalKey(SessionContextMetadata),
  historyCursor: conversationSnapshotSchema.fields.historyCursor,
  usage: Schema.optionalKey(sessionUsageSchema),
  diagnostics: Schema.optionalKey(conversationSnapshotSchema.fields.diagnostics),
  extensionUi: Schema.optionalKey(Schema.toType(conversationSnapshotSchema.fields.extensionUi)),
  sessionId: boundedId,
  projectPath: boundedPath,
  workingDirectory: boundedPath,
  // Empty when the integration does not expose a local transcript path.
  sessionFile: Schema.String.check(Schema.isMaxLength(4_096)),
  parts: Schema.Array(Schema.Json),
  firstUserMessage: Schema.optionalKey(boundedText),
  resolved: Schema.Boolean,
  model: Schema.optionalKey(
    Schema.Struct({
      // A named integration may report a display model without a provider.
      provider: Schema.String.check(Schema.isMaxLength(256)),
      modelId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
      name: Schema.optionalKey(Schema.String),
    }),
  ),
  worktreeName: Schema.optionalKey(Schema.String),
  managedWorktree: Schema.optionalKey(ManagedWorktreeContext),
}).check(
  Schema.makeFilter(
    (value) => !value.model || !!value.model.provider || (value.integration ?? "pi") !== "pi",
    { expected: "a model provider for Pi sessions" },
  ),
  Schema.makeFilter(
    (value) =>
      !!value.sessionFile ||
      (value.integration ?? "pi") !== "pi" ||
      // A filter that returns undefined passes.
      (value.awaitingTranscript === true && !value.parts.length),
    {
      expected: "a local transcript path for Pi sessions",
    },
  ),
);
export interface ProjectSessionPreview extends Schema.Schema.Type<typeof ProjectSessionPreview> {}

const CreationModel = Schema.Struct({
  ...SessionChatConfiguration.fields,
  provider: Schema.String.check(Schema.isMaxLength(256)),
  modelId: Schema.String.check(Schema.isMaxLength(512)),
}).check(validModelIdentity);

export const ProjectSessionControlInvocation = Schema.TaggedUnion({
  InvokeAppControl: {
    command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    input: Schema.Record(Schema.String, Schema.Json),
  },
  CreateSession: {
    purpose: Schema.optionalKey(SessionPurpose),
    todoId: Schema.optionalKey(Schema.String.check(Schema.isUUID(4))),
    name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
    initialPrompt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100_000)),
    worktreeName: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/)),
    ),
    model: CreationModel,
  },
  ForkSession: {
    entryId: boundedId,
    prompt: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100_000)),
    ),
    title: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500))),
    resolveSource: Schema.Boolean,
    open: Schema.Boolean,
    destinationWorkingDirectory: Schema.optionalKey(boundedPath),
  },
  PresentForkSession: {
    sourceSessionId: boundedId,
    forkSessionId: boundedId,
    workingDirectory: boundedPath,
  },
  ProjectChildSession: {
    childSessionId: boundedId,
    title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
    familyId: boundedId,
    familyChildOrder: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    familyDepth: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    workingDirectory: boundedPath,
    open: Schema.Boolean,
  },
});
export type ProjectSessionControlInvocation = Schema.Schema.Type<
  typeof ProjectSessionControlInvocation
>;

export const ProjectSessionControlRequest = Schema.Struct({
  sessionId: boundedId,
  controlRequestId: Schema.String.check(Schema.isUUID(4)),
  invocation: ProjectSessionControlInvocation,
});
export interface ProjectSessionControlRequest extends Schema.Schema.Type<
  typeof ProjectSessionControlRequest
> {}

export const ProjectSessionTarget = Schema.Struct({
  sessionId: boundedId,
  workingDirectory: Schema.optionalKey(boundedPath),
});
export interface ProjectSessionTarget extends Schema.Schema.Type<typeof ProjectSessionTarget> {}

export const BackgroundJobTarget = Schema.Struct({
  ...ProjectSessionTarget.fields,
  jobId: boundedId,
});
export interface BackgroundJobTarget extends Schema.Schema.Type<typeof BackgroundJobTarget> {}

export const ProjectSessionCompanionActionInput = Schema.Struct({
  ...ProjectSessionTarget.fields,
  companionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  action: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  value: Schema.Json,
});
export interface ProjectSessionCompanionActionInput extends Schema.Schema.Type<
  typeof ProjectSessionCompanionActionInput
> {}

export const ProjectSessionPromptInput = Schema.Struct({
  ...SessionChatPromptInput.fields,
  workingDirectory: Schema.optionalKey(boundedPath),
});
export interface ProjectSessionPromptInput extends Schema.Schema.Type<
  typeof ProjectSessionPromptInput
> {}

export const ProjectSessionStartInput = Schema.Struct({
  subject: Schema.optionalKey(SessionSubject),
  purpose: Schema.optionalKey(SessionPurpose),
  todoId: Schema.optionalKey(Schema.String.check(Schema.isUUID(4))),
  sessionId: boundedId,
  projectPath: Schema.optionalKey(boundedPath),
  workingDirectory: boundedPath,
  configuration: Schema.optionalKey(SessionChatConfiguration),
  name: Schema.optionalKey(Schema.String),
  /** Set false when submission-time naming is in flight, avoiding a duplicate runtime request. */
  automaticTitle: Schema.optionalKey(Schema.Boolean),
  labelIds: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isUUID(4))).check(
      Schema.isMaxLength(100),
      Schema.isUnique(),
    ),
  ),
  text: SessionChatPromptInput.fields.text,
  attachments: SessionChatPromptInput.fields.attachments,
  renderUserMessageAsMarkdown: SessionChatPromptInput.fields.renderUserMessageAsMarkdown,
  original: SessionChatPromptInput.fields.original,
  presentationMode: SessionChatPromptInput.fields.presentationMode,
  clientId: SessionChatPromptInput.fields.clientId,
});
export interface ProjectSessionStartInput extends Schema.Schema.Type<
  typeof ProjectSessionStartInput
> {}

/** Attach an existing external session to a registered Project by its opaque native reference. */
export const ProjectSessionAttachInput = Schema.Struct({
  projectPath: boundedPath,
  integration: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  nativeRef: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(4_096)),
});
export interface ProjectSessionAttachInput extends Schema.Schema.Type<
  typeof ProjectSessionAttachInput
> {}

/** `attached: false` means the reference was already attached; `sessionId` is that session. */
export const ProjectSessionAttachResult = Schema.Struct({
  sessionId: boundedId,
  projectPath: boundedPath,
  workingDirectory: boundedPath,
  attached: Schema.Boolean,
});
export interface ProjectSessionAttachResult extends Schema.Schema.Type<
  typeof ProjectSessionAttachResult
> {}

export class ProjectSessionError extends Schema.TaggedError<ProjectSessionError>()(
  "ProjectSessionError",
  {
    operation: Schema.String,
    message: Schema.String,
    /** Set when no session has this ID, so a caller can say so in its own words. */
    missing: Schema.optional(Schema.Literal(true)),
    /** The agent may have taken the message although sending it failed. */
    acceptanceUnknown: Schema.optional(Schema.Literal(true)),
    ...modelUnavailableField,
  },
) {}
