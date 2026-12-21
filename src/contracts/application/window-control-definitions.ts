import { toDraft07JsonSchema } from "../serialization/json-contract";
import {
  SessionPurpose,
  sessionPurposeCreationGuidance,
} from "../project-sessions/session-purpose";
import { LandingHold } from "../project-sessions/session-reporting";
import { AgentContextFork } from "../cake-chats/agent-context-fork";
import { themeOperationDefinitions } from "../themes/theme-operations";
import { PresetContext } from "../model-presets/preset-context";
import { ResultDelivery, resultDeliveryGuidance } from "../conversations/result-delivery";
import { Effect, Schema } from "effect";
import { WorkspaceNavigatorInput } from "./workspace-navigator-mode";
import { CakeControlTool } from "../cake-chats/cake-chat-data";
import { AgentSessionAbortInput } from "./backend-agent-control";
import { backendAgentTools } from "./backend-agent-tools";
import {
  agentSettingsTool,
  backendAgentSettingsTools,
  isBackendAgentSetting,
} from "./agent-settings-tools";
import { agentSettingsOperations } from "./agent-settings-schema";
import {
  CakeSettingsGetInput,
  CakeSettingsUpdateInput,
  windowSettingsGetHelp,
  windowSettingsUpdateHelp,
} from "./cake-settings-schema";
import { QueuedSessionCommand } from "../conversations/session-query-data";
import { SESSION_TITLE_MAX_LENGTH, thinkingLevelSchema } from "../conversations/session-contract";
import { messageRefsSchema } from "../conversations/message-reference";
import { inputRefsSchema } from "../conversations/task-input";
import { promptFilesSchema, promptFilesGuidance } from "../conversations/prompt-files";
import { CakeModelSelection } from "../model-presets/cake-model-selection";
import { SessionNavigationInput, sessionNavigationHelp } from "./session-navigation";
import { SessionReviewInput, sessionReviewHelp } from "./session-review";
import { PROJECT_TODO_AUTO_COMPLETION_RULE } from "../projects/project-todos";
import {
  AgentPendingListInput,
  AgentPendingReadInput,
} from "../conversations/agent-pending-messages";

const bounded = (min: number, max: number) =>
  Schema.String.check(Schema.isMinLength(min), Schema.isMaxLength(max));
const trimmed = (min: number, max: number) =>
  Schema.Trim.check(Schema.isMinLength(min), Schema.isMaxLength(max));
const sessionIdTargetSchema = Schema.Struct({ sessionId: bounded(1, 256) });
const emptyArgumentsSchema = Schema.Struct({});

