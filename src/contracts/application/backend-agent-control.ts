import {
  SessionMessageDelivery,
  sessionMessageDeliveryCheck,
} from "../conversations/session-message-delivery";
import {
  SessionCompactInput,
  SessionCompactBatchInput,
  SessionToolPruneInput,
} from "../project-sessions/session-compaction";
import { PendingReportAcknowledge, PendingReportRead } from "../conversations/pending-report";
import { CompletionInboxUpdate } from "../conversations/completion-inbox";
import { NoticeDeliveryRetry } from "../session-families/session-family-document";
import { ResultDelivery } from "../conversations/result-delivery";
import { Schema } from "effect";
import {
  SessionModelSwitchInput,
  SessionModelSwitchTarget,
} from "../conversations/session-model-switch";
import {
  AutomationAgentInvocation,
  automationToolDescriptions,
} from "../automations/agent-automations";
import { sessionTargetDescription } from "../project-sessions/session-reference";
import { SessionLabelColor } from "./application-data";
import {
  CurrentProjectSettingsGetInput,
  CurrentProjectSettingsUpdateInput,
  ProjectSettingsGetInput,
  ProjectSettingsUpdateInput,
} from "../projects/project-settings-schema";
import { SessionHistoryQuery } from "../conversations/session-query-data";
import { SessionResolveInput } from "../project-sessions/session-resolve-control";
import { SessionPurposeSetInput } from "../project-sessions/session-purpose-control";
import { inputRefsSchema } from "../conversations/task-input";
import { promptFilesSchema } from "../conversations/prompt-files";
import { messageRefsSchema } from "../conversations/message-reference";
import { confirmSharedRunField } from "../conversations/shared-run";
import { jsonObjectSchema } from "../serialization/json-contract";
import { DiagnosticsSearchInput } from "../diagnostics/diagnostics-search";
import { AgentListInput } from "../agent/agent-list-data";
import { AgentSessionListInput } from "../project-sessions/agent-session-list";
import { AgentProjectInfoInput } from "../projects/agent-projects";
import {
  AgentScheduleInput,
  AgentScheduledListInput,
  AgentScheduledReadInput,
} from "../scheduled-messages/agent-scheduled-messages";

const bounded = (min: number, max: number) =>
  Schema.String.check(Schema.isMinLength(min), Schema.isMaxLength(max));
const trimmed = (min: number, max: number) =>
  Schema.Trim.check(Schema.isMinLength(min), Schema.isMaxLength(max));
const id = Schema.String.check(Schema.isUUID(4));
const target = { sessionId: bounded(1, 256).annotate({ description: sessionTargetDescription }) };
const message = {
  promptFiles: Schema.optionalKey(promptFilesSchema),
  resultDelivery: Schema.optionalKey(ResultDelivery),
  text: trimmed(1, 100_000),
  delivery: Schema.optionalKey(SessionMessageDelivery),
  threadId: Schema.optionalKey(id),
  replyToMessageId: Schema.optionalKey(id),
};
const operation = <const Name extends string, Input extends Schema.Constraint>(
  name: Name,
  input: Input,
) => Schema.Struct({ name: Schema.Literal(name), arguments: input });

export const SessionLabelListInput = Schema.Struct({
  ...AgentListInput.fields,
  projectPath: Schema.optionalKey(bounded(1, 4096)),
});

export const AgentSessionAbortInput = Schema.Struct({
  ...target,
  reason: Schema.optionalKey(trimmed(1, 500)),
  ...confirmSharedRunField,
});

