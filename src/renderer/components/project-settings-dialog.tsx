import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import type { FormEvent } from "react";
import { observer } from "r-state-tree/react";
import type { ProjectSettingsStore } from "../stores/ProjectSettingsStore";
import { Button } from "./ui/button";
import {
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Textarea } from "./ui/textarea";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { LabelSettings } from "./label-settings";
import {
  automaticBatchHelp,
  mergeBatchFields,
  mergeBatchLabels,
  mergeQueueModelHelp,
} from "../lib/merge-batch-settings";
import { mergeBatchStartLabels } from "../lib/merge-queue-status";
import { SettingsModelChoiceField } from "./settings-model-choice-field";
import { SettingsToggle } from "./settings/settings-toggle";
import { autoMergeScope } from "./auto-merge-toggle";
import { RadioGroup } from "./ui/radio-group";
import { ProjectIdentityFields } from "./project-identity-fields";
import { ProjectMergeWorkflowField } from "./project-merge-workflow-field";

const variables = [
  ["{projectPath}", "registered project directory"],
  ["{worktreePath}", "project directory inside the worktree"],
  ["{checkoutPath}", "worktree checkout root"],
  ["{worktreeName}", "generated or requested worktree name"],
  ["{branchName}", "full agent/… branch name"],
  ["{baseBranch}", "branch the worktree starts from"],
  ["{baseCommit}", "commit the worktree starts from"],
  ["{removeReason}", "discard, resolve or rollback (removal command only)"],
] as const;

