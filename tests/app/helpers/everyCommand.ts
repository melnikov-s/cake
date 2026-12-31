import type {
  CakeOperationOptions,
  CurrentSessionControl,
} from "../../../src/contracts/agent/cake-operation-options";
import { cakeChatControlTools } from "../../../src/contracts/application/window-control-definitions";
import {
  coordinatorCakeOperations,
  projectCakeOperations,
} from "../../../src/layers/AgentOperations";

/** A control of which only the presence matters: no command runs here. */
const present = (): never =>
  new Proxy(() => undefined, {
    get: (_target, key) =>
      key === Symbol.toPrimitive ? () => "" : key === "then" ? undefined : present(),
    apply: () => present(),
  }) as never;

/**
 * Decide who gets which commands. The test wants all of them. `projectReads` offers a subagent
 * commands that `projectTodos` and `sessionMemory` already bring in here.
 */
type Limits =
  | "projectReads"
  | "allowedCakeOperations"
  | "tools"
  | "auxiliary"
  | "chatSource"
  | "sessionControl"
  | "automationControl";

export function everyCommand() {
  // Required, so that a new control cannot hide its commands from this test.
  const options: Required<Omit<CakeOperationOptions, Limits | "currentSessionControl">> & {
    readonly currentSessionControl: Required<CurrentSessionControl>;
  } = {
    cwd: "/workspace",
    allowBlockingUserInput: true,
    globalControl: { tools: cakeChatControlTools(), invoke: present() },
    messageBoardControl: present(),
    requestInterview: present(),
    modelPresets: present(),
    integrationModels: present(),
    planUsage: present(),
    tokenUsage: present(),
    nonChatModelPreferences: present(),
    generateImage: present(),
    vscodeControl: present(),
    browserControl: present(),
    worktreeLandingControl: present(),
    mergeQueueControl: present(),
    cakeChatInstructions: present(),
    projectChatInstructions: present(),
    projectTodos: present(),
    recommendProjectTodo: present(),
    chatMemory: present(),
    ephemeralInstructions: present(),
    sessionMemory: present(),
    snapshotPromptFiles: present(),
    cakeChatWorktrees: present(),
    cakeChatProjects: present(),
    agentControl: present(),
    attachmentReferenceControl: present(),
    messageReferenceControl: present(),
    sessionReadControl: present(),
    handoffSession: present(),
    readArtifactState: present(),
    replaceArtifactState: present(),
    updateArtifactState: present(),
    readWidgetGuide: present(),
    persistArtifact: present(),
    generateInlineWidget: present(),
    reviseInlineWidget: present(),
    renderAuthoredWidget: present(),
    buildChosenModelWidget: present(),
    buildChosenModelHtml: present(),
    chosenModel: present(),
    requireImageResults: present(),
    resolveWidgetTemplate: present(),
    captureWidgetInstance: present(),
    templateLibrary: present(),
    resolveArtifact: present(),
    readArtifact: present(),
    resolveArtifactForPresentation: present(),
    hasLinkedArtifacts: present(),
    listArtifactMetadata: present(),
    historyArtifact: present(),
    restoreArtifact: present(),
    linkArtifact: present(),
    unlinkArtifact: present(),
    importArtifactFile: present(),
    widgetsFromBriefOnly: false,
    currentSessionControl: {
      resolved: present(),
      canResolve: present(),
      setResolved: present(),
      readPolicy: present(),
      resolveDeferredStandalone: present(),
      snapshotPromptFiles: present(),
      createSession: present(),
      createChildSession: present(),
      forkSession: present(),
      routeFamilyMessage: present(),
      mergeSession: present(),
      rebaseSession: present(),
      discardSession: present(),
      invokeAppControl: present(),
      pendingMessages: present(),
      reorderPendingMessage: present(),
    },
  };
  const { globalControl: _coordinatorOnly, ...projectOptions } = options;
  const access = { fullControl: true } as const;
  return [
    ...coordinatorCakeOperations(options)(present(), access),
    ...projectCakeOperations(projectOptions)(present()),
  ];
}
