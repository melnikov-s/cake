import { PreparedAgentHost } from "../services/agent/runtime/agent-resources";
import type { CakeOperationOptions } from "../contracts/agent/cake-operation-options";
import { projectCakeOperations, coordinatorCakeOperations } from "./AgentOperations";
import { createCakeInterviewOperations } from "../domain/interviews/cake-interview-operations";
import {
  createCakeSessionRuntime,
  type CakeSessionRuntimeOptions,
} from "../services/pi/runtime/cake-session-runtime";

import type { RequestInspection } from "../services/pi-durable/request-inspection";
import type { CakeSessionRuntimeSetup } from "../services/integrations/CakeSessionRuntimes";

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
    chatMemory,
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
    renderAuthoredWidget,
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
  const host = PreparedAgentHost.access(runtime.integrationHost);
  const featureOptions: CakeOperationOptions = {
    automationControl,
    projectTodos,
    recommendProjectTodo,
    projectCanvas,
    chatMemory,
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
    renderAuthoredWidget,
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
    operations: globalControl
      ? undefined
      : (host?.operations ?? projectCakeOperations(featureOptions)),
    coordinator: globalControl
      ? { operations: host?.coordinator ?? coordinatorCakeOperations(featureOptions), modelPresets }
      : undefined,
    partialPricingCoverage: agentControl !== undefined,
  };
}