/** Shared decoding for backend-owned application controls. Window selection/layout is deliberately absent. */
export const BackendAgentInvocation = Schema.Union([
  ...AutomationAgentInvocation.members,
  operation("diagnostics.search", DiagnosticsSearchInput),
  operation("projects.list", AgentListInput),
  operation("projects.info", AgentProjectInfoInput),
  operation("project.settings.get", CurrentProjectSettingsGetInput),
  operation("project.settings.update", CurrentProjectSettingsUpdateInput),
  operation("projects.settings.get", ProjectSettingsGetInput),
  operation("projects.settings.update", ProjectSettingsUpdateInput),
  operation("session-labels.list", SessionLabelListInput),
  operation(
    "session-labels.add",
    Schema.Struct({
      name: trimmed(1, 40),
      color: SessionLabelColor,
      projectPath: Schema.optionalKey(bounded(1, 4096)),
    }),
  ),
  operation(
    "session-labels.update",
    Schema.Struct({
      labelId: id,
      name: Schema.optionalKey(trimmed(1, 40)),
      color: Schema.optionalKey(SessionLabelColor),
    }),
  ),
  operation("session-labels.remove", Schema.Struct({ labelId: id })),
  operation(
    "session-labels.reorder",
    Schema.Struct({
      labelId: id,
      index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(99)),
    }),
  ),
  operation("sessions.list", AgentSessionListInput),
  operation("sessions.info", Schema.Struct(target)),
  operation("sessions.abort", AgentSessionAbortInput),
  operation("sessions.set-model", SessionModelSwitchInput),
  operation("sessions.model-switch-status", SessionModelSwitchTarget),
  operation("sessions.compact", SessionCompactInput),
  operation("sessions.tool-prune", SessionToolPruneInput),
  operation("sessions.compact-batch", SessionCompactBatchInput),
  operation("sessions.list-family", AgentListInput),
  operation("sessions.set-purpose", SessionPurposeSetInput),
  operation("sessions.resolve", SessionResolveInput),
  operation("sessions.release-review", Schema.Struct(target)),
  operation(
    "sessions.set-labels",
    Schema.Struct({
      ...target,
      labelIds: Schema.Array(id).check(Schema.isMaxLength(100), Schema.isUnique()),
    }),
  ),
  operation("sessions.history", Schema.Struct({ ...target, ...SessionHistoryQuery.fields })),
  operation("sessions.compactions", Schema.Struct({ ...target, ...SessionHistoryQuery.fields })),
  operation("sessions.tree", Schema.Struct({ ...target, ...SessionHistoryQuery.fields })),
  operation("sessions.context", Schema.Struct(target)),
  operation("sessions.usage", Schema.Struct(target)),
  operation("sessions.commands", Schema.Struct(target)),
  operation(
    "sessions.cake",
    Schema.Struct({
      ...target,
      command: bounded(1, 256),
      input: Schema.optionalKey(jsonObjectSchema),
    }),
  ),
  operation(
    "sessions.send",
    Schema.Struct({
      sessionId: Schema.optionalKey(target.sessionId),
      ...message,
      inputRefs: Schema.optionalKey(inputRefsSchema),
      messageRefs: Schema.optionalKey(messageRefsSchema),
      maxMessages: Schema.optionalKey(
        Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(1000)),
      ),
    }).check(sessionMessageDeliveryCheck),
  ),
  operation("sessions.reply", Schema.Struct(message).check(sessionMessageDeliveryCheck)),
  operation("sessions.reports", AgentListInput),
  operation("sessions.reports.read", PendingReportRead),
  operation("sessions.reports.acknowledge", PendingReportAcknowledge),
  operation("sessions.completions", AgentListInput),
  operation("sessions.completions.update", CompletionInboxUpdate),
  operation("sessions.deliveries", AgentListInput),
  operation("sessions.deliveries.retry", NoticeDeliveryRetry),
  operation("sessions.thread", Schema.Struct({ threadId: Schema.optionalKey(id) })),
  operation("sessions.close-thread", Schema.Struct({ threadId: Schema.optionalKey(id) })),
  operation("sessions.schedule", AgentScheduleInput),
  operation("sessions.scheduled", AgentScheduledListInput),
  operation("sessions.scheduled-info", AgentScheduledReadInput),
  operation("sessions.cancel-scheduled", Schema.Struct({ id: bounded(1, 256) })),
]);
export type BackendAgentInvocation = Schema.Schema.Type<typeof BackendAgentInvocation>;

export const backendAgentCommands: ReadonlySet<string> = new Set([
  ...automationToolDescriptions.map((item) => item.command),
  "diagnostics.search",
  "projects.list",
  "projects.info",
  "project.settings.get",
  "project.settings.update",
  "projects.settings.get",
  "projects.settings.update",
  "session-labels.list",
  "session-labels.add",
  "session-labels.update",
  "session-labels.remove",
  "session-labels.reorder",
  "sessions.list",
  "sessions.list-family",
  "sessions.set-labels",
  "sessions.set-purpose",
  "sessions.resolve",
  "sessions.release-review",
  "sessions.info",
  "sessions.abort",
  "sessions.set-model",
  "sessions.model-switch-status",
  "sessions.compact",
  "sessions.tool-prune",
  "sessions.compact-batch",
  "sessions.history",
  "sessions.compactions",
  "sessions.tree",
  "sessions.context",
  "sessions.usage",
  "sessions.commands",
  "sessions.cake",
  "sessions.send",
  "sessions.reply",
  "sessions.thread",
  "sessions.close-thread",
  "sessions.reports",
  "sessions.reports.read",
  "sessions.reports.acknowledge",
  "sessions.completions",
  "sessions.completions.update",
  "sessions.deliveries",
  "sessions.deliveries.retry",
  "sessions.schedule",
  "sessions.scheduled",
  "sessions.scheduled-info",
  "sessions.cancel-scheduled",
]);
