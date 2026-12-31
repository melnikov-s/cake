import {
  createSessionReadOperations,
  createSessionHandoffOperation,
} from "../domain/conversations/session-read-operations";
import {
  createMessageOperations,
  createShowResultOperation,
  createNoResultOperation,
} from "../domain/conversations/cake-message-operations";
import { createAutomationOperations } from "../domain/automations/cake-automation-operations";
import { createAttachmentReferenceOperations } from "../domain/conversations/cake-attachment-operations";
import type {
  CakeModelSelection,
  CakeModelLaunch,
  ExplicitCakeModelSelection,
} from "../contracts/model-presets/cake-model-selection";
import type { CakeArtifactOperationOptions } from "../contracts/artifacts/artifact-agent-control";
import { createCakeThemeOperations } from "../domain/application/cake-theme-operations";
import { createCakeSettingsOperations } from "../domain/application/cake-settings-operations";
import { createCakeWidgetPackageOperations } from "../domain/application/cake-widget-package-operations";
import { createSessionApplicationOperations } from "../domain/application/cake-session-application-operations";
import { createAgentProjectSettingsOperations } from "../domain/projects/cake-project-settings-operations";
import { createConversationOperations } from "../domain/conversations/cake-conversation-operations";
import { createSessionFamilyOperations } from "../domain/session-families/cake-session-family-operations";
import { createScheduledMessageOperations } from "../domain/scheduled-messages/cake-scheduled-message-operations";
import {
  createCakeChatWorktreeOperations,
  createSessionWorktreeOperations,
} from "../domain/worktrees/cake-session-worktree-operations";
import { Schema } from "effect";
import type {
  ProjectCakeOperations,
  CoordinatorCakeOperations,
} from "../contracts/agent/cake-operation-api";
import type { CakeOperationDefinition } from "../contracts/agent/cake-operation";
import type { CakeOperationOptions } from "../contracts/agent/cake-operation-options";
import {
  artifactRecordSchema,
  type CakeArtifactV1,
} from "../contracts/artifacts/artifact-contract";
import { createProjectSessionOperations } from "../domain/project-sessions/cake-session-operations";
import { createGlobalControlOperations } from "../domain/application/cake-global-control-operations";
import { createAgentControlOperations } from "../domain/subagents/cake-subagent-operations";
import {
  createEphemeralInstructionOperations,
  ephemeralInstructionCommands,
} from "../domain/cake-chats/ephemeral-instruction-operations";
import {
  createChatMemoryOperations,
  createMemoryReadOperations,
  createSessionMemoryOperations,
  withFiledWork,
  withRememberedMessages,
} from "../domain/cake-chats/cake-chat-memory-operations";
import { createCoordinatorOperations } from "../domain/cake-chats/cake-coordinator-operations";
import { withChatContextLimit } from "../domain/cake-chats/cake-chat-context-limit-setting";
import {
  createProjectTodoOperations,
  createProjectTodoReadOperations,
  createProjectTodoRecommendationOperation,
} from "../domain/projects/project-todo-operations";
import { createProjectChatInstructionOperations } from "../domain/projects/project-chat-instruction-operations";
import { createCakeChatInstructionOperations } from "../domain/cake-chats/cake-chat-instruction-operations";
import { createCakeChatProjectOperations } from "../domain/projects/cake-chat-project-operations";
import { createCakeArtifactOperations } from "../domain/artifacts/cake-artifact-operations";
import { createGlobalArtifactOperations } from "../domain/artifacts/cake-global-artifact-operations";
import { jsonObjectSchema } from "../contracts/serialization/json-contract";
import { createCakeBrowserOperations } from "../domain/browser/cake-browser-operations";
import { createCakeInterviewOperations } from "../domain/interviews/cake-interview-operations";
import { createMessageBoardOperations } from "../domain/artifacts/cake-message-board-operations";
import { createCakeModelOperations } from "../domain/model-presets/cake-model-operations";
import { createPlanUsageOperations } from "../domain/model-preferences/cake-plan-usage-operations";
import { createTokenUsageOperations } from "../domain/model-preferences/cake-token-usage-operations";
import { createCakeNonChatModelOperations } from "../domain/model-preferences/cake-non-chat-model-operations";
import { createImageOperations } from "../domain/images/cake-image-operations";
import { createWidgetAttachmentOperations } from "../domain/widgets/cake-widget-attachment-operations";
import { createCakeMergeQueueOperations } from "../domain/worktrees/cake-merge-queue-operations";
import { createCakeWorktreeOperations } from "../domain/worktrees/cake-worktree-operations";
import { createCakeVscodeOperations } from "../domain/editor/cake-vscode-operations";

