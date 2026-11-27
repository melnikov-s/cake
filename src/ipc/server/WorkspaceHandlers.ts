import { Effect } from "effect";
import type { ApplicationState } from "../../contracts/application/application-data";
import { ProjectError } from "../../contracts/projects/project-error";
import * as application from "../../domain/application/application";
import { postProcessDictation } from "../../domain/dictation/post-process";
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
  "workspaces.reword-composer-selection": (request) =>
    withConnection((connectionId) => projects.rewordComposerSelection(connectionId, request)),
  "workspaces.generate-session-title": (request) =>
    withConnection((connectionId) => projects.generateSessionTitle(connectionId, request)),
  "workspaces.set-utility-model": ({ model }) =>
    settingsResult("setUtilityModel", application.setUtilityModel(model)),
  "workspaces.set-dictation-cleanup-minimum-characters": ({ minimumCharacters }) =>
    settingsResult(
      "setDictationCleanupMinimumCharacters",
      application.setDictationCleanupMinimumCharacters(minimumCharacters),
    ),
  "workspaces.set-left-toolbar-preferences": (change) =>
    settingsResult("setLeftToolbarPreferences", application.setLeftToolbarPreferences(change)),
  "workspaces.set-cake-chat-preferences": ({ preferences, companion }) =>
    settingsResult(
      "setCakeChatPreferences",
      application.setCakeChatPreferences(preferences, companion),
    ),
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
  // The folder picker granted access to newPath; the move itself is validated in the domain.
  "workspaces.repoint-project": (request) =>
    withConnection((connectionId) => projects.repoint(connectionId, request)),
  "workspaces.delete-session": (request) =>
    withConnection((connectionId) => projects.deleteSession(connectionId, request)),
  "workspaces.set-session-unread": (request) =>
    withConnection((connectionId) => projects.setSessionUnread(connectionId, request)),
  "workspaces.restart-pi": (request) =>
    withConnection((connectionId) => projects.restartPi(connectionId, request)),
  "workspaces.inspect-workspace": (request) =>
    withConnection((connectionId) => projects.inspect(connectionId, request)),
});
