/**
 * Every Cake command by topic, for code that cannot load the commands themselves, such as the
 * renderer. A test compares it with the real commands.
 */
const operations = {
  app: `home state user-selection workspace`,
  artifacts: `
    call capture command commands create delete globals guide history inspect link list open-window
    present preview replace resolve-reference restore runtime.pause runtime.publish
    runtime.restart runtime.resume runtime.start runtime.status schedules.configure
    schedules.list schedules.remove search selection.capture set-global source state.read
    state.replace state.update tools unlink update viewing
  `,
  attachments: `list read`,
  automations: `
    activate archive cancel-queued cancel-run create history inspect list notes pause
    read-note read-task trigger update
  `,
  boards: `append current entry-receipts read read-new session-receipts`,
  browser: `cdp enter events`,
  context: `compact status`,
  diagnostics: `search`,
  "ephemeral-instructions": `add list remove set-until-compaction`,
  html: `present`,
  images: `generate`,
  interview: `open`,
  memory: `discussed health link outline query read recall related rename-topic search set-subject`,
  messages: `list no-result open present read show-result`,
  models: `info list plan-usage reference select-non-chat token-usage`,
  notifications: `send`,
  project: `settings.get settings.update`,
  projects: `add info list remove rename settings.get settings.update`,
  session: `create fork info rename resolve set-model usage`,
  "session-labels": `list`,
  sessions: `
    abort attach cake cancel-queued cancel-scheduled clear-queue close-thread commands compact
    compact-batch context create create-child deliveries deliveries.retry fork handoffs info
    list list-family model-switch-status open pending pending-info queue-command read rename
    reorder reply reports reports.acknowledge reports.read resolve review schedule scheduled
    scheduled-info send send-batch send-now set-fast-track set-labels set-landing-hold
    set-model set-purpose steer-queued thread tool-prune update-queued usage
  `,
  settings: `
    cake-chat.get cake-chat.update desktop.get desktop.reconnect desktop.screen-capture
    desktop.select-host desktop.sharing dictation.get dictation.update dictation.vocabulary.change
    dictation.vocabulary.list get integrations.install integrations.list integrations.remove
    integrations.set-enabled integrations.set-icon integrations.update labels.get
    labels.update list mcp.get mcp.native mcp.update models.get open pi.reload presets.create
    presets.prompt presets.remove presets.reorder presets.update project-chat.get
    project-chat.update providers.info providers.list providers.login providers.logout
    providers.refresh resources.get resources.incident speech.get speech.update update
    widgets.install widgets.list widgets.remove window.get window.update
  `,
  subagents: `abort close follow-up parallel run start wait`,
  themes: `add apply list read`,
  todos: `create list promote-topic read select snooze unsnooze update update-many`,
  vscode: `
    debug.clearBreakpoints debug.control debug.evaluate debug.scopes debug.setBreakpoint
    debug.stack debug.start debug.status debug.stop debug.variables enter open script.run
    selections.add selections.clear selections.list selections.remove selections.set
  `,
  widgets: `
    attach attachments detach instantiate present templates.list templates.read templates.remove
    templates.restore templates.save update-from-template
  `,
  worktrees: `
    addToMergeBatch assignQueueRepair discard holdMergeWork merge merge-and-resolve mergeNow
    mergeQueue proposeSquashMessage rebase rejectMergeWork reportReadiness requestCorrection
    restartMergeQueue runMergeCommand setMergeBatchStart startMergeBatch stopMergeBatch
  `,
};

export const cakeOperationNames: ReadonlySet<string> = new Set(
  Object.entries(operations).flatMap(([topic, names]) =>
    names
      .trim()
      .split(/\s+/)
      .map((name) => `${topic}.${name}`),
  ),
);

/** Such as `artifacts.capture`, `artifacts.capture.help` or `artifacts.help`, which look like files. */
export function isCakeOperationReference(text: string) {
  const name = text.replace(/\.(?:help|output-schema)$/, "");
  return cakeOperationNames.has(name) || (name !== text && Object.hasOwn(operations, name));
}
