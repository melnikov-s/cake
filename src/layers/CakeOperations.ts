import { createMessageOperations } from "../domain/conversations/cake-message-operations";
import { createAutomationOperations } from "../domain/automations/cake-automation-operations";
import { createAttachmentReferenceOperations } from "../domain/conversations/cake-attachment-operations";
import type {
  CakeModelSelection,
  CakeModelLaunch,
} from "../contracts/model-presets/cake-model-selection";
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
import type { CakeOperationOptions } from "../contracts/agent/cake-operation-options";
import {
  createCakeSessionRuntime,
  type CakeSessionRuntimeOptions,
} from "../services/pi/runtime/cake-session-runtime";

import type { RequestInspection } from "../services/pi-durable/request-inspection";
import type { CakeSessionRuntimeSetup } from "../services/pi/CakeSessionRuntimes";
import {
  artifactRecordSchema,
  type CakeArtifactV1,
} from "../contracts/artifacts/artifact-contract";
import { createProjectSessionOperations } from "../domain/project-sessions/cake-session-operations";
import { createGlobalControlOperations } from "../domain/application/cake-global-control-operations";
import { createAgentControlOperations } from "../domain/subagents/cake-subagent-operations";
import { createCoordinatorOperations } from "../domain/cake-chats/cake-coordinator-operations";
import { withChatContextLimit } from "../domain/cake-chats/cake-chat-context-limit-setting";
import { createProjectCanvasOperations } from "../domain/project-canvas/project-canvas-operations";
import {
  createProjectTodoOperations,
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
import { createCakeNonChatModelOperations } from "../domain/model-preferences/cake-non-chat-model-operations";
import { createWidgetAttachmentOperations } from "../domain/widgets/cake-widget-attachment-operations";
import { createCakeWorktreeOperations } from "../domain/worktrees/cake-worktree-operations";
import { createCakeVscodeOperations } from "../domain/editor/cake-vscode-operations";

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
    const definitions = [
      ...(options.projectCanvas ? createProjectCanvasOperations(options.projectCanvas) : []),
      ...(options.projectTodos ? createProjectTodoOperations(options.projectTodos) : []),
      ...(options.messageReferenceControl
        ? createMessageOperations(options.messageReferenceControl)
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
      ...(!options.auxiliary && options.tools === undefined && options.nonChatModelPreferences
        ? createCakeNonChatModelOperations(options.nonChatModelPreferences, {
            getAvailableOfType: bridge.getAvailableOfType,
          })
        : []),
      ...(options.modelPresets ? createCakeModelOperations(options.modelPresets) : []),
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
      }),
      ...(options.messageBoardControl
        ? createMessageBoardOperations(options.messageBoardControl)
        : []),
      ...createCakeInterviewOperations(bridge.host, {
        requestInterview: options.requestInterview
          ? async (record, signal) => {
              // Publish Pi-owned interview metadata before requesting the answer.
              await bridge.publishSnapshot();
              return options.requestInterview?.(record, signal);
            }
          : async () => undefined,
      }),
      ...(options.vscodeControl ? createCakeVscodeOperations(options.vscodeControl) : []),
      ...(options.browserControl ? createCakeBrowserOperations(options.browserControl) : []),
      ...(options.worktreeLandingControl
        ? createCakeWorktreeOperations(options.worktreeLandingControl)
        : []),
      ...(options.agentControl
        ? createAgentControlOperations(options.agentControl, bridge.sessionId, resolveApiModel)
        : []),
    ].filter(
      (definition) =>
        (definition.requires === undefined || capabilities[definition.requires] !== undefined) &&
        (!options.allowedCakeOperations ||
          options.allowedCakeOperations.includes(definition.command)) &&
        (definition.command !== "interview.open" ||
          !options.auxiliary ||
          options.allowBlockingUserInput === true) &&
        (!readOnlyAuxiliary ||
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

export function coordinatorCakeOperations(
  options: CakeOperationOptions,
): CoordinatorCakeOperations {
  const control = options.globalControl;
  if (!control) throw new Error("The coordinator control is unavailable");
  return (bridge, access) => {
    return [
      ...withChatContextLimit(
        createGlobalControlOperations(control, bridge.resolveModel),
        bridge.contextStatus,
      ),
      ...(options.messageReferenceControl
        ? createMessageOperations(options.messageReferenceControl)
        : []),
      ...(options.attachmentReferenceControl
        ? createAttachmentReferenceOperations(options.attachmentReferenceControl)
        : []),
      ...createCakeModelOperations(options.modelPresets ?? (() => ({ presets: [] }))),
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
      ...createCakeArtifactOperations(undefined, {
        ...options,
        persistArtifact:
          options.persistArtifact ??
          (async () => {
            throw new Error("Artifact publication is unavailable in Cake Chat");
          }),
      }).filter(
        (operation) =>
          access?.fullControl === true ||
          [
            "html.present",
            "widgets.present",
            "widgets.instantiate",
            "artifacts.replace",
            "artifacts.state.replace",
            "artifacts.state.update",
            "artifacts.list",
            "artifacts.search",
            "artifacts.resolve-reference",
            "artifacts.history",
            "artifacts.link",
            "artifacts.present",
            "artifacts.state.read",
            "artifacts.selection.capture",
            "artifacts.source",
          ].includes(operation.command),
      ),
      ...(options.browserControl ? createCakeBrowserOperations(options.browserControl) : []),
      ...(options.vscodeControl ? createCakeVscodeOperations(options.vscodeControl) : []),
      ...(options.cakeChatInstructions
        ? createCakeChatInstructionOperations(options.cakeChatInstructions)
        : []),
      ...(options.projectChatInstructions
        ? createProjectChatInstructionOperations(options.projectChatInstructions)
        : []),
      ...(options.projectTodos ? createProjectTodoOperations(options.projectTodos) : []),
      ...(!access?.fullControl && options.recommendProjectTodo
        ? [createProjectTodoRecommendationOperation(options.recommendProjectTodo)]
        : []),
      ...(options.projectCanvas ? createProjectCanvasOperations(options.projectCanvas) : []),
      ...(options.cakeChatWorktrees
        ? createCakeChatWorktreeOperations(options.cakeChatWorktrees)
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
  };
}

export const createProjectSessionRuntime = (options: CakeSessionRuntimeSetup) =>
  createCakeSessionRuntime(configureCakeSessionRuntime(options));

export const createCoordinatorRuntime = async (
  options: CakeSessionRuntimeSetup,
  inspection?: RequestInspection,
) => {
  const { createDurableCakeChatRuntime } =
    await import("../services/pi-durable/durable-chat-runtime");
  return createDurableCakeChatRuntime(configureCakeSessionRuntime(options), inspection);
};

/** Consume feature controls at composition, never forward their bundle into Pi. */
export function configureCakeSessionRuntime(
  options: CakeSessionRuntimeSetup,
): CakeSessionRuntimeOptions {
  const {
    automationControl,
    projectTodos,
    recommendProjectTodo,
    projectCanvas,
    messageReferenceControl,
    attachmentReferenceControl,
    allowedCakeOperations,
    allowBlockingUserInput,
    requestInterview,
    modelPresets,
    nonChatModelPreferences,
    vscodeControl,
    browserControl,
    worktreeLandingControl,
    globalControl,
    cakeChatInstructions,
    projectChatInstructions,
    cakeChatWorktrees,
    cakeChatProjects,
    sessionControl,
    agentControl,
    generateInlineWidget,
    reviseInlineWidget,
    resolveArtifact,
    resolveArtifactForPresentation,
    hasLinkedArtifacts,
    listArtifactMetadata,
    historyArtifact,
    restoreArtifact,
    linkArtifact,
    unlinkArtifact,
    importArtifactFile,
    readArtifactState,
    replaceArtifactState,
    updateArtifactState,
    captureWidgetInstance,
    ...runtime
  } = options;
  const featureOptions: CakeOperationOptions = {
    automationControl,
    projectTodos,
    recommendProjectTodo,
    projectCanvas,
    messageReferenceControl,
    attachmentReferenceControl,
    cwd: runtime.cwd,
    tools: runtime.tools,
    auxiliary: runtime.auxiliary,
    allowBlockingUserInput,
    currentSessionControl: runtime.currentSessionControl,
    persistArtifact: runtime.persistArtifact,
    messageBoardControl: runtime.messageBoardControl,
    allowedCakeOperations,
    requestInterview,
    modelPresets,
    nonChatModelPreferences,
    vscodeControl,
    browserControl,
    worktreeLandingControl,
    globalControl,
    cakeChatInstructions,
    projectChatInstructions,
    cakeChatWorktrees,
    cakeChatProjects,
    sessionControl,
    agentControl,
    generateInlineWidget,
    reviseInlineWidget,
    resolveArtifact,
    resolveArtifactForPresentation,
    hasLinkedArtifacts,
    listArtifactMetadata,
    historyArtifact,
    restoreArtifact,
    linkArtifact,
    unlinkArtifact,
    importArtifactFile,
    readArtifactState,
    replaceArtifactState,
    updateArtifactState,
    captureWidgetInstance,
  };
  return {
    ...runtime,
    modelPresets,
    interviewOperations:
      allowBlockingUserInput && requestInterview
        ? (bridge) =>
            createCakeInterviewOperations(bridge.host, {
              requestInterview: async (record, signal) => {
                await bridge.publishSnapshot();
                return requestInterview(record, signal);
              },
            })
        : undefined,
    operations: globalControl ? undefined : projectCakeOperations(featureOptions),
    coordinator: globalControl
      ? {
          operations: coordinatorCakeOperations(featureOptions),
          invokeCli: globalControl.invokeCli,
          modelPresets,
        }
      : undefined,
    partialPricingCoverage: agentControl !== undefined,
  };
}