/** Runs widget builds by a model that the caller names. */
const chosenModel = (
  { agentControl }: CakeOperationOptions,
  sessionId: () => string | undefined,
  resolveModel: (
    selection: CakeModelSelection,
    launch: CakeModelLaunch,
  ) => ExplicitCakeModelSelection,
): CakeArtifactOperationOptions["chosenModel"] =>
  agentControl?.buildWidget && {
    resolve: (selection) => resolveModel(selection, "session"),
    build(request, { signal, toolCallId }) {
      const parentSessionId = sessionId();
      if (!parentSessionId) throw new Error("The Cake session is not ready");
      return agentControl.buildWidget!(request, parentSessionId, signal, `tool-${toolCallId}`);
    },
  };

export function projectCakeOperations(options: CakeOperationOptions): ProjectCakeOperations {
  return (bridge) => {
    // Capture a lazy resolver: the SDK loads extensions before the session API is ready.
    const resolveApiModel = (selection: CakeModelSelection | undefined, launch?: CakeModelLaunch) =>
      bridge.api().resolveModelSelection(selection, launch);
    const persistArtifact =
      options.persistArtifact ??
      (async (artifact: CakeArtifactV1) =>
        Schema.decodeUnknownSync(artifactRecordSchema)({
          artifact,
          workspacePath: options.cwd,
          digest: "0".repeat(64),
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }));
    const readOnlyAuxiliary =
      Boolean(options.auxiliary) &&
      !(options.tools ?? []).some((tool) => tool === "bash" || tool === "edit" || tool === "write");
    const control = options.currentSessionControl;
    const capabilities = {
      ...control,
      setResolved: control?.canResolve?.() === false ? undefined : control?.setResolved,
    };
    const projectReads = options.projectReads
      ? [
          ...createProjectTodoReadOperations(options.projectReads.todos),
          ...(options.projectReads.memory
            ? createMemoryReadOperations(options.projectReads.memory)
            : []),
        ]
      : [];
    const definitions = [
      ...(options.sessionMemory && !options.auxiliary
        ? createSessionMemoryOperations(options.sessionMemory)
        : []),
      ...(options.projectTodos ? createProjectTodoOperations(options.projectTodos) : []),
      ...projectReads,
      ...(options.messageReferenceControl
        ? createMessageOperations(options.messageReferenceControl)
        : []),
      ...(options.sessionReadControl
        ? createSessionReadOperations(options.sessionReadControl)
        : []),
      ...(options.attachmentReferenceControl
        ? createAttachmentReferenceOperations(options.attachmentReferenceControl)
        : []),
      ...(!options.auxiliary && options.tools === undefined
        ? createCakeSettingsOperations((command, input, signal) =>
            bridge.api().invokeAppControl(command, input, signal),
          )
        : []),
      ...(!options.auxiliary && options.tools === undefined
        ? createCakeWidgetPackageOperations((command, input, signal) =>
            bridge.api().invokeAppControl(command, input, signal),
          )
        : []),
      ...(!options.auxiliary && options.tools === undefined
        ? createCakeThemeOperations((command, input, signal) =>
            bridge.api().invokeAppControl(command, input, signal),
          )
        : []),
      ...createProjectSessionOperations(bridge.api),
      ...createSessionApplicationOperations(bridge.api),
      ...createAgentProjectSettingsOperations(bridge.api),
      ...(options.projectChatInstructions
        ? createProjectChatInstructionOperations(options.projectChatInstructions)
        : []),
      ...createConversationOperations(bridge.api),
      ...createSessionFamilyOperations(bridge.api),
      ...createScheduledMessageOperations(bridge.api),
      ...createAutomationOperations(
        options.automationControl ??
          ((command, input, signal) => bridge.api().invokeAppControl(command, input, signal)),
        options.automationControl !== undefined,
        options.automationControl === undefined,
      ),
      ...createSessionWorktreeOperations(bridge.api),
      ...(!options.auxiliary &&
      options.tools === undefined &&
      options.nonChatModelPreferences &&
      bridge.getAvailableOfType
        ? createCakeNonChatModelOperations(options.nonChatModelPreferences, {
            getAvailableOfType: bridge.getAvailableOfType,
          })
        : []),
      ...(options.modelPresets
        ? createCakeModelOperations(options.modelPresets, options.integrationModels)
        : []),
      ...(options.planUsage ? createPlanUsageOperations(options.planUsage) : []),
      ...(options.tokenUsage ? createTokenUsageOperations(options.tokenUsage) : []),
      ...(options.generateImage ? createImageOperations(options.generateImage) : []),
      ...(!options.auxiliary && options.tools === undefined
        ? createWidgetAttachmentOperations((command, input, signal) =>
            bridge.api().invokeAppControl(command, input, signal),
          )
        : []),
      ...(!options.auxiliary && options.tools === undefined
        ? createGlobalArtifactOperations((command, input, signal) =>
            bridge
              .api()
              .invokeAppControl(command, Schema.decodeUnknownSync(jsonObjectSchema)(input), signal),
          )
        : []),
      ...createCakeArtifactOperations(bridge.host, {
        ...options,
        persistArtifact,
        resolveWidgetTemplate: bridge.resolveWidgetTemplate,
        chosenModel: chosenModel(options, bridge.sessionId, resolveApiModel),
      }),
      ...(options.messageBoardControl
        ? createMessageBoardOperations(options.messageBoardControl)
        : []),
      ...interviewOperations(options, bridge),
      ...(options.vscodeControl ? createCakeVscodeOperations(options.vscodeControl) : []),
      ...(options.browserControl ? createCakeBrowserOperations(options.browserControl) : []),
      ...(options.worktreeLandingControl
        ? createCakeWorktreeOperations(options.worktreeLandingControl)
        : []),
      ...(options.mergeQueueControl
        ? createCakeMergeQueueOperations(options.mergeQueueControl)
        : []),
      ...(options.agentControl
        ? createAgentControlOperations(options.agentControl, bridge.sessionId, resolveApiModel)
        : []),
    ].filter(
      (definition) =>
        (definition.requires === undefined || capabilities[definition.requires] !== undefined) &&
        (!options.allowedCakeOperations ||
          projectReads.includes(definition) ||
          options.allowedCakeOperations.includes(definition.command)) &&
        (definition.command !== "interview.open" ||
          !options.auxiliary ||
          options.allowBlockingUserInput === true) &&
        (!readOnlyAuxiliary ||
          projectReads.includes(definition) ||
          (options.projectTodos !== undefined && definition.topic === "todos") ||
          (options.allowBlockingUserInput === true && definition.command === "interview.open") ||
          [
            "session.info",
            "session.usage",
            "context.status",
            "attachments.list",
            "attachments.read",
            "messages.list",
            "messages.read",
            "sessions.read",
            "sessions.handoffs",
          ].includes(definition.command)),
    );
    // An explicitly granted parent control gateway retains its separate authority.
    return [
      ...definitions,
      ...(options.sessionControl
        ? createGlobalControlOperations(options.sessionControl, resolveApiModel)
        : []),
    ];
  };
}

