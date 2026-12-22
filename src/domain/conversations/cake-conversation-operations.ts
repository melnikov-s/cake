import { Schema } from "effect";
import {
  sessionCompactionDefinitions,
  SessionCompactionOutput,
} from "../../contracts/project-sessions/session-compaction";
import {
  sessionListGuidance,
  sessionListResult,
  AgentSessionListInput,
} from "../../contracts/project-sessions/agent-session-list";
import {
  AgentPendingListInput,
  AgentPendingReadInput,
  agentPendingPage,
  agentPendingRead,
} from "../../contracts/conversations/agent-pending-messages";
import {
  SessionNavigationInput,
  sessionNavigationHelp,
} from "../../contracts/application/session-navigation";
import { SessionReviewInput, sessionReviewHelp } from "../../contracts/application/session-review";
import { windowControlDefinitions } from "../../contracts/application/window-control-definitions";
import { CakeModelSelection } from "../../contracts/model-presets/cake-model-selection";
import { jsonObjectSchema, type JsonObject } from "../../contracts/serialization/json-contract";

import { SESSION_TITLE_MAX_LENGTH } from "../../contracts/conversations/session-contract";
import {
  SessionHistoryQuery,
  QueuedSessionCommand,
} from "../../contracts/conversations/session-query-data";

import {
  SessionPurposeOutput,
  SessionPurposeSetInput,
  sessionPurposeSetDefinition,
} from "../../contracts/project-sessions/session-purpose-control";
import { PiPendingMessageReorder } from "../../contracts/conversations/pending-message-data";
import { confirmSharedRunField, sharedRunGuidance } from "../../contracts/conversations/shared-run";
import { AgentSessionAbortInput } from "../../contracts/application/backend-agent-control";

import type { RuntimeOperationApi } from "../../contracts/agent/cake-operation-api";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";

const queuedTarget = {
  sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  partId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
};

