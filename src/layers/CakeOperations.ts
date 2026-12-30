import { PreparedAgentHost } from "../services/agent/runtime/agent-resources";
import type { CakeOperationOptions } from "../contracts/agent/cake-operation-options";
import { projectCakeOperations, coordinatorCakeOperations } from "./AgentOperations";
import {
  createCakeSessionRuntime,
  type CakeSessionRuntimeOptions,
} from "../services/pi/runtime/cake-session-runtime";

import type { CakeSessionRuntimeSetup } from "../services/integrations/CakeSessionRuntimes";

export const createProjectSessionRuntime = (options: CakeSessionRuntimeSetup) =>
  createCakeSessionRuntime(configureCakeSessionRuntime(options));

/** Consume feature controls at composition, never forward their bundle into Pi. */
export function configureCakeSessionRuntime(
  options: CakeSessionRuntimeSetup,
): CakeSessionRuntimeOptions {
  const {
    automationControl,
    projectTodos,
    recommendProjectTodo,
    chatMemory,
    ephemeralInstructions,
    sessionMemory,
    projectReads,
    messageReferenceControl,
    handoffSession,
    sessionReadControl,
    attachmentReferenceControl,
    allowedCakeOperations,
    allowBlockingUserInput,
    requestInterview,
    modelPresets,
    planUsage,
    tokenUsage,
    nonChatModelPreferences,
    generateImage,
    vscodeControl,
    browserControl,
    worktreeLandingControl,
    mergeQueueControl,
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
    buildChosenModelWidget,
    buildChosenModelHtml,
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
    chatMemory,
    ephemeralInstructions,
    sessionMemory,
    projectReads,
    chatSource: runtime.chatSource,
    messageReferenceControl,
    handoffSession,
    sessionReadControl,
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
    planUsage,
    tokenUsage,
    nonChatModelPreferences,
    generateImage,
    vscodeControl,
    browserControl,
    worktreeLandingControl,
    mergeQueueControl,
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
    buildChosenModelWidget,
    buildChosenModelHtml,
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
    operations: globalControl
      ? undefined
      : (host?.operations ?? projectCakeOperations(featureOptions)),
    coordinator: globalControl
      ? { operations: host?.coordinator ?? coordinatorCakeOperations(featureOptions), modelPresets }
      : undefined,
    partialPricingCoverage: agentControl !== undefined,
  };
}