const interviewOperations = (
  options: CakeOperationOptions,
  bridge: Pick<Parameters<CoordinatorCakeOperations>[0], "host" | "publishSnapshot">,
) =>
  bridge.host
    ? createCakeInterviewOperations(bridge.host, {
        requestInterview: options.requestInterview
          ? async (record, signal) => {
              // Publish Pi-owned interview metadata before requesting the answer.
              await bridge.publishSnapshot?.();
              return options.requestInterview?.(record, signal);
            }
          : async () => undefined,
      })
    : [];

/** What an agent needs to say where a to-do stands, and to close it. Closing can be undone. */
const allowedInDiscussion = new Set([
  "sessions.resolve",
  "todos.update",
  "todos.read",
  "messages.read",
  "memory.read",
  "memory.search",
  "memory.query",
  "memory.recall",
  "memory.discussed",
  "memory.health",
  "memory.outline",
  "memory.related",
  "sessions.read",
  "sessions.handoffs",
  ...ephemeralInstructionCommands,
]);
const refusable = (
  operation: CakeOperationDefinition,
  refusal: () => Promise<string | undefined>,
): CakeOperationDefinition =>
  allowedInDiscussion.has(operation.command)
    ? operation
    : {
        ...operation,
        async execute(input, context) {
          const reason = await refusal();
          if (reason) throw new Error(reason);
          return operation.execute(input, context);
        },
      };