const createSessionArgs = Schema.Struct({
  landingHold: Schema.optionalKey(LandingHold),
  purpose: Schema.optionalKey(SessionPurpose),
  todoId: Schema.optionalKey(Schema.String.check(Schema.isUUID(4))),
  promptFiles: Schema.optionalKey(promptFilesSchema),
  messageRefs: Schema.optionalKey(messageRefsSchema),
  inputRefs: Schema.optionalKey(inputRefsSchema),
  workspacePath: bounded(1, 4096),
  name: trimmed(1, 500),
  initialPrompt: trimmed(1, 100000),
  model: Schema.optionalKey(
    Schema.Struct({
      preset: Schema.optionalKey(PresetContext),
      provider: trimmed(1, 256),
      modelId: trimmed(1, 512),
      thinkingLevel: thinkingLevelSchema.pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("off" as const)),
      ),
      fastMode: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    }),
  ),
  worktreeName: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/)),
  ),
  markdown: Schema.optionalKey(Schema.Boolean),
  resultDelivery: Schema.optionalKey(ResultDelivery),
});
const attachSessionArgs = Schema.Struct({
  workspacePath: bounded(1, 4096),
  integration: trimmed(1, 128),
  nativeRef: trimmed(1, 4096),
});
const createDraftSessionArgs = Schema.Struct({
  workspacePath: bounded(1, 4096),
  name: trimmed(1, 500),
  initialPrompt: trimmed(1, 100000),
  model: Schema.optionalKey(
    Schema.Struct({
      preset: Schema.optionalKey(PresetContext),
      provider: trimmed(1, 256),
      modelId: trimmed(1, 512),
      thinkingLevel: thinkingLevelSchema.pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("off" as const)),
      ),
      fastMode: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    }),
  ),
});
/** Data-only window controls shared by chat runtime discovery and renderer execution. */
export const windowControlDefinitions = {
  ...themeOperationDefinitions,
  "settings.window.get": {
    command: "settings.window.get",
    args: CakeSettingsGetInput,
    scope: "global",
    discovery: windowSettingsGetHelp,
  },
  "settings.window.update": {
    command: "settings.window.update",
    args: CakeSettingsUpdateInput,
    scope: "global",
    discovery: windowSettingsUpdateHelp,
  },
  "app.state": {
    command: "app.state",
    args: emptyArgumentsSchema,
    scope: "global",
    discovery: {
      topic: "app",
      summary: "Inspect window/view metadata",
    },
  },
  "app.user-selection": {
    command: "app.user-selection",
    args: emptyArgumentsSchema,
    scope: "global",
    discovery: {
      topic: "app",
      summary: "Read highlighted Cake text",
      result: "The currently selected text, or no text if nothing is highlighted in Cake.",
    },
  },
  "app.workspace": {
    command: "app.workspace",
    args: WorkspaceNavigatorInput,
    scope: "global",
    discovery: {
      topic: "app",
      summary: "Inspect/change Workspace pane",
    },
  },
  "app.home": {
    command: "app.home",
    args: emptyArgumentsSchema,
    scope: "global",
    discovery: {
      topic: "app",
      summary: "Go up one level",
      result:
        "Whether the immediate owner conversation was opened. Child → parent; root session → Project Chat; Project Chat → global Cake Chat. At global Cake Chat or with unavailable ownership, no-op.",
    },
  },
  "notifications.send": {
    command: "notifications.send",
    args: Schema.Struct({
      title: trimmed(1, 256),
      body: trimmed(1, 2000),
      level: Schema.Literals(["info", "success", "warning", "error"]).pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("info" as const)),
      ),
    }),
    scope: "global",
    discovery: {
      topic: "notifications",
      summary: "Send system notification",
    },
  },
  "sessions.queue-command": {
    command: "sessions.queue-command",
    args: Schema.Struct({
      ...sessionIdTargetSchema.fields,
      ...QueuedSessionCommand.fields,
    }),
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Queue command between responses",
      guidance: [
        "Inspect sessions.commands for queueable commands. /compact generates a model summary and accepts instructions; /toolprune makes no model call, takes no arguments and uses the latest completed assistant response when executed.",
        "Commands share the follow-up queue with messages and preserve its order. Use sessions.pending, sessions.reorder, or sessions.cancel-queued to inspect, reorder or cancel pending work.",
        "The receipt confirms acceptance, not completion. Commands cannot be steered into a running response. Pending commands are process-lifetime state, not durable scheduling.",
      ],
      examples: [
        {
          input: {
            sessionId: "parent-session-id",
            command: "/toolprune",
          },
        },
      ],
    },
  },
  "sessions.reorder": {
    command: "sessions.reorder",
    args: Schema.Struct({
      ...sessionIdTargetSchema.fields,
      itemId: Schema.String.check(Schema.isUUID(4)),
      position: Schema.Int.check(Schema.isGreaterThan(0)),
    }),
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Reorder within queue lane (one-based)",
    },
  },
  "sessions.pending": {
    command: "sessions.pending",
    args: AgentPendingListInput,
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "List queued input metadata",
    },
  },
  "sessions.pending-info": {
    command: "sessions.pending-info",
    args: AgentPendingReadInput,
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Read queued input",
    },
  },

  "sessions.update-queued": {
    command: "sessions.update-queued",
    args: Schema.Struct({
      ...sessionIdTargetSchema.fields,
      partId: bounded(1, 256),
      text: Schema.String,
    }),
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Edit queued user text; do not send",
    },
  },
  "sessions.cancel-queued": {
    command: "sessions.cancel-queued",
    args: Schema.Struct({
      ...sessionIdTargetSchema.fields,
      partId: bounded(1, 256),
    }),
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Cancel queued input",
    },
  },
  "sessions.steer-queued": {
    command: "sessions.steer-queued",
    args: Schema.Struct({
      ...sessionIdTargetSchema.fields,
      partId: bounded(1, 256),
    }),
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Move queued input to steering",
    },
  },
  "sessions.send-now": {
    command: "sessions.send-now",
    args: Schema.Struct({
      ...sessionIdTargetSchema.fields,
      partId: bounded(1, 256),
    }),
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Stop and send queued input",
    },
  },
  "sessions.clear-queue": {
    command: "sessions.clear-queue",
    args: sessionIdTargetSchema,
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Clear queued inputs",
    },
  },
  "sessions.fork": {
    command: "sessions.fork",
    args: AgentContextFork,
    scope: "global",
    discovery: {
      topic: "sessions",
      summary:
        "Launch an agent-owned context-forked subagent for read-only investigation in a Cake-managed worktree. Never creates a human Side Chat, thread, pane or tab; leaves the source unchanged.",
      guidance: [
        "For investigation/research with useful existing context where implementation is not yet clear. Never use sessions.fork for coding delegation: implementation/code changes default to sessions.create, a fresh independent Project Session. If code changes become needed, return findings for handoff to a fresh Project Session; never silently expand research into coding. No family children.",
        "Pass todoId to keep findings on the existing open outcome; carry it into sessions.create for implementation/review. Subagents support the outcome, never require Project Session resolution.",
        "workspacePath must be an authorized registered Project root; a Project Chat can use only its own project. worktreeName is required. entryId optionally selects an exchange; otherwise uses the latest completed reply before this tool call. If no settled reply exists, the operation fails rather than launching a fresh task.",
        "Fresh-context subagents require an explicit request; sessions.fork is an allowed context-inheriting subagent. Investigation with an explicitly requested different model uses a private subagent directly with that model, not sessions.fork or sessions.create as a research workaround. Investigation where existing context is not helpful may use a private subagent only when explicitly authorized; otherwise use the contextual fork for investigation.",
        "Inherits Pi's settled model context and the current model into a parent-owned Subagent Session with investigation-only tools, not the parent's Cake controls. initialPrompt supplies the read-only assignment and specifics from the current unfinished exchange, which is outside the settled boundary. Returns a public handleId/ref for subagents follow-up, result retrieval and close; ownership, history and result routing survive restart. If context-fork support is unavailable, fails visibly without a Side Chat fallback. Side Chats are exclusively human-created; fork means context inheritance, not a conversation role. Forward exact inputRefs/messageRefs when needed.",
        "Launch asynchronously/non-blocking with resultDelivery: notification by default, reply for owed answers/dependencies. Omit model overrides unless requested. Minimize cross-session chatter; completion is automatic.",
        resultDeliveryGuidance,
      ],
    },
  },
  "sessions.create": {
    command: "sessions.create",
    args: createSessionArgs,
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Launch independent Project Session",
      guidance: [
        sessionPurposeCreationGuidance,
        'Owning Project Chat only: set landingHold: "agent-review" with worktreeName for review you will manage before landing. Use reply or notification. Never use for a human decision or blocker. After review, sessions.release-review {sessionId}, then request fresh validation and readiness.',
        'Default for implementation/code changes ("do work"): create a fresh independent Project Session with its own scoped task and Cake-managed worktree, never sessions.fork or family children. workspacePath must be an authorized registered Project root; Project Chat targets only its own project. Pass worktreeName and a focused initialPrompt with meaningful context, constraints, relevant findings and acceptance checks; fresh sessions do not inherit conversation history.',
        "Investigation with useful existing context where implementation is not yet clear uses sessions.fork read-only. If code changes become needed, hand off findings here; do not silently expand research into coding. Fresh-context subagents require an explicit request; sessions.fork is an allowed context-inheriting subagent. Investigation with an explicitly requested different model uses a private subagent directly with that model, not sessions.create as a research workaround. Investigation where existing context is not helpful may use a private subagent only when explicitly authorized. Otherwise use the contextual fork for investigation.",
        "Pass todoId to attach to the existing outcome instead of creating a phase task; session-completed work reopens for the new wave, Human Done stays closed. Carry the same ID from investigation to implementation/review. Omit for normal new-task tracking.",
        "Launch asynchronously/non-blocking. Minimize cross-session chatter; completion is automatic.",
        "Omit model unless requested; configured default preset supplies complete settings, falling back to caller only if no default.",
        promptFilesGuidance,
        "Pass exact attachment IDs from input metadata or attachments.list in inputRefs to forward without reading. Use attachments.read only when you want to inspect the content yourself.",
        resultDeliveryGuidance,
        "Defaults to notification. Later unrelated local user turns never notify the creator.",
      ],
      examples: [
        {
          input: {
            workspacePath: "/path/to/project",
            name: "Authentication follow-up",
            initialPrompt:
              "Implement the scoped authentication changes with focused regression tests.",
            worktreeName: "authentication-follow-up",
            resultDelivery: "notification",
          },
          description: "Use the configured default model.",
        },
        {
          input: {
            workspacePath: "/path/to/project",
            name: "Authentication implementation",
            initialPrompt:
              "Implement the scoped authentication changes with focused regression tests.",
            worktreeName: "authentication-implementation",
            resultDelivery: "notification",
            model: "Sol",
          },
          description:
            "Only when the user asks for a specific model: select a configured preset by name.",
        },
      ],
    },
    discoveryArgs: Schema.Struct({
      ...createSessionArgs.fields,
      model: Schema.optionalKey(CakeModelSelection),
    }),
  },
  "sessions.attach": {
    command: "sessions.attach",
    args: attachSessionArgs,
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Attach and open an existing integration session by its external ID",
      guidance: [
        "Use when the user gives an existing session ID from an installed custom integration (not Pi). workspacePath must be a registered Project root. integration is the installed integration ID (settings.integrations.list); nativeRef is the external session ID, passed exactly.",
        "The integration validates the ID with a read-only history.inspect; nothing is sent to the session. Fails if the integration lacks history.inspect or does not know the ID.",
        "Attaching the same ID again returns the existing Cake session (attached: false) instead of a duplicate. Opens the session when agent navigation is enabled; otherwise offer the returned sessionId as a link.",
      ],
      examples: [
        {
          input: {
            workspacePath: "/path/to/project",
            integration: "example",
            nativeRef: "thread_0123456789",
          },
        },
      ],
    },
  },
  "sessions.create-draft": {
    command: "sessions.create-draft",
    args: createDraftSessionArgs,
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Save unstarted session draft",
      guidance: [
        "Omit model unless the user explicitly asks for a specific model. When omitted, the draft uses the configured default model preset's complete settings (provider, model, thinking level, and Fast mode; see models.list), not the calling Cake Chat's current model. Only when no default preset is configured does it use the calling Cake Chat's current settings.",
      ],
      examples: [
        {
          input: {
            workspacePath: "/path/to/project",
            name: "Authentication follow-up",
            initialPrompt: "Review the authentication flow and propose the next changes.",
          },
          description: "Use the configured default model.",
        },
        {
          input: {
            workspacePath: "/path/to/project",
            name: "Authentication review",
            initialPrompt: "Review the authentication flow.",
            model: "Sol",
          },
          description:
            "Only when the user asks for a specific model: select a configured preset by name.",
        },
      ],
    },
    discoveryArgs: Schema.Struct({
      ...createDraftSessionArgs.fields,
      model: Schema.optionalKey(CakeModelSelection),
    }),
  },
  "sessions.abort": {
    command: "sessions.abort",
    args: AgentSessionAbortInput,
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Stop active turn",
      guidance: [
        "Stop is stopped, not failed/needs-attention; owed result settles silently. Include a short reason.",
      ],
    },
  },
  "sessions.rename": {
    command: "sessions.rename",
    args: Schema.Struct({
      ...sessionIdTargetSchema.fields,
      title: trimmed(1, SESSION_TITLE_MAX_LENGTH),
    }),
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Rename target",
    },
  },
  "sessions.resolve": {
    command: "sessions.resolve",
    args: Schema.Struct({
      targets: Schema.Array(
        Schema.Struct({
          kind: Schema.Literal("project"),
          sessionId: bounded(1, 256),
        }),
      ).check(Schema.isMinLength(1), Schema.isMaxLength(10000)),
      resolved: Schema.Boolean,
    }),
    scope: "global",
    discovery: {
      topic: "sessions",
      summary: "Resolve/restore explicit targets",
      guidance: [
        `${PROJECT_TODO_AUTO_COMPLETION_RULE} Resolving all actual session associations completes linked to-dos in Project Chat and global Cake Chat lists. Source/report links do not block completion; source-only items stay open. Restore reopens session-linked Done, except Human Done. Human Mark done resolves required linked sessions first; agent to-do edits never resolve sessions.`,
      ],
    },
  },
  "sessions.open": {
    command: "sessions.open",
    args: SessionNavigationInput,
    scope: "global",
    discovery: sessionNavigationHelp,
  },
  "sessions.review": {
    command: "sessions.review",
    args: SessionReviewInput,
    scope: "global",
    discovery: sessionReviewHelp,
  },
} as const;

export function cakeChatControlTools(): CakeControlTool[] {
  return [
    ...backendAgentTools(),
    ...backendAgentSettingsTools(),
    // Device settings run in the Cake window showing the calling permanent chat.
    ...agentSettingsOperations
      .filter((definition) => !isBackendAgentSetting(definition.command))
      .map(agentSettingsTool),
    ...Object.values(windowControlDefinitions).map((definition) =>
      Schema.decodeUnknownSync(CakeControlTool)({
        examples: [],
        result: "A bounded authoritative Cake application result.",
        ...definition.discovery,
        command: definition.command,
        parameters: toDraft07JsonSchema(
          "discoveryArgs" in definition ? definition.discoveryArgs : definition.args,
        ),
      }),
    ),
  ];
}