export const ProjectSettingsDialog = observer(function ProjectSettingsDialog({
  store,
}: {
  store: ProjectSettingsStore;
}) {
  if (!store.projectPath) return null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void store.save();
  };

  return (
    <DialogBackdrop
      onClose={() => store.close()}
      aria-labelledby="project-settings-title"
      aria-describedby="project-settings-description"
    >
      <DialogContent className="flex max-h-[min(86vh,52rem)] max-w-[44rem] flex-col overflow-hidden p-0 phone:p-0">
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <DialogHeader className="shrink-0 border-b border-border/65 bg-sidebar/30 px-5 py-3.5">
            <DialogTitle id="project-settings-title">{store.projectName} settings</DialogTitle>
            <DialogDescription id="project-settings-description">
              Project identity, merge workflow, and personal settings.
            </DialogDescription>
          </DialogHeader>

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
            <SettingsSection titleId="project-general-title" title="General">
              <ProjectIdentityFields
                store={store.identity}
                path={store.projectPath}
                registered
                disabled={store.saving}
              />
            </SettingsSection>

            <ProjectMergeWorkflowField
              value={store.worktreeLanding}
              onChange={(value) => store.setWorktreeLanding(value)}
              disabled={store.saving}
            />

            {store.worktreeLanding === "merge" && (
              <SettingsGroup>
                <SettingsToggle
                  label="Auto-merge"
                  description={autoMergeScope(store.hasMergeQueue)}
                  checked={store.autoMergeEnabled}
                  disabled={store.saving}
                  onChange={(enabled) => store.setAutoMergeEnabled(enabled)}
                />
              </SettingsGroup>
            )}

            {store.worktreeLanding === "merge" && (
              <SettingsSection titleId="project-merge-queue-title" title="Merge queue">
                <SettingsGroup className="overflow-hidden">
                  <SettingsToggle
                    label="Use the merge queue"
                    description={
                      store.mergeCheckCommand.trim()
                        ? "Off merges each session directly, without the check command."
                        : "Needs a check command."
                    }
                    checked={store.hasMergeQueue}
                    disabled={store.saving || !store.mergeCheckCommand.trim()}
                    onChange={(enabled) => store.setMergeQueueEnabled(enabled)}
                  />

                  <label className="grid gap-1.5 px-3.5 py-3">
                    <span className="text-xs font-medium text-foreground">Check command</span>
                    <Textarea
                      font="mono"
                      rows={2}
                      maxLength={16_384}
                      spellCheck={false}
                      aria-label="Check command"
                      placeholder="pnpm install && pnpm test"
                      value={store.mergeCheckCommand}
                      onChange={(event) => store.setMergeCheckCommand(event.target.value)}
                      aria-describedby="merge-check-help"
                    />
                    <span
                      id="merge-check-help"
                      className="text-xs leading-relaxed text-muted-foreground"
                    >
                      Cake collects finished sessions and runs this once on all of them together, in
                      a separate checkout. They merge if it exits with code 0. The lines after a
                      line <code className="font-mono"># parallel</code> run at the same time. Blank
                      merges each session directly.
                    </span>
                  </label>

                  <label className="grid gap-1.5 px-3.5 py-3">
                    <span className="text-xs font-medium text-foreground">
                      Command after merging
                    </span>
                    <Textarea
                      font="mono"
                      rows={2}
                      maxLength={16_384}
                      spellCheck={false}
                      aria-label="Command after merging"
                      placeholder="pnpm install"
                      value={store.afterMergeCommand}
                      onChange={(event) => store.setAfterMergeCommand(event.target.value)}
                      aria-describedby="after-merge-help"
                    />
                    <span
                      id="after-merge-help"
                      className="text-xs leading-relaxed text-muted-foreground"
                    >
                      Runs in the project folder after each merge, in the background. Project Chat
                      is told if it fails.
                    </span>
                  </label>

                  {store.hasMergeQueue && (
                    <div className="grid gap-2 px-3.5 py-3">
                      <RadioGroup
                        label="Start batches"
                        value={store.mergeBatchStart}
                        options={(["automatic", "manual"] as const).map((value) => ({
                          value,
                          label: mergeBatchStartLabels[value],
                        }))}
                        onValueChange={(start) => store.setMergeBatchStart(start)}
                        disabled={store.saving}
                      />
                      {!store.collectsForMinutes && (
                        <p className="text-xs text-muted-foreground">
                          {store.mergeBatchStart === "manual"
                            ? "Nothing in the queue merges until you start a batch there or ask for one."
                            : "The merge manager starts batches."}
                        </p>
                      )}
                    </div>
                  )}

                  {mergeBatchFields.map((field) => (
                    <label
                      key={field}
                      className="flex items-center justify-between gap-4 px-3.5 py-3 phone:flex-wrap"
                    >
                      <div className="grid gap-0.5">
                        <span className="text-xs font-medium text-foreground">
                          {mergeBatchLabels[field]}
                        </span>
                        {field === "mergeBatchMinutes" && (
                          <span id="merge-minutes-help" className="text-xs text-muted-foreground">
                            {store.mergeManagerSessionId
                              ? "Not used while a merge manager decides."
                              : !store.collectsForMinutes
                                ? "Not used while you start batches."
                                : automaticBatchHelp}
                          </span>
                        )}
                        <span id={`${field}-problem`} className="text-xs text-destructive">
                          {store.mergeBatchProblems?.[field]}
                        </span>
                      </div>
                      <Input
                        aria-label={mergeBatchLabels[field]}
                        className="w-28 shrink-0 tabular-nums"
                        inputMode="numeric"
                        placeholder={field === "mergeBatchTriggerSessions" ? "Off" : undefined}
                        disabled={!store.collectsForMinutes}
                        value={store.mergeBatchTexts[field]}
                        onChange={(event) => store.setMergeBatchText(field, event.target.value)}
                        aria-invalid={store.mergeBatchProblems?.[field] !== undefined}
                        aria-describedby={
                          field === "mergeBatchMinutes"
                            ? `merge-minutes-help ${field}-problem`
                            : `${field}-problem`
                        }
                      />
                    </label>
                  ))}

                  <label className="flex items-center justify-between gap-4 px-3.5 py-3 phone:flex-wrap">
                    <div className="grid gap-0.5">
                      <span className="text-xs font-medium text-foreground">Merge manager</span>
                      <span id="merge-manager-help" className="text-xs text-muted-foreground">
                        A session that reviews finished work and decides what merges and when,
                        instead of the timer. Cake still checks every merge.
                        {store.mergeManagerSessionId !== "" &&
                          !store.mergeManagerClosed &&
                          " It only works when it gets a message, so ask it to schedule a repeating check-in."}
                      </span>
                      {(store.mergeManagerNeedsQueue || store.mergeManagerClosed) && (
                        <span id="merge-manager-problem" className="text-xs text-destructive">
                          {store.mergeManagerNeedsQueue
                            ? store.mergeCheckCommand.trim()
                              ? "A merge manager needs the merge queue. Switch it on, or choose None."
                              : "A merge manager needs a check command. Enter one, or choose None."
                            : "This session is closed, so nothing merges by itself. Choose an open one, or None."}
                        </span>
                      )}
                    </div>
                    <Select
                      aria-label="Merge manager"
                      className="w-52 shrink-0"
                      value={store.mergeManagerSessionId}
                      onChange={(event) => store.setMergeManager(event.target.value)}
                      aria-invalid={store.mergeManagerNeedsQueue || store.mergeManagerClosed}
                      aria-describedby="merge-manager-help merge-manager-problem"
                    >
                      <option value="">None</option>
                      {store.mergeManagerChoices.map(({ sessionId, title }) => (
                        <option key={sessionId} value={sessionId}>
                          {title}
                        </option>
                      ))}
                    </Select>
                  </label>

                  <SettingsModelChoiceField
                    id="setting-project-merge-queue-model"
                    options={store.mergeQueueModels}
                    value={store.mergeQueueModel}
                    fallback={store.mergeQueueModels.inherited}
                    inherited="All projects"
                    label="Agent model"
                    description={mergeQueueModelHelp}
                    disabled={store.saving}
                    onChange={(choice) => {
                      if (choice?.source !== "inherit") store.setMergeQueueModel(choice);
                    }}
                  />

                  <label className="flex items-center justify-between gap-4 px-3.5 py-3 phone:flex-wrap">
                    <div className="grid gap-0.5">
                      <span className="text-xs font-medium text-foreground">Check time limit</span>
                      <span id="merge-timeout-help" className="text-xs text-muted-foreground">
                        Minutes before the check is stopped. Nothing merges then.
                      </span>
                    </div>
                    <Input
                      aria-label="Check time limit in minutes"
                      className="w-28 shrink-0 tabular-nums"
                      inputMode="decimal"
                      value={store.mergeCheckTimeoutDraft}
                      onChange={(event) => store.setMergeCheckTimeout(event.target.value)}
                      aria-invalid={store.mergeCheckTimeoutSeconds === undefined}
                      aria-describedby="merge-timeout-help"
                    />
                  </label>
                </SettingsGroup>
              </SettingsSection>
            )}

            <SettingsSection titleId="project-browser-title" title="Browser">
              <SettingsGroup className="overflow-hidden">
                <label className="grid gap-1.5 px-3.5 py-3">
                  <span className="text-xs font-medium text-foreground">Home page</span>
                  <Input
                    aria-label="Home page"
                    maxLength={16_384}
                    spellCheck={false}
                    placeholder={store.inheritedHomeUrl}
                    value={store.browserDefaultUrl}
                    onChange={(event) => store.setBrowserDefaultUrl(event.target.value)}
                    aria-invalid={Boolean(store.browserHomeProblem)}
                    aria-describedby="project-browser-url-help"
                  />
                  <span
                    id="project-browser-url-help"
                    className="text-xs leading-relaxed text-muted-foreground"
                  >
                    Opens in this project’s new browser pages and from the Home button. Leave blank
                    to use the home page for all projects.
                  </span>
                  {store.browserHomeProblem && (
                    <span role="alert" className="text-xs text-destructive">
                      {store.browserHomeProblem}
                    </span>
                  )}
                </label>
              </SettingsGroup>
            </SettingsSection>

            <SettingsSection titleId="project-instructions-title" title="Instructions">
              <SettingsGroup className="overflow-hidden">
                <label className="grid gap-1.5 px-3.5 py-3">
                  <span className="text-xs font-medium text-foreground">
                    Project Chat instructions
                  </span>
                  <Textarea
                    rows={4}
                    maxLength={16_384}
                    placeholder="How should this project’s permanent Project Chat help you?"
                    aria-label="Project Chat instructions"
                    value={store.projectChatInstructions}
                    onChange={(event) => store.setProjectChatInstructions(event.target.value)}
                    aria-describedby="project-chat-instructions-help"
                  />
                  <span
                    id="project-chat-instructions-help"
                    className="text-xs leading-relaxed text-muted-foreground"
                  >
                    Only for this project’s permanent Project Chat. Never added to coding Project
                    Sessions or global Cake Chat.
                  </span>
                </label>

                <label className="grid gap-1.5 px-3.5 py-3">
                  <span className="text-xs font-medium text-foreground">
                    Project Session instructions
                  </span>
                  <Textarea
                    rows={4}
                    maxLength={16_384}
                    placeholder="How should the agent work on this project?"
                    aria-label="Project Session instructions"
                    value={store.customInstructions}
                    onChange={(event) => store.setCustomInstructions(event.target.value)}
                    aria-describedby="project-custom-instructions-help"
                  />
                  <span
                    id="project-custom-instructions-help"
                    className="text-xs leading-relaxed text-muted-foreground"
                  >
                    Used in this project’s sessions but not in its Project Chat. Saved only in this
                    copy of Cake.
                  </span>
                </label>
              </SettingsGroup>
            </SettingsSection>

            <SettingsSection titleId="project-worktrees-title" title="Managed worktrees">
              <SettingsGroup className="overflow-hidden">
                <label className="grid gap-1.5 px-3.5 py-3">
                  <span className="text-xs font-medium text-foreground">
                    Worktree creation command
                  </span>
                  <Textarea
                    font="mono"
                    rows={2}
                    maxLength={16_384}
                    spellCheck={false}
                    aria-label="Worktree creation command"
                    placeholder="git worktree add {checkoutPath} {branchName}"
                    value={store.worktreeCreateCommand}
                    onChange={(event) => store.setWorktreeCreateCommand(event.target.value)}
                    aria-describedby="worktree-command-help"
                  />
                  <span
                    id="worktree-command-help"
                    className="text-xs leading-relaxed text-muted-foreground"
                  >
                    Checks out {"{branchName}"} (created at {"{baseCommit}"}) in a new worktree.
                    Blank runs the placeholder command.
                  </span>
                </label>

                <label className="grid gap-1.5 px-3.5 py-3">
                  <span className="text-xs font-medium text-foreground">Setup commands</span>
                  <Textarea
                    font="mono"
                    rows={4}
                    maxLength={65_536}
                    spellCheck={false}
                    placeholder={
                      "pnpm install\n# or: ln -s {projectPath}/node_modules {worktreePath}/node_modules"
                    }
                    aria-label="Setup commands"
                    value={store.worktreeSetupCommands}
                    onChange={(event) => store.setWorktreeSetupCommands(event.target.value)}
                    aria-describedby="worktree-setup-help"
                  />
                  <span
                    id="worktree-setup-help"
                    className="text-xs leading-relaxed text-muted-foreground"
                  >
                    Runs once in {"{worktreePath}"} after creation, before the session starts.
                  </span>
                </label>

                <label className="grid gap-1.5 px-3.5 py-3">
                  <span className="text-xs font-medium text-foreground">
                    Worktree removal command
                  </span>
                  <Textarea
                    font="mono"
                    rows={2}
                    maxLength={16_384}
                    spellCheck={false}
                    aria-label="Worktree removal command"
                    placeholder="git worktree remove {checkoutPath}"
                    value={store.worktreeRemoveCommand}
                    onChange={(event) => store.setWorktreeRemoveCommand(event.target.value)}
                    aria-describedby="worktree-remove-help"
                  />
                  <span
                    id="worktree-remove-help"
                    className="text-xs leading-relaxed text-muted-foreground"
                  >
                    Removes a discarded, resolved, or failed worktree at {"{checkoutPath}"}. Do not
                    force it when {"{removeReason}"} is resolve. Blank runs the placeholder command.
                  </span>
                </label>

                <label className="flex items-center justify-between gap-4 px-3.5 py-3 phone:flex-wrap">
                  <div className="grid gap-0.5">
                    <span className="text-xs font-medium text-foreground">
                      Worktree command timeout
                    </span>
                    <span id="worktree-timeout-help" className="text-xs text-muted-foreground">
                      Seconds before a creation, setup, or removal command is stopped.
                    </span>
                  </div>
                  <Input
                    aria-label="Worktree command timeout in seconds"
                    className="w-28 shrink-0 tabular-nums"
                    inputMode="numeric"
                    placeholder="No limit"
                    value={store.worktreeCommandTimeout}
                    onChange={(event) => store.setWorktreeCommandTimeout(event.target.value)}
                    aria-invalid={store.worktreeCommandTimeoutSeconds === undefined}
                    aria-describedby="worktree-timeout-help"
                  />
                </label>

                <label className="grid gap-1.5 px-3.5 py-3">
                  <span className="text-xs font-medium text-foreground">Setup instructions</span>
                  <Textarea
                    rows={3}
                    maxLength={16_384}
                    placeholder="Dependencies are not installed in fresh worktrees. Run pnpm install only if you need them."
                    value={store.worktreeSetupInstructions}
                    onChange={(event) => store.setWorktreeSetupInstructions(event.target.value)}
                    aria-describedby="worktree-setup-instructions-help"
                  />
                  <span
                    id="worktree-setup-instructions-help"
                    className="text-xs leading-relaxed text-muted-foreground"
                  >
                    Added to the agent prompt for sessions running in a Cake-managed worktree.
                  </span>
                </label>

                <div className="bg-muted/25 px-3.5 py-3">
                  <h4 className="text-xs font-medium text-foreground">Available variables</h4>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    Commands run with /bin/sh in {"{projectPath}"}. Values are shell-quoted
                    automatically; leave variables unquoted.
                  </p>
                  <dl className="mt-2.5 grid grid-cols-[max-content_1fr] items-baseline gap-x-3 gap-y-1.5 text-xs text-muted-foreground phone:grid-cols-1 phone:break-words">
                    {variables.map(([name, description]) => (
                      <div key={name} className="contents">
                        <dt>
                          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                            {name}
                          </code>
                        </dt>
                        <dd>{description}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              </SettingsGroup>
            </SettingsSection>

            <LabelSettings
              store={store}
              title="Project-specific labels"
              description="Add labels only this project needs. Global labels remain available here too. Changes save immediately."
              placeholder="New project label"
            />

            {store.error && (
              <p role="alert" className="text-xs text-destructive">
                {store.error}
              </p>
            )}
          </div>

          <DialogFooter className="mt-0 shrink-0 items-center justify-between border-t border-border/65 bg-sidebar/30 px-5 py-3 phone:flex-wrap phone:gap-3">
            <Button
              type="button"
              variant="ghost"
              onClick={() => store.resetDefaults()}
              disabled={store.saving}
            >
              Restore worktree defaults
            </Button>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => store.close()}
                disabled={store.saving}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={!store.canSave}>
                {store.saving ? "Saving…" : "Save settings"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </DialogBackdrop>
  );
});