export function coordinatorCakeOperations(
  options: CakeOperationOptions,
): CoordinatorCakeOperations {
  const control = options.globalControl;
  if (!control) throw new Error("The coordinator control is unavailable");
  const { chatMemory, chatSource } = options;
  return (bridge, access) => {
    const definitions = [
      ...withChatContextLimit(
        createGlobalControlOperations(control, bridge.resolveModel),
        bridge.contextStatus,
      ),
      ...(options.messageReferenceControl
        ? createMessageOperations(options.messageReferenceControl)
        : []),
      ...(chatMemory
        ? [createShowResultOperation(chatMemory), createNoResultOperation(chatMemory)]
        : []),
      ...(options.sessionReadControl
        ? createSessionReadOperations(options.sessionReadControl)
        : []),
      ...(options.attachmentReferenceControl
        ? createAttachmentReferenceOperations(options.attachmentReferenceControl)
        : []),
      ...createCakeModelOperations(
        options.modelPresets ?? (() => ({ presets: [] })),
        options.integrationModels,
      ),
      ...(options.planUsage ? createPlanUsageOperations(options.planUsage) : []),
      ...(options.tokenUsage ? createTokenUsageOperations(options.tokenUsage) : []),
      ...(options.generateImage ? createImageOperations(options.generateImage) : []),
      ...(options.agentControl
        ? createAgentControlOperations(
            options.agentControl,
            () => bridge.sessionId,
            bridge.resolveModel,
            true,
          )
        : []),
      ...createCoordinatorOperations(bridge),
      ...createWidgetAttachmentOperations((command, input, signal) =>
        control.invoke({ name: command, arguments: input }, signal),
      ),
      ...createGlobalArtifactOperations((command, input, signal) =>
        control.invoke(
          { name: command, arguments: Schema.decodeUnknownSync(jsonObjectSchema)(input) },
          signal,
        ),
      ),
      ...createCakeArtifactOperations(bridge.host, {
        ...options,
        // The chat's sessions come and go, and their prompt is fixed when they start.
        widgetsFromBriefOnly: true,
        chosenModel: chosenModel(options, () => bridge.sessionId, bridge.resolveModel),
        hasLinkedArtifacts: undefined,
        resolveWidgetTemplate: bridge.resolveWidgetTemplate,
        persistArtifact:
          options.persistArtifact ??
          (async () => {
            throw new Error("Artifact publication is unavailable in Cake Chat");
          }),
      }),
      ...(options.browserControl ? createCakeBrowserOperations(options.browserControl) : []),
      ...(options.vscodeControl ? createCakeVscodeOperations(options.vscodeControl) : []),
      ...(options.cakeChatInstructions
        ? createCakeChatInstructionOperations(options.cakeChatInstructions)
        : []),
      ...(options.projectChatInstructions
        ? createProjectChatInstructionOperations(options.projectChatInstructions)
        : []),
      ...(options.projectTodos ? createProjectTodoOperations(options.projectTodos) : []),
      ...(!access?.fullControl && options.handoffSession
        ? [createSessionHandoffOperation(options.handoffSession, bridge.resolveModel)]
        : []),
      ...(!access?.fullControl && options.recommendProjectTodo
        ? [createProjectTodoRecommendationOperation(options.recommendProjectTodo)]
        : []),
      ...(chatMemory ? createChatMemoryOperations(chatMemory) : []),
      ...(options.ephemeralInstructions
        ? createEphemeralInstructionOperations(options.ephemeralInstructions)
        : []),
      ...(options.cakeChatWorktrees
        ? createCakeChatWorktreeOperations(options.cakeChatWorktrees)
        : []),
      ...(options.mergeQueueControl
        ? createCakeMergeQueueOperations(options.mergeQueueControl)
        : []),
      ...(options.cakeChatProjects
        ? createCakeChatProjectOperations(options.cakeChatProjects)
        : []),
    ].filter(
      (operation) =>
        access?.fullControl === true ||
        !options.allowedCakeOperations ||
        options.allowedCakeOperations.includes(operation.command),
    );
    const offered = [
      ...(chatMemory
        ? withRememberedMessages(withFiledWork(definitions, chatMemory), chatMemory, options)
        : definitions),
      ...(options.allowBlockingUserInput ? interviewOperations(options, bridge) : []),
    ];
    return chatSource && !access?.fullControl
      ? offered.map((operation) => refusable(operation, chatSource.refusal))
      : offered;
  };
}
