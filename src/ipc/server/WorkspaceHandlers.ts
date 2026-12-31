import { Effect } from "effect";
import type { ApplicationState } from "../../contracts/application/application-data";
import { ProjectError } from "../../contracts/projects/project-error";
import * as application from "../../domain/application/application";
import * as browserPreferences from "../../domain/browser/browserPreferences";
import { postProcessPrompt } from "../../domain/application/postProcessPrompt";
import { postProcessDictation } from "../../domain/dictation/post-process";
import { judgeSpeechEnd, speechEndStatus } from "../../domain/dictation/speech-end";
import * as projects from "../../domain/projects/projects";
import { generateProjectIcon } from "../../domain/projects/projectIconGeneration";
import { WorkspaceRpc } from "../protocol/WorkspaceRpc";
import { RendererConnection } from "../protocol/RendererConnectionMiddleware";

const withConnection = <A, E, R>(operation: (connectionId: number) => Effect.Effect<A, E, R>) =>
  Effect.flatMap(RendererConnection, ({ connectionId }) => operation(connectionId));

// Preserve the workspace wire contract while calling the owning application operations directly.
const settingsResult = <E, R>(operation: string, effect: Effect.Effect<ApplicationState, E, R>) =>
  effect.pipe(
    Effect.map((state) => ({ state })),
    Effect.mapError(
      (cause) =>
        new ProjectError({
          operation,
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    ),
  );

export const workspaceHandlers = WorkspaceRpc.of({
  "workspaces.post-process-dictation": ({ text }) => postProcessDictation(text),
  "workspaces.post-process-prompt": (input) => postProcessPrompt(input),
  "workspaces.set-post-process-prompts-on-send": ({ enabled }) =>
    settingsResult("setPostProcessPromptsOnSend", application.setPostProcessPromptsOnSend(enabled)),
  "workspaces.set-resource-alerts": ({ enabled }) =>
    settingsResult("setResourceAlerts", application.setResourceAlerts(enabled)),
  "workspaces.set-keep-awake-while-agents-work": ({ enabled }) =>
    settingsResult("setKeepAwakeWhileAgentsWork", application.setKeepAwakeWhileAgentsWork(enabled)),
  "workspaces.generate-session-title": (request) =>
    withConnection((connectionId) => projects.generateSessionTitle(connectionId, request)),
  "workspaces.set-utility-model": ({ model }) =>
    settingsResult("setUtilityModel", application.setUtilityModel(model)),
  "workspaces.set-memory-recall-model": ({ model }) =>
    settingsResult("setMemoryRecallModel", application.setMemoryRecallModel(model)),
  "workspaces.set-merge-queue-model": ({ choice }) =>
    settingsResult("setMergeQueueModel", application.setMergeQueueModel(choice)),
  "workspaces.set-speech-end-model": ({ model }) =>
    settingsResult("setSpeechEndModel", application.setSpeechEndModel(model)),
  "workspaces.judge-speech-end": (question) => judgeSpeechEnd(question),
  "workspaces.speech-end-status": () => speechEndStatus(),
  "workspaces.set-dictation-cleanup-minimum-characters": ({ minimumCharacters }) =>
    settingsResult(
      "setDictationCleanupMinimumCharacters",
      application.setDictationCleanupMinimumCharacters(minimumCharacters),
    ),
  "workspaces.change-browser-preferences": ({ change }) =>
    settingsResult("changeBrowserPreferences", browserPreferences.change(change)),
  "workspaces.set-left-toolbar-preferences": (change) =>
    settingsResult("setLeftToolbarPreferences", application.setLeftToolbarPreferences(change)),
  "workspaces.set-cake-chat-preferences": ({ preferences }) =>
    settingsResult("setCakeChatPreferences", application.setCakeChatPreferences(preferences)),
  "workspaces.set-cake-prompts": ({ prompts }) =>
    settingsResult("setCakePrompts", application.setCakePrompts(prompts)),
  "workspaces.set-global-custom-instructions": ({ instructions }) =>
    settingsResult(
      "setGlobalCustomInstructions",
      application.setGlobalCustomInstructions(instructions),
    ),
  "workspaces.set-session-instructions": ({ scope, instructions }) =>
    settingsResult(
      "setSessionInstructions",
      application.setSessionInstructions(scope, instructions),
    ),
  "workspaces.load-staged-slash-commands": (request) =>
    withConnection((connectionId) => projects.loadStagedSlashCommands(connectionId, request)),
  "workspaces.generate-project-icon": (request) => generateProjectIcon(request),
  "workspaces.register-project": (request) =>
    withConnection((connectionId) => projects.register(connectionId, request)),
  "workspaces.rename-project": (request) =>
    withConnection((connectionId) => projects.rename(connectionId, request)),
  "workspaces.set-project-settings": (request) =>
    withConnection((connectionId) => projects.setProjectSettings(connectionId, request)),
  "workspaces.remove-project": (request) =>
    withConnection((connectionId) => projects.remove(connectionId, request)),
  "workspaces.delete-session": (request) =>
    withConnection((connectionId) => projects.deleteSession(connectionId, request)),
  "workspaces.set-session-unread": (request) =>
    withConnection((connectionId) => projects.setSessionUnread(connectionId, request)),
  "workspaces.restart-pi": (request) =>
    withConnection((connectionId) => projects.restartPi(connectionId, request)),
  "workspaces.inspect-workspace": (request) =>
    withConnection((connectionId) => projects.inspect(connectionId, request)),
});