export function createConversationOperations(
  api: () => RuntimeOperationApi,
): CakeOperationDefinition[] {
  const empty = Schema.Struct({});
  const invokeAppControl =
    (command: string): CakeOperationDefinition["execute"] =>
    (input, context) => {
      // SAFETY: CakeOperationRegistry decoded input with the operation's object schema.
      return api().invokeAppControl(command, input as JsonObject, context.signal);
    };
  return [
    ...sessionCompactionDefinitions.map((definition): CakeOperationDefinition => ({
      ...definition,
      requires: "invokeAppControl",
      outputSchema: SessionCompactionOutput,
      execute: invokeAppControl(definition.command),
    })),
    {
      command: "session.info",
      topic: "sessions",
      summary: "Inspect caller metadata",
      guidance: [
        "Singular session.* operations always target the calling session and never accept a sessionId.",
        "sessionFile is the full path to Pi's authoritative JSONL transcript.",
      ],
      inputSchema: empty,
      examples: [{}],
      result:
        "The session identity, title, full sessionFile path, firstUserMessage, workspacePath, resolution state, and provider/model/reasoning.",
      execute: async () => api().info(),
    },
    {
      command: "session.rename",
      topic: "sessions",
      summary: "Rename caller",
      guidance: [
        "Singular session.* operations always target the calling session and never accept a sessionId.",
      ],
      inputSchema: Schema.Struct({
        title: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(500))),
      }),
      examples: [{ input: { title: "Authentication refactor" } }],
      result: "The calling session ID and committed title.",
      execute: (input) => {
        // SAFETY: CakeOperationRegistry parsed input with this operation's schema.
        return api().rename((input as { title: string }).title);
      },
    },
    {
      command: "sessions.list",
      requires: "invokeAppControl",
      topic: "sessions",
      summary: "List non-resolved sessions and project identity",
      guidance: [
        ...sessionListGuidance,
        "Use sessions.list-family when only the calling Project Session's family is needed.",
      ],
      inputSchema: AgentSessionListInput,
      examples: [{}, { input: { projection: "workflow" } }, { input: { projectPath: "/project" } }],
      result: sessionListResult,
      execute: invokeAppControl("sessions.list"),
    },
    {
      command: "sessions.open",
      requires: "invokeAppControl",
      ...sessionNavigationHelp,
      inputSchema: SessionNavigationInput,
      execute: invokeAppControl("sessions.open"),
    },
    {
      command: "sessions.attach",
      requires: "invokeAppControl",
      ...windowControlDefinitions["sessions.attach"].discovery,
      inputSchema: windowControlDefinitions["sessions.attach"].args,
      result:
        "The attached Cake sessionId, its workspacePath, attached (false when the ID was already attached) and opened.",
      execute: invokeAppControl("sessions.attach"),
    },
    {
      command: "sessions.review",
      requires: "invokeAppControl",
      ...sessionReviewHelp,
      inputSchema: SessionReviewInput,
      execute: invokeAppControl("sessions.review"),
    },
    {
      command: "sessions.cake",
      requires: "invokeAppControl",
      topic: "sessions",
      summary: "Call target's scoped Cake capability",
      inputSchema: Schema.Struct({
        sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
        command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
        input: Schema.optionalKey(jsonObjectSchema),
      }),
      guidance: [
        "Use command: help for topics, a topic for operation summaries, or <operation>.help directly for an exact input contract. Invoke with operation arguments in input; <operation>.output-schema opts into the full result schema.",
        "Singular session.* and context.* operations act on the target, not the caller.",
      ],
      examples: [{ input: { sessionId: "target-session-id", command: "help" } }],
      result: "The parent-scoped Cake operation's result or protocol.",
      execute: invokeAppControl("sessions.cake"),
    },
    ...(["history", "compactions", "tree", "context", "usage", "commands"] as const).map(
      (kind): CakeOperationDefinition => ({
        command: `sessions.${kind}`,
        requires: "invokeAppControl",
        topic: "sessions",
        summary:
          kind === "history"
            ? "Read or search authoritative session history with combined text, type, role, tool, time and branch filters."
            : kind === "compactions"
              ? "Inspect model compactions and tool prunes across all branches; active identifies current-branch entries."
              : kind === "tree"
                ? "Inspect paginated session-tree entries and branch relationships."
                : kind === "commands"
                  ? "List available slash commands and their queueability."
                  : `Inspect the target session's ${kind}.`,
        guidance: [
          "Supply the target Project Session ID.",
          "History defaults to the active branch; compactions and tree default to all branches. leafId selects an exact branch; it cannot be combined with branch: all.",
          "Filters combine with AND before pagination. Entries are chronological; nextOffset continues the result. truncated indicates clipped evidence.",
        ],
        inputSchema:
          kind === "history" || kind === "compactions" || kind === "tree"
            ? Schema.Struct({
                sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
                ...SessionHistoryQuery.fields,
              })
            : Schema.Struct({
                sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
              }),
        examples: [{ input: { sessionId: "target-session-id" } }],
        result: "A bounded authoritative session query result.",
        execute: invokeAppControl(`sessions.${kind}`),
      }),
    ),
    {
      command: "sessions.queue-command",
      requires: "invokeAppControl",
      topic: "sessions",
      summary: "Queue command between responses",
      inputSchema: Schema.Struct({
        sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
        ...QueuedSessionCommand.fields,
      }),
      guidance: [
        "Inspect sessions.commands for queueable commands. /compact generates a model summary and accepts instructions; /toolprune makes no model call, takes no arguments and uses the latest completed assistant response when executed.",
        "Commands preserve follow-up queue order. Inspect, reorder or cancel through sessions.pending, sessions.reorder and sessions.cancel-queued. Commands cannot be steered.",
        "Acceptance is not completion. Pending commands live only for the runtime's lifetime.",
      ],
      examples: [{ input: { sessionId: "target-session-id", command: "/toolprune" } }],
      result: "A queued receipt with a stable itemId.",
      execute: invokeAppControl("sessions.queue-command"),
    },
    {
      command: "sessions.info",
      requires: "invokeAppControl",
      topic: "sessions",
      summary: "Inspect target metadata",
      guidance: [
        "Metadata only: no transcript, first input, attachment content, or report summary. Use explicit scoped history/messages/attachments operations for content.",
      ],
      inputSchema: Schema.Struct({
        sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
      }),
      examples: [{ input: { sessionId: "target-session-id" } }],
      result:
        "Compact identity/deepLink, workspace, effective resolved lifecycle and separate execution outcome/activity. No transcript/runtime inspection.",
      execute: invokeAppControl("sessions.info"),
    },
    {
      command: "sessions.pending",
      requires: "pendingMessages",
      topic: "sessions",
      summary: "List queued input metadata",
      guidance: [
        "Items have stable process-lifetime itemIds and projected partIds for cancel-queued, steer-queued, and send-now. position is one-based within the named lane.",
        "Returns short labels, not full message text. Filter with query, page with offset/limit, and read one item with sessions.pending-info.",
        "The steering lane redirects an active turn at Pi's next steering boundary; follow-up starts after the active turn settles.",
      ],
      inputSchema: AgentPendingListInput,
      examples: [{ input: { sessionId: "target-session-id" } }],
      result:
        "A bounded page of item/part IDs, lanes, positions, states and short labels, with nextOffset.",
      execute: async (input, context) => {
        const parsed = Schema.decodeUnknownSync(AgentPendingListInput)(input);
        return agentPendingPage(
          await api().pendingMessages(parsed.sessionId, context.signal),
          parsed,
        );
      },
    },
    {
      command: "sessions.pending-info",
      requires: "pendingMessages",
      topic: "sessions",
      summary: "Read queued input",
      inputSchema: AgentPendingReadInput,
      examples: [],
      result:
        "Queue identity/label and text (4000 characters by default, max 20000), totalChars and nextOffset.",
      execute: async (input, context) => {
        const parsed = Schema.decodeUnknownSync(AgentPendingReadInput)(input);
        return agentPendingRead(
          await api().pendingMessages(parsed.sessionId, context.signal),
          parsed,
        );
      },
    },
    {
      command: "sessions.reorder",
      requires: "reorderPendingMessage",
      topic: "sessions",
      summary: "Reorder within queue lane (one-based)",
      guidance: [
        "Call sessions.pending first and pass its itemId. Positions are one-based and interpreted within the item's existing lane after removing it.",
        "Reordering never changes delivery semantics. Use the separate steering capability when an item should redirect active work.",
        "User and agent-sent inputs share the same ordering policy. Either can be moved within steering or follow-up; sender identity never sets priority.",
      ],
      inputSchema: Schema.Struct({
        sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
        ...PiPendingMessageReorder.fields,
      }),
      examples: [
        {
          input: {
            sessionId: "target-session-id",
            itemId: "00000000-0000-4000-8000-000000000000",
            position: 1,
          },
        },
      ],
      result:
        "The first bounded page of updated queue identities/labels with authoritative lane positions.",
      execute: async (input, context) => {
        // SAFETY: CakeOperationRegistry decoded input with this operation's schema.
        const { sessionId, ...reorder } = input as {
          sessionId: string;
          itemId: string;
          position: number;
        };
        return agentPendingPage(
          await api().reorderPendingMessage(sessionId, reorder, context.signal),
          {},
        );
      },
    },
    {
      command: "sessions.update-queued",
      requires: "invokeAppControl",
      topic: "sessions",
      summary: "Edit queued user text; do not send",
      guidance: [
        "Read pending inputs first. Edit partId's user text only; preserve attachments/lane/identity. Commands/agent messages cannot be edited.",
      ],
      inputSchema: Schema.Struct({
        sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
        partId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
        text: Schema.String,
      }),
      examples: [],
      result: "Remaining steering/follow-up counts; read sessions.pending for the updated partId.",
      execute: invokeAppControl("sessions.update-queued"),
    },
    ...(["sessions.cancel-queued", "sessions.steer-queued", "sessions.send-now"] as const).map(
      (command): CakeOperationDefinition => ({
        command,
        requires: "invokeAppControl",
        topic: "sessions",
        summary:
          command === "sessions.cancel-queued"
            ? "Cancel one queued input in a targeted Project Session."
            : command === "sessions.steer-queued"
              ? "Append one queued follow-up input to the steering lane, preserving existing steering order."
              : "Stop the active turn and send one queued input now; preserve the remaining queue.",
        guidance: [
          "Call sessions.pending first and pass the item's partId (not its itemId).",
          "These operations apply equally to user and agent-sent messages. Cancellation removes only the selected message, including pending steering; send-now bypasses both lanes.",
          ...(command === "sessions.send-now" ? [sharedRunGuidance] : []),
        ],
        inputSchema:
          command === "sessions.send-now"
            ? Schema.Struct({ ...queuedTarget, ...confirmSharedRunField })
            : Schema.Struct(queuedTarget),
        examples: [{ input: { sessionId: "child-session-id", partId: "queued-follow-up-...-1" } }],
        result:
          "Remaining steering/follow-up counts; inspect sessions.pending for item identities.",
        execute: invokeAppControl(command),
      }),
    ),
    {
      command: "sessions.clear-queue",
      requires: "invokeAppControl",
      topic: "sessions",
      summary: "Clear queued inputs",
      inputSchema: Schema.Struct({
        sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
      }),
      examples: [{ input: { sessionId: "child-session-id" } }],
      result: "Counts of cleared steering and follow-up inputs, without their contents.",
      execute: invokeAppControl("sessions.clear-queue"),
    },
    {
      command: "sessions.abort",
      requires: "invokeAppControl",
      topic: "sessions",
      summary: "Stop active turn",
      guidance: [
        "Use this to stop a running child, Project Session or native Side Chat without resolving or deleting it; the conversation remains available for later messages.",
        sharedRunGuidance,
      ],
      inputSchema: AgentSessionAbortInput,
      examples: [{ input: { sessionId: "target-session-id" } }],
      result: "A confirmed stopping status, or an error when the target is not running.",
      execute: invokeAppControl("sessions.abort"),
    },
    {
      command: "sessions.rename",
      requires: "invokeAppControl",
      topic: "sessions",
      summary: "Rename target",
      guidance: [
        "Use session.rename for the calling session. Use sessions.rename with a sessionId from sessions.list or a child creation result to rename any other Project Session, whether idle or running.",
      ],
      inputSchema: Schema.Struct({
        sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
        title: Schema.Trim.pipe(
          Schema.check(Schema.isMinLength(1), Schema.isMaxLength(SESSION_TITLE_MAX_LENGTH)),
        ),
      }),
      examples: [{ input: { sessionId: "target-session-id", title: "Storage implementation" } }],
      result: "The target session identity and its committed title.",
      execute: invokeAppControl("sessions.rename"),
    },
    {
      command: "sessions.set-labels",
      requires: "invokeAppControl",
      topic: "sessions",
      summary: "Replace labels; first is primary",
      guidance: [
        "Call session-labels.list to discover label IDs available to the target session.",
        "Pass an empty labelIds array to clear all labels.",
      ],
      inputSchema: Schema.Struct({
        sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
        labelIds: Schema.Array(Schema.String.check(Schema.isUUID(4))).check(
          Schema.isMaxLength(100),
          Schema.isUnique(),
        ),
      }),
      examples: [
        {
          input: {
            sessionId: "target-session-id",
            labelIds: ["00000000-0000-4000-8000-000000000001"],
          },
        },
        {
          input: { sessionId: "target-session-id", labelIds: [] },
          description: "Clear all labels.",
        },
      ],
      result: "The target session and its committed ordered labels.",
      execute: invokeAppControl("sessions.set-labels"),
    },
    {
      ...sessionPurposeSetDefinition,
      examples: [...sessionPurposeSetDefinition.examples],
      guidance: [...sessionPurposeSetDefinition.guidance],
      requires: "invokeAppControl",
      inputSchema: SessionPurposeSetInput,
      outputSchema: SessionPurposeOutput,
      execute: invokeAppControl("sessions.set-purpose"),
    },
    {
      command: "session.usage",
      topic: "sessions",
      summary: "Read provider usage/cost",
      guidance: ["Usage is advisory and is not a hard spending-limit mechanism."],
      inputSchema: empty,
      examples: [{}],
      result: "Normalized token counts, reported cost in USD, and honest pricing coverage.",
      execute: async () => api().usage(),
    },
    {
      command: "session.set-model",
      topic: "sessions",
      summary: "Set conversation model",
      guidance: [
        "Singular session.* operations always target the calling session and never accept a sessionId.",
      ],
      inputSchema: Schema.Struct({ model: CakeModelSelection }),
      examples: [
        {
          input: { model: "Sol" },
          description: "Select a configured preset by name.",
        },
      ],
      result: "The committed provider, model ID, thinking level, and Fast mode setting.",
      execute: (input) => {
        // SAFETY: CakeOperationRegistry parsed input with this operation's schema.
        return api().setModel((input as { model: CakeModelSelection }).model);
      },
    },
    {
      command: "context.status",
      topic: "context",
      summary: "Inspect context usage",
      inputSchema: empty,
      examples: [{}],
      result:
        "tokens, limit, remaining, utilization, and measurement; unavailable estimates remain null rather than appearing as zero.",
      execute: async () => api().contextStatus(),
    },
    {
      command: "context.compact",
      topic: "context",
      summary: "Summarize caller context with a model",
      inputSchema: Schema.Struct({
        instructions: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(262_144))),
      }),
      examples: [
        {
          input: { instructions: "Preserve implementation decisions and pending verification." },
        },
      ],
      result: "A completed compaction status.",
      limitations: ["Cake does not create a separate summary or transcript representation."],
      execute: (input) => {
        // SAFETY: CakeOperationRegistry parsed input with this operation's schema.
        return api().compact((input as { instructions?: string }).instructions);
      },
    },
  ];
}
