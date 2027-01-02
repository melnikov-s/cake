import { Effect } from "effect";
import { currentEditorTheme } from "../lib/resolved-color-theme";
import type { CakeIpcClientService, CakeOperation } from "../../ipc/client/CakeIpcClient";
import type { Client, ClientCommandOptions } from "./Client";

type Execute = <Success, Failure>(
  operation: CakeOperation,
  command: (client: CakeIpcClientService) => Effect.Effect<Success, Failure>,
  options?: ClientCommandOptions,
) => Promise<Success>;

export type ClientCapabilities = Pick<
  Client,
  | "electron"
  | "filesystem"
  | "workspaces"
  | "managedWorktrees"
  | "terminals"
  | "browser"
  | "vscode"
  | "artifacts"
  | "interviews"
  | "inlineWidgets"
>;

export function makeClientCapabilities(execute: Execute): ClientCapabilities {
  const accepted = async (
    operation: CakeOperation,
    command: (
      client: CakeIpcClientService,
    ) => Effect.Effect<{ readonly requestId: string }, unknown>,
    requestId: string,
    options: ClientCommandOptions | undefined,
  ) => {
    const response = await execute(operation, command, options);
    if (response.requestId !== requestId)
      throw new Error(`Cake returned the wrong acceptance for ${operation}`);
  };

  return {
    electron: {
      configureScreenCapture: (input, options) =>
        execute(
          "electron.configure-screen-capture",
          (client) => client.electron["configure-screen-capture"](input),
          options,
        ).then(() => undefined),
      configureCakeChatOverlay: (input, options) =>
        execute(
          "electron.configure-cake-chat-overlay",
          (client) => client.electron["configure-cake-chat-overlay"](input),
          options,
        ).then(() => undefined),
      showCakeChatOverlay: (sessionId, options) =>
        execute(
          "electron.show-cake-chat-overlay",
          (client) => client.electron["show-cake-chat-overlay"]({ sessionId }),
          options,
        ).then(() => undefined),
      hideCakeChatOverlay: (options) =>
        execute(
          "electron.hide-cake-chat-overlay",
          (client) => client.electron["hide-cake-chat-overlay"]({}),
          options,
        ).then(() => undefined),
      resizeCakeChatOverlay: (height, options) =>
        execute(
          "electron.resize-cake-chat-overlay",
          (client) => client.electron["resize-cake-chat-overlay"]({ height }),
          options,
        ).then(() => undefined),
      showMainWindow: (link, options) =>
        execute(
          "electron.show-main-window",
          (client) => client.electron["show-main-window"](link ? { link } : {}),
          options,
        ).then(() => undefined),
      openArtifactWindow: (target, options) =>
        execute(
          "electron.open-artifact-window",
          (client) => client.electron["open-artifact-window"](target),
          options,
        ),
      startScreenCapture: (routing, options) =>
        execute(
          "electron.start-screen-capture",
          (client) => client.electron["start-screen-capture"](routing),
          options,
        ),
      screenCaptureState: (options) =>
        execute(
          "electron.screen-capture-state",
          (client) => client.electron["screen-capture-state"]({}),
          options,
        ),
      copyScreenCapture: (capture, options) =>
        execute(
          "electron.copy-screen-capture",
          (client) => client.electron["copy-screen-capture"](capture),
          options,
        ).then(() => undefined),
      copyImage: (dataUrl, options) =>
        execute(
          "electron.copy-image",
          (client) => client.electron["copy-image"]({ dataUrl }),
          options,
        ).then(() => undefined),
      finishScreenCapture: (capture, annotationColor, options) => {
        const { autoOpenNote, endBatch } = options ?? {};
        const request = { annotationColor };
        if (autoOpenNote !== undefined) Object.assign(request, { autoOpenNote });
        if (endBatch) Object.assign(request, { endBatch });
        if (capture) Object.assign(request, { capture });
        return execute(
          "electron.finish-screen-capture",
          (client) => client.electron["finish-screen-capture"](request),
          options,
        ).then(() => undefined);
      },
      respondScreenCaptureAttachment: (request, options) =>
        execute(
          "electron.respond-screen-capture-attachment",
          (client) => client.electron["respond-screen-capture-attachment"](request),
          options,
        ).then(() => undefined),
      chooseProject: (options) =>
        execute(
          "electron.choose-project",
          (client) => client.electron["choose-project"]({}),
          options,
        ).then((response) => response.path),
      openExternalUrl: (url, options) =>
        execute(
          "electron.open-external-url",
          (client) => client.electron["open-external-url"]({ url }),
          options,
        ).then(() => undefined),
      showNotification: (input, options) =>
        execute(
          "electron.show-notification",
          (client) => client.electron["show-notification"]({ ...input }),
          options,
        ).then(() => undefined),
      showTranscriptSelectionContextMenu: (input, options) =>
        execute(
          "electron.show-transcript-selection-context-menu",
          (client) => client.electron["show-transcript-selection-context-menu"]({ ...input }),
          options,
        ).then((response) => response.action),
      showComposerContextMenu: (input, options) =>
        execute(
          "electron.show-composer-context-menu",
          (client) => client.electron["show-composer-context-menu"]({ ...input }),
          options,
        ).then((response) => response.action),
      showSessionContextMenu: (input, options) =>
        execute(
          "electron.show-session-context-menu",
          (client) => client.electron["show-session-context-menu"]({ ...input }),
          options,
        ).then((response) => (response.action ? { action: response.action } : undefined)),
      showProjectContextMenu: (input, options) =>
        execute(
          "electron.show-project-context-menu",
          (client) => client.electron["show-project-context-menu"]({ ...input }),
          options,
        ).then((response) => response.action),
      showBrowserMenu: (input, options) =>
        execute(
          "electron.show-browser-menu",
          (client) => client.electron["show-browser-menu"](input),
          options,
        ).then((response) => response.action),
      setFullscreenSurfaceOpen: (surfaceId, open, options) => {
        const requestId = crypto.randomUUID();
        return accepted(
          "electron.set-fullscreen-surface-open",
          (client) =>
            client.electron["set-fullscreen-surface-open"]({ requestId, surfaceId, open }),
          { requestId, surfaceId, open }.requestId,
          options,
        );
      },
    },
    filesystem: {
      chooseAttachments: (options) =>
        execute(
          "filesystem.choose-attachments",
          (client) => client.filesystem["choose-attachments"]({}),
          options,
        ).then((response) => response.attachments),
      suggestFiles: (workingDirectory, prefix, options) =>
        execute(
          "filesystem.suggest-files",
          (client) =>
            client.filesystem["suggest-files"]({ workspacePath: workingDirectory, prefix }),
          options,
        ).then((response) => response.suggestions),
      prepareFileLocation: (request, options) =>
        execute(
          "filesystem.prepare-file-location",
          (client) => client.filesystem["prepare-file-location"](request),
          options,
        ),
      readFile: (workingDirectory, path, options) =>
        execute(
          "filesystem.read-workspace-file",
          (client) =>
            client.filesystem["read-workspace-file"]({ workspacePath: workingDirectory, path }),
          options,
        ).then((response) => response.content),
      readImage: (source, path, options) =>
        execute(
          "filesystem.read-workspace-image",
          (client) =>
            client.filesystem["read-workspace-image"]({
              ...(source.sessionId ? { sessionId: source.sessionId } : null),
              ...(source.workspacePath ? { workspacePath: source.workspacePath } : null),
              ...(source.projectPath ? { projectPath: source.projectPath } : null),
              path,
            }),
          options,
        ),
    },
    workspaces: {
      postProcessDictation: (text, options) =>
        execute(
          "workspaces.post-process-dictation",
          (client) => client.workspaces["post-process-dictation"]({ text }),
          options,
        ).then((response) => response.text),
      postProcessPrompt: (input, options) =>
        execute(
          "workspaces.post-process-prompt",
          (client) => client.workspaces["post-process-prompt"](input),
          options,
        ),
      setPostProcessPromptsOnSend: (enabled, options) =>
        execute(
          "workspaces.set-post-process-prompts-on-send",
          (client) => client.workspaces["set-post-process-prompts-on-send"]({ enabled }),
          options,
        ).then((response) => response.state),
      setResourceAlerts: (enabled, options) =>
        execute(
          "workspaces.set-resource-alerts",
          (client) => client.workspaces["set-resource-alerts"]({ enabled }),
          options,
        ).then((response) => response.state),
      setKeepAwakeWhileAgentsWork: (enabled, options) =>
        execute(
          "workspaces.set-keep-awake-while-agents-work",
          (client) => client.workspaces["set-keep-awake-while-agents-work"]({ enabled }),
          options,
        ).then((response) => response.state),
      generateSessionTitle: (firstUserMessage, options) =>
        execute(
          "workspaces.generate-session-title",
          (client) => client.workspaces["generate-session-title"]({ firstUserMessage }),
          options,
        ).then((response) => response.title),
      setUtilityModel: (model, options) =>
        execute(
          "workspaces.set-utility-model",
          (client) => client.workspaces["set-utility-model"]({ model }),
          options,
        ).then((response) => response.state),
      setMemoryRecallModel: (model, options) =>
        execute(
          "workspaces.set-memory-recall-model",
          (client) => client.workspaces["set-memory-recall-model"]({ model }),
          options,
        ).then((response) => response.state),
      setMergeQueueModel: (choice, options) =>
        execute(
          "workspaces.set-merge-queue-model",
          (client) => client.workspaces["set-merge-queue-model"]({ choice }),
          options,
        ).then((response) => response.state),
      setSpeechEndModel: (model, options) =>
        execute(
          "workspaces.set-speech-end-model",
          (client) => client.workspaces["set-speech-end-model"]({ model }),
          options,
        ).then((response) => response.state),
      judgeSpeechEnd: (question, options) =>
        execute(
          "workspaces.judge-speech-end",
          (client) => client.workspaces["judge-speech-end"](question),
          options,
        ),
      speechEndStatus: (options) =>
        execute(
          "workspaces.speech-end-status",
          (client) => client.workspaces["speech-end-status"]({}),
          options,
        ),
      setDictationCleanupMinimumCharacters: (minimumCharacters, options) =>
        execute(
          "workspaces.set-dictation-cleanup-minimum-characters",
          (client) =>
            client.workspaces["set-dictation-cleanup-minimum-characters"]({ minimumCharacters }),
          options,
        ).then((response) => response.state),
      changeBrowserPreferences: (change, options) =>
        execute(
          "workspaces.change-browser-preferences",
          (client) => client.workspaces["change-browser-preferences"]({ change }),
          options,
        ).then((response) => response.state),
      setLeftToolbarPreferences: (change, options) =>
        execute(
          "workspaces.set-left-toolbar-preferences",
          (client) => client.workspaces["set-left-toolbar-preferences"](change),
          options,
        ).then((response) => response.state),
      setCakeChatPreferences: (preferences, options) =>
        execute(
          "workspaces.set-cake-chat-preferences",
          (client) => client.workspaces["set-cake-chat-preferences"]({ preferences }),
          options,
        ).then((response) => response.state),
      setCakePrompts: (prompts, options) =>
        execute(
          "workspaces.set-cake-prompts",
          (client) => client.workspaces["set-cake-prompts"]({ prompts }),
          options,
        ).then((response) => response.state),
      setSessionInstructions: (scope, instructions, options) =>
        execute(
          "workspaces.set-session-instructions",
          (client) => client.workspaces["set-session-instructions"]({ scope, instructions }),
          options,
        ).then((response) => response.state),
      setGlobalCustomInstructions: (instructions, options) =>
        execute(
          "workspaces.set-global-custom-instructions",
          (client) => client.workspaces["set-global-custom-instructions"]({ instructions }),
          options,
        ).then((response) => response.state),
      loadStagedSlashCommands: (path, integration, options) =>
        execute(
          "workspaces.load-staged-slash-commands",
          (client) => client.workspaces["load-staged-slash-commands"]({ path, integration }),
          options,
        ).then((response) => response.commands),
      generateProjectIcon: (input, options) =>
        execute(
          "workspaces.generate-project-icon",
          (client) => client.workspaces["generate-project-icon"](input),
          options,
        ),
      registerProject: (path, name, options, settings) =>
        execute(
          "workspaces.register-project",
          (client) =>
            client.workspaces["register-project"]({
              path,
              name,
              ...(settings ? { settings } : undefined),
            }),
          options,
        ).then((response) => response.state),
      renameProject: (path, name, options) =>
        execute(
          "workspaces.rename-project",
          (client) => client.workspaces["rename-project"]({ path, name }),
          options,
        ).then((response) => response.state),
      setProjectSettings: (path, settings, options, name) =>
        execute(
          "workspaces.set-project-settings",
          (client) =>
            client.workspaces["set-project-settings"]({
              path,
              settings,
              ...(name ? { name } : undefined),
            }),
          options,
        ).then((response) => response.state),
      removeProject: (path, deleteSessions, requestedBy, options) =>
        execute(
          "workspaces.remove-project",
          (client) => client.workspaces["remove-project"]({ path, deleteSessions, requestedBy }),
          options,
        ).then((response) => response.state),
      deleteSession: (sessionId, options) =>
        execute(
          "workspaces.delete-session",
          (client) => client.workspaces["delete-session"]({ sessionId }),
          options,
        ).then((response) => response.state),
      setSessionUnread: (sessionId, unread, options) =>
        execute(
          "workspaces.set-session-unread",
          (client) => client.workspaces["set-session-unread"]({ sessionId, unread }),
          options,
        ).then((response) => response.state),
      restartPi: (path, options) =>
        execute(
          "workspaces.restart-pi",
          (client) => client.workspaces["restart-pi"]({ path }),
          options,
        ).then(() => undefined),
      inspect: async (input, options) => {
        const response = await execute(
          "workspaces.inspect-workspace",
          (client) =>
            client.workspaces["inspect-workspace"]({
              requestId: input.operationId,
              path: input.path,
            }),
          options,
        );
        if (response.requestId !== input.operationId)
          throw new Error("Cake returned the wrong workspace inspection");
        return { operationId: response.requestId, path: response.path };
      },
    },
    managedWorktrees: {
      setAutoMerge: (projectPath, enabled, options) =>
        execute(
          "managedWorktrees.setAutoMerge",
          (client) => client.managedWorktrees.setAutoMerge({ projectPath, enabled }),
          options,
        ),
      startMergeBatch: (projectPath, sessions, options) =>
        execute(
          "managedWorktrees.startMergeBatch",
          (client) =>
            client.managedWorktrees.startMergeBatch({
              projectPath,
              ...(sessions ? { sessions } : null),
            }),
          options,
        ),
      readMergeCheckOutput: (input, options) =>
        execute(
          "managedWorktrees.readMergeCheckOutput",
          (client) => client.managedWorktrees.readMergeCheckOutput(input),
          options,
        ),
      addToMergeBatch: (projectPath, input, options) =>
        execute(
          "managedWorktrees.addToMergeBatch",
          (client) => client.managedWorktrees.addToMergeBatch({ projectPath, ...input }),
          options,
        ),
      stopMergeBatch: (projectPath, options) =>
        execute(
          "managedWorktrees.stopMergeBatch",
          (client) => client.managedWorktrees.stopMergeBatch({ projectPath }),
          options,
        ),
      addToMergeQueue: (input, options) =>
        execute(
          "managedWorktrees.addToMergeQueue",
          (client) => client.managedWorktrees.addToMergeQueue(input),
          options,
        ),
      takeOutOfMergeQueue: (input, options) =>
        execute(
          "managedWorktrees.takeOutOfMergeQueue",
          (client) => client.managedWorktrees.takeOutOfMergeQueue(input),
          options,
        ),
      setFastTrack: (input, options) =>
        execute(
          "managedWorktrees.setFastTrack",
          (client) => client.managedWorktrees.setFastTrack(input),
          options,
        ),
      mergeNow: (projectPath, input, options) =>
        execute(
          "managedWorktrees.mergeNow",
          (client) => client.managedWorktrees.mergeNow({ projectPath, ...input }),
          options,
        ),
      holdMergeWork: (projectPath, input, options) =>
        execute(
          "managedWorktrees.holdMergeWork",
          (client) => client.managedWorktrees.holdMergeWork({ projectPath, ...input }),
          options,
        ),
      returnMergeWork: (projectPath, input, options) =>
        execute(
          "managedWorktrees.returnMergeWork",
          (client) => client.managedWorktrees.returnMergeWork({ projectPath, ...input }),
          options,
        ),
      setMergeManager: (projectPath, sessionId, options) =>
        execute(
          "managedWorktrees.setMergeManager",
          (client) => client.managedWorktrees.setMergeManager({ projectPath, sessionId }),
          options,
        ),
      resolveBranchReview: (input, options) =>
        execute(
          "managedWorktrees.resolveBranchReview",
          (client) => client.managedWorktrees.resolveBranchReview(input),
          options,
        ),
      semanticReview: (input, options) =>
        execute(
          "managedWorktrees.semanticReview",
          (client) => client.managedWorktrees.semanticReview(input),
          options,
        ),
      inspectChanges: (input, options) =>
        execute(
          "managedWorktrees.inspectChanges",
          (client) => client.managedWorktrees.inspectChanges(input),
          options,
        ),
      create: (input, options) =>
        execute(
          "managedWorktrees.create-worktree",
          (client) =>
            client.managedWorktrees["create-worktree"]({
              requestId: input.operationId,
              path: input.path,
              baseWorktreePath: input.baseWorktreePath,
              worktreeName: input.worktreeName,
              firstUserMessage: input.firstUserMessage,
              backgroundSetup: input.backgroundSetup,
            }),
          options,
        ).then((response) => response.record),
      confirmAgentPrompt: (input, options) =>
        execute(
          "managedWorktrees.confirmAgentPrompt",
          (client) => client.managedWorktrees.confirmAgentPrompt(input),
          options,
        ),
      landing: (input, options) =>
        execute(
          "managedWorktrees.get-worktree-landing",
          (client) => client.managedWorktrees["get-worktree-landing"]({ ...input }),
          options,
        ),
      startLanding: (input, options) =>
        execute(
          "managedWorktrees.start-worktree-landing",
          (client) =>
            client.managedWorktrees["start-worktree-landing"]({
              requestId: input.operationId,
              workspacePath: input.workspacePath,
              sessionId: input.sessionId,
              strategy: input.strategy,
              allowDirtyTarget: input.allowDirtyTarget,
              commitBeforeLanding: input.commitBeforeLanding,
              confirmAgentPrompts: input.confirmAgentPrompts === true,
              resolveAfterLanding: input.resolveAfterLanding,
            }),
          options,
        ).then((response) => response.operation),
      retryLanding: (input, options) =>
        execute(
          "managedWorktrees.retry-worktree-landing",
          (client) =>
            client.managedWorktrees["retry-worktree-landing"]({
              confirmAgentPrompts: input.confirmAgentPrompts === true,
              requestId: input.operationId,
              workspacePath: input.workspacePath,
              sessionId: input.sessionId,
            }),
          options,
        ).then((response) => response.operation),
      cancelLanding: (input, options) => {
        const requestId = crypto.randomUUID();
        return accepted(
          "managedWorktrees.cancel-worktree-landing",
          (client) =>
            client.managedWorktrees["cancel-worktree-landing"]({
              requestId,
              operationId: input.operationId,
              workspacePath: input.workspacePath,
              intent: input.intent,
            }),
          requestId,
          options,
        );
      },
      startRebase: (input, options) =>
        execute(
          "managedWorktrees.start-worktree-rebase",
          (client) =>
            client.managedWorktrees["start-worktree-rebase"]({
              confirmAgentPrompts: input.confirmAgentPrompts === true,
              requestId: input.operationId,
              workspacePath: input.workspacePath,
              sessionId: input.sessionId,
            }),
          options,
        ).then((response) => response.operation),
      discard: (input, options) =>
        accepted(
          "managedWorktrees.discard-worktree",
          (client) =>
            client.managedWorktrees["discard-worktree"]({
              requestId: input.operationId,
              workspacePath: input.workspacePath,
              keepBranch: input.keepBranch,
            }),
          {
            requestId: input.operationId,
            workspacePath: input.workspacePath,
            keepBranch: input.keepBranch,
          }.requestId,
          options,
        ),
      inspectResolvedForProject: (projectPath, options) =>
        execute(
          "managedWorktrees.inspectResolvedForProject",
          (client) => client.managedWorktrees.inspectResolvedForProject({ projectPath }),
          options,
        ),
      discardResolvedForProject: (projectPath, options) =>
        execute(
          "managedWorktrees.discardResolvedForProject",
          (client) => client.managedWorktrees.discardResolvedForProject({ projectPath }),
          options,
        ),
    },
    terminals: {
      open: (input, options) => {
        const requestId = crypto.randomUUID();
        return execute(
          "terminals.open-terminal",
          (client) => client.terminals["open-terminal"]({ requestId, ...input }),
          options,
        ).then((response) => {
          const opened = response;
          if (opened.requestId !== requestId) throw new Error("Cake returned the wrong terminal");
          return { terminalId: opened.terminalId, shell: opened.shell };
        });
      },
      write: (terminalId, data, options) => {
        const requestId = crypto.randomUUID();
        return accepted(
          "terminals.write-terminal",
          (client) => client.terminals["write-terminal"]({ requestId, terminalId, data }),
          { requestId, terminalId, data }.requestId,
          options,
        );
      },
      resize: (terminalId, cols, rows, options) => {
        const requestId = crypto.randomUUID();
        return accepted(
          "terminals.resize-terminal",
          (client) => client.terminals["resize-terminal"]({ requestId, terminalId, cols, rows }),
          { requestId, terminalId, cols, rows }.requestId,
          options,
        );
      },
      workingDirectoryStatus: (workingDirectory, options) => {
        const requestId = crypto.randomUUID();
        return execute(
          "terminals.get-terminal-status",
          (client) => client.terminals["get-terminal-status"]({ requestId, workingDirectory }),
          options,
        ).then((response) => {
          const status = response;
          if (status.requestId !== requestId) throw new Error("Cake returned the wrong terminal");
          return { runningProgramCount: status.runningProgramCount };
        });
      },
      close: (terminalId, options) => {
        const requestId = crypto.randomUUID();
        return accepted(
          "terminals.close-terminal",
          (client) => client.terminals["close-terminal"]({ requestId, terminalId }),
          { requestId, terminalId }.requestId,
          options,
        );
      },
      closeWorkingDirectory: (workingDirectory, options) => {
        const requestId = crypto.randomUUID();
        return accepted(
          "terminals.close-working-directory-terminals",
          (client) =>
            client.terminals["close-working-directory-terminals"]({
              requestId,
              workingDirectory,
            }),
          requestId,
          options,
        );
      },
    },
    browser: {
      preview: (sessionId, port, options) =>
        execute(
          "browser.acquire-browser-preview",
          (client) => client.browser["acquire-browser-preview"]({ sessionId, port }),
          options,
        ).then((lease) => lease.endpoint),
      open: (sessionId, url, options) => {
        const requestId = crypto.randomUUID();
        return execute(
          "browser.open-browser",
          (client) =>
            client.browser["open-browser"]({
              requestId,
              sessionId,
              ...(url ? { url } : null),
              ...(options?.startupUrl ? { startupUrl: options.startupUrl } : null),
            }),
          options,
        );
      },
      closePage: (sessionId, options) =>
        execute(
          "browser.close-browser-page",
          (client) => client.browser["close-browser-page"]({ sessionId }),
          options,
        ).then(() => undefined),
      state: (sessionId, options) =>
        execute(
          "browser.get-browser-state",
          (client) => client.browser["get-browser-state"]({ sessionId }),
          options,
        ),
      updateBounds: (input, options) => {
        const requestId = crypto.randomUUID();
        return execute(
          "browser.update-browser-bounds",
          (client) => client.browser["update-browser-bounds"]({ requestId, ...input }),
          options,
        );
      },
      navigate: (sessionId, url, options) => {
        const requestId = crypto.randomUUID();
        return execute(
          "browser.navigate-browser",
          (client) => client.browser["navigate-browser"]({ requestId, sessionId, url }),
          options,
        );
      },
      action: (sessionId, action, options) => {
        const requestId = crypto.randomUUID();
        return execute(
          "browser.browser-action",
          (client) => client.browser["browser-action"]({ requestId, sessionId, action }),
          options,
        );
      },
      inspect: (sessionId, options) => {
        const requestId = crypto.randomUUID();
        return execute(
          "browser.inspect-browser-element",
          (client) => client.browser["inspect-browser-element"]({ requestId, sessionId }),
          options,
        );
      },
    },
    vscode: {
      release: (leaseId, options) =>
        execute("vscode.release", (client) => client.vscode.release(leaseId), options),
      setTheme: (theme, options) =>
        execute("vscode.setTheme", (client) => client.vscode.setTheme(theme), options),
      getState: (options) =>
        execute(
          "vscode.get-embedded-editor-state",
          (client) => client.vscode["get-embedded-editor-state"]({}),
          options,
        ).then((response) => {
          const state = response;
          return { status: state.status, message: state.message, customPath: state.customPath };
        }),
      install: (options) => {
        const requestId = crypto.randomUUID();
        return accepted(
          "vscode.install-embedded-editor",
          (client) => client.vscode["install-embedded-editor"]({ requestId }),
          { requestId }.requestId,
          options,
        );
      },
      setServerPath: (path, options) =>
        execute(
          "vscode.set-vscode-server-path",
          (client) => client.vscode["set-vscode-server-path"]({ path }),
          options,
        ).then((response) => response.state),
      open: (workingDirectory, options) => {
        const requestId = crypto.randomUUID();
        return accepted(
          "vscode.acquire",
          (client) =>
            Effect.gen(function* () {
              const theme = currentEditorTheme();
              const lease = yield* client.vscode.acquire({
                requestId,
                workspacePath: workingDirectory,
                theme,
              });
              yield* client.vscodeViews
                .open({ workspacePath: workingDirectory, url: lease.endpoint, theme })
                .pipe(Effect.onError(() => client.vscode.release(lease.id).pipe(Effect.ignore)));
              return { requestId };
            }),
          { requestId, workspacePath: workingDirectory }.requestId,
          options,
        ).then(() => undefined);
      },
      updateBounds: (input, options) => {
        const requestId = crypto.randomUUID();
        return accepted(
          "vscode.setVisible",
          (client) =>
            Effect.gen(function* () {
              yield* client.vscodeViews.updateBounds({ requestId, ...input });
              yield* client.vscode.setVisible(input.visible);
              return { requestId };
            }),
          { requestId, ...input }.requestId,
          options,
        );
      },
      reveal: (workingDirectory, location, options) => {
        const requestId = crypto.randomUUID();
        return execute(
          "vscode.reveal-in-embedded-editor",
          (client) =>
            client.vscode["reveal-in-embedded-editor"]({
              requestId,
              workspacePath: workingDirectory,
              location,
            }),
          options,
        ).then((response) => response.reveal);
      },
      updateSelectionHighlights: (workingDirectory, highlights, options) => {
        const requestId = crypto.randomUUID();
        return accepted(
          "vscode.update-embedded-editor-selection-highlights",
          (client) =>
            client.vscode["update-embedded-editor-selection-highlights"]({
              requestId,
              workspacePath: workingDirectory,
              highlights,
            }),
          requestId,
          options,
        );
      },
      openSourceControl: (workingDirectory, options) => {
        const requestId = crypto.randomUUID();
        return accepted(
          "vscode.open-embedded-editor-source-control",
          (client) =>
            client.vscode["open-embedded-editor-source-control"]({
              requestId,
              workspacePath: workingDirectory,
            }),
          {
            requestId,
            workspacePath: workingDirectory,
          }.requestId,
          options,
        );
      },
      performEditorAction: (workingDirectory, action, options) => {
        const requestId = crypto.randomUUID();
        return execute(
          "vscode.perform-embedded-editor-action",
          (client) =>
            client.vscode["perform-embedded-editor-action"]({
              requestId,
              workspacePath: workingDirectory,
              action,
            }),
          options,
        ).then((response) => response.result);
      },
      updateAnnotations: (workingDirectory, snapshot, options) => {
        const requestId = crypto.randomUUID();
        return accepted(
          "vscode.update-embedded-editor-annotations",
          (client) =>
            client.vscode["update-embedded-editor-annotations"]({
              requestId,
              workspacePath: workingDirectory,
              snapshot,
            }),
          {
            requestId,
            workspacePath: workingDirectory,
            snapshot,
          }.requestId,
          options,
        );
      },
    },
    interviews: {
      respond: (input, options) =>
        execute(
          "interviews.respond",
          (client) =>
            client.interviews.respond({
              requestId: input.operationId,
              sessionId: input.sessionId,
              interviewRequestId: input.interviewRequestId,
              value: input.value,
              cancelled: input.cancelled,
            }),
          options,
        ),
    },
    artifacts: {
      runtimeStatus: (input, options) =>
        execute(
          "artifacts.runtimeStatus",
          (client) => client.artifacts.runtimeStatus(input),
          options,
        ),
      runtimeStart: (input, options) =>
        execute(
          "artifacts.runtimeStart",
          (client) => client.artifacts.runtimeStart(input),
          options,
        ),
      runtimePause: (input, options) =>
        execute(
          "artifacts.runtimePause",
          (client) => client.artifacts.runtimePause(input),
          options,
        ),
      runtimeResume: (input, options) =>
        execute(
          "artifacts.runtimeResume",
          (client) => client.artifacts.runtimeResume(input),
          options,
        ),
      runtimeRestart: (input, options) =>
        execute(
          "artifacts.runtimeRestart",
          (client) => client.artifacts.runtimeRestart(input),
          options,
        ),
      setGlobal: (input, options) =>
        execute("artifacts.setGlobal", (client) => client.artifacts.setGlobal(input), options),
      delete: (input, options) =>
        execute("artifacts.delete", (client) => client.artifacts.delete(input), options),
      callTool: (input, options) =>
        execute("artifacts.callTool", (client) => client.artifacts.callTool(input), options),
      cakeCall: (input, options) =>
        execute("artifacts.cakeCall", (client) => client.artifacts.cakeCall(input), options),
      checkTemplate: (input, options) =>
        execute(
          "artifacts.checkTemplate",
          (client) => client.artifacts.checkTemplate(input),
          options,
        ),
      updateFromTemplate: (input, options) =>
        execute(
          "artifacts.updateFromTemplate",
          (client) => client.artifacts.updateFromTemplate(input),
          options,
        ),
      reportViewing: (input, options) =>
        execute(
          "artifacts.reportViewing",
          (client) => client.artifacts.reportViewing(input),
          options,
        ),
      reportWidgetError: (input, options) =>
        execute(
          "artifacts.reportWidgetError",
          (client) => client.artifacts.reportWidgetError(input),
          options,
        ),
      repairWidget: (input, options) =>
        execute(
          "artifacts.repairWidget",
          (client) => client.artifacts.repairWidget(input),
          options,
        ),
      respondViewTool: (input, options) =>
        execute(
          "artifacts.respondViewTool",
          (client) => client.artifacts.respondViewTool(input),
          options,
        ),
      stateRead: (input, options) =>
        execute("artifacts.stateRead", (client) => client.artifacts.stateRead(input), options),
      stateReplace: (input, options) =>
        execute(
          "artifacts.stateReplace",
          (client) => client.artifacts.stateReplace(input),
          options,
        ),
      stateUpdate: (input, options) =>
        execute("artifacts.stateUpdate", (client) => client.artifacts.stateUpdate(input), options),
      boardEntries: (input, options) =>
        execute(
          "artifacts.boardEntries",
          (client) => client.artifacts.boardEntries(input),
          options,
        ),
      boardBody: (input, options) =>
        execute("artifacts.boardBody", (client) => client.artifacts.boardBody(input), options),
      boardReceipts: (input, options) =>
        execute(
          "artifacts.boardReceipts",
          (client) => client.artifacts.boardReceipts(input),
          options,
        ),
      respondToUi: (input, options) =>
        execute(
          "artifacts.respond-ui",
          (client) =>
            client.artifacts["respond-ui"]({
              requestId: input.operationId,
              sessionId: input.sessionId,
              uiRequestId: input.uiRequestId,
              value: input.value,
              cancelled: input.cancelled,
            }),
          options,
        ).then(() => undefined),
      export: (sessionId, options) =>
        execute(
          "artifacts.export-artifacts",
          (client) => client.artifacts["export-artifacts"]({ sessionId }),
          options,
        ).then((response) => response.markdown),
      widgetPreview: (input, options) =>
        execute(
          "artifacts.widgetPreview",
          (client) => client.artifacts.widgetPreview(input),
          options,
        ),
      projectWidgets: (input, options) =>
        execute(
          "artifacts.projectWidgets",
          (client) => client.artifacts.projectWidgets(input),
          options,
        ),
      catalog: (input, options) =>
        execute("artifacts.catalog", (client) => client.artifacts.catalog(input), options),
      effective: (sessionId, options) =>
        execute("artifacts.effective", (client) => client.artifacts.effective(sessionId), options),
      detail: (lineageId, options) =>
        execute("artifacts.detail", (client) => client.artifacts.detail(lineageId), options),
      history: (input, options) =>
        execute("artifacts.history", (client) => client.artifacts.history(input), options),
      readExact: (lineageId, revision, options) =>
        execute(
          "artifacts.readExact",
          (client) => client.artifacts.readExact(lineageId, revision),
          options,
        ),
      referenceMetadata: (reference, options) =>
        execute(
          "artifacts.referenceMetadata",
          (client) => client.artifacts.referenceMetadata(reference),
          options,
        ),
      compareText: (lineageId, fromRevision, toRevision, options) =>
        execute(
          "artifacts.compareText",
          (client) => client.artifacts.compareText(lineageId, fromRevision, toRevision),
          options,
        ),
      restore: (input, options) =>
        execute("artifacts.restore", (client) => client.artifacts.restore(input), options),
      link: (input, options) =>
        execute("artifacts.link", (client) => client.artifacts.link(input), options),
      unlink: (input, options) =>
        execute("artifacts.unlink", (client) => client.artifacts.unlink(input), options),
      setSelection: (input, options) =>
        execute(
          "artifacts.setSelection",
          (client) => client.artifacts.setSelection(input),
          options,
        ),
      materialize: (sessionId, lineageId, revision, options) =>
        execute(
          "artifacts.materialize",
          (client) => client.artifacts.materialize(sessionId, lineageId, revision),
          options,
        ),
    },
    inlineWidgets: {
      release: (token, options) =>
        execute("widgets.release", (client) => client.widgets.release({ token }), options),
      open: (browser, options) =>
        execute(
          "widgets.open-widget-browser",
          (client) => client.widgets["open-widget-browser"]({ browser }),
          options,
        ).then((response) => response.widget),
      compile: (language, source, capability, options) =>
        execute(
          "widgets.compile-inline-widget",
          (client) => client.widgets["compile-inline-widget"]({ language, source, capability }),
          options,
        ).then((response) => response.widget),
    },
  };
}
