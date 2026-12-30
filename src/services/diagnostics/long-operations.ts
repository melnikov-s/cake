/**
 * Entry points that are meant to take long, by what they wait for. They are never reported as slow
 * or stuck; a failure still is. An operation inside one of them needs no entry here.
 */
export const longOperations: ReadonlySet<string> = new Set([
  // A model or an agent.
  "artifacts.cakeCall",
  "artifacts.callTool",
  "automations.trigger",
  "cakeChats.callCakeOperation",
  "projectSessions.callCakeOperation",
  "projectWorkflow.describeSession",
  "sessionChats.compact",
  "settingsHelper.ask",
  "subagents.submit",
  "workspaces.generate-project-icon",
  "workspaces.post-process-dictation",
  "workspaces.post-process-prompt",
  // Another program, which starts and asks its provider.
  "planUsage.read",
  // Every saved session.
  "tokenUsage.read",
  // A person.
  "desktopHost.select",
  "electron.choose-project",
  "electron.copy-screen-capture",
  "filesystem.choose-attachments",
  "models.login",
  "sessionChats.login",
  "dictation.enrollVoice",
  // Git, builds, installs and downloads.
  "dictation.install",
  "dictation.installVocabulary",
  "integrationPlugins.install",
  "integrationPlugins.update",
  "managedWorktrees.create-worktree",
  "managedWorktrees.discardResolvedForProject",
  "managedWorktrees.retry-worktree-landing",
  "managedWorktrees.start-worktree-landing",
  "managedWorktrees.start-worktree-rebase",
  "speechOutput.downloadVoice",
  "speechOutput.installLocal",
  "vscode.install-embedded-editor",
  // A build and a picture of a widget.
  "artifacts.updateFromTemplate",
  "widgetPackages.install",
  // A length that the caller chose.
  "dictation.transcribe",
  "dictation.transcribeWords",
  "foundation.delay",
  "speechOutput.synthesize",
  "AgentControl.invoke",
]);

const server = /^(?:Cake|Backend)RpcServer\./;

/** `streams`: requests that stay open for as long as someone watches. */
export function isLongOperation(streams: ReadonlySet<string>) {
  return (name: string) => {
    const operation = name.replace(server, "");
    return longOperations.has(operation) || streams.has(operation);
  };
}
