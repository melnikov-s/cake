import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { SessionPurpose } from "../../contracts/project-sessions/session-purpose";
import { SessionCatalogUpdate } from "../../contracts/application/catalog-data";
import { ProjectSessionSignalsUpdate } from "../../contracts/project-sessions/project-session-signals";
import { SessionChatConfiguration, TurnId } from "../../contracts/conversations/conversation-data";
import {
  ProjectSessionResolutionDomainFailure,
  WorkingDirectoryResolutionResult,
} from "../../contracts/project-sessions/project-session-resolution";
import {
  BackgroundJobCommand,
  BackgroundJobOutput,
} from "../../contracts/conversations/background-work";
import {
  BackgroundJobTarget,
  FinishFocusInput,
  ProjectSessionAttachInput,
  ProjectSessionAttachResult,
  ProjectSessionError,
  ProjectSessionCatalogQuery,
  ProjectSessionCompanionActionInput,
  ProjectSessionPreview,
  ProjectSessionSummary,
  ProjectSessionStartInput,
  ProjectSessionTarget,
} from "../../contracts/project-sessions/project-session-data";
import { jsonObjectSchema, jsonValueSchema } from "../../contracts/serialization/json-contract";
import { SESSION_TITLE_MAX_LENGTH } from "../../contracts/conversations/session-contract";

export const ProjectSessionRpc = RpcGroup.make(
  Rpc.make("projectSessions.observeSignals", {
    success: ProjectSessionSignalsUpdate,
    error: ProjectSessionError,
    stream: true,
  }),
  Rpc.make("projectSessions.observeCatalog", {
    payload: ProjectSessionCatalogQuery,
    success: SessionCatalogUpdate,
    error: ProjectSessionError,
    stream: true,
  }),
  Rpc.make("projectSessions.lookup", {
    payload: ProjectSessionTarget,
    success: ProjectSessionSummary,
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.inspect", {
    payload: ProjectSessionTarget,
    success: ProjectSessionPreview,
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.start", {
    payload: ProjectSessionStartInput,
    success: TurnId,
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.finishFocus", {
    payload: FinishFocusInput,
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.attach", {
    payload: ProjectSessionAttachInput,
    success: ProjectSessionAttachResult,
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.open", {
    payload: ProjectSessionTarget,
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.getChangelog", {
    payload: ProjectSessionTarget,
    success: Schema.String,
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.readBackgroundJob", {
    payload: BackgroundJobTarget,
    success: BackgroundJobOutput,
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.readBackgroundJobCommand", {
    payload: BackgroundJobTarget,
    success: BackgroundJobCommand,
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.navigate", {
    payload: {
      ...ProjectSessionTarget.fields,
      entryId: Schema.String,
      summarize: Schema.Boolean,
      customInstructions: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_384))),
    },
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.dispatchExtensionCompanionAction", {
    payload: ProjectSessionCompanionActionInput,
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.callCakeOperation", {
    payload: {
      ...ProjectSessionTarget.fields,
      command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
      input: jsonObjectSchema,
    },
    success: jsonValueSchema,
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.toolPrune", {
    payload: {
      ...ProjectSessionTarget.fields,
      entryId: Schema.String,
      prompt: Schema.optional(Schema.String),
    },
    success: Schema.Struct({ sessionId: Schema.String }),
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.setPurpose", {
    payload: { ...ProjectSessionTarget.fields, purpose: SessionPurpose },
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.rename", {
    payload: {
      ...ProjectSessionTarget.fields,
      onlyIfUnnamed: Schema.optionalKey(Schema.Boolean),
      name: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(SESSION_TITLE_MAX_LENGTH),
      ),
    },
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.handoff", {
    payload: {
      sessionId: ProjectSessionTarget.fields.sessionId,
      configuration: SessionChatConfiguration,
    },
    success: Schema.Struct({ sessionId: Schema.String }),
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.fork", {
    payload: {
      ...ProjectSessionTarget.fields,
      entryId: Schema.String,
      destinationWorkingDirectory: Schema.optional(Schema.String),
      resolveSource: Schema.optional(Schema.Boolean),
    },
    success: Schema.Struct({ sessionId: Schema.String }),
    error: Schema.Union([ProjectSessionError, ProjectSessionResolutionDomainFailure]),
  }),
  Rpc.make("projectSessions.resolve", {
    payload: Schema.Struct({
      ...ProjectSessionTarget.fields,
      userInitiated: Schema.optionalKey(Schema.Boolean),
    }),
    error: Schema.Union([ProjectSessionError, ProjectSessionResolutionDomainFailure]),
  }),
  Rpc.make("projectSessions.resolveWorkingDirectory", {
    payload: { workingDirectory: Schema.String },
    success: WorkingDirectoryResolutionResult,
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.restore", {
    payload: Schema.Struct({
      ...ProjectSessionTarget.fields,
      userInitiated: Schema.optionalKey(Schema.Boolean),
    }),
    error: ProjectSessionError,
  }),
  Rpc.make("projectSessions.respondControl", {
    payload: {
      sessionId: ProjectSessionTarget.fields.sessionId,
      controlRequestId: Schema.String.check(Schema.isUUID(4)),
      result: Schema.Json,
    },
    error: ProjectSessionError,
  }),
);
