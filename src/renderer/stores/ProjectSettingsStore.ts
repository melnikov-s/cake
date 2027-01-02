import { Store, observable, child, createStore } from "r-state-tree";
import {
  defaultProjectSettings,
  type MergeBatchStart,
  type ProjectSettings,
  type SessionLabelColor,
  type SessionLabelMutation,
} from "../../contracts/application/application-data";
import {
  isPiSelection,
  type MergeQueueModelChoice,
} from "../../contracts/model-presets/cake-model-selection";
import type { ModelChoiceOptions } from "./model-choice-options";
import { ProjectIdentityStore } from "./ProjectIdentityStore";
import { validateSessionLabelName } from "../../utils/session-label-name";
import { ClientContext } from "./context/ClientContext";
import { describeError } from "../lib/error-details";
import {
  mergeBatchTexts,
  readMergeBatchTexts,
  wholeNumber,
  type MergeBatchField,
  type MergeBatchTexts,
} from "../lib/merge-batch-settings";
import { browserHomeProblem, browserHomeUrl } from "../../contracts/browser/browser-address";
import { BrowserPreferencesContext } from "./context/BrowserPreferencesContext";
import { SessionMetadataContext } from "./context/SessionMetadataContext";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";

/** Owns the project-settings dialog draft and its serialized save workflow. */
export class ProjectSettingsStore extends Store<{
  autoMergeEnabled(projectPath: string): boolean;
  /** What the model setting offers, and what applies while the project does not choose. */
  mergeQueueModels(): ModelChoiceOptions & { readonly inherited: MergeQueueModelChoice };
}> {
  projectPath: string | undefined;
  worktreeCreateCommand = "";
  worktreeSetupCommands = "";
  worktreeSetupInstructions = "";
  worktreeRemoveCommand = "";
  /** Text-field draft; blank or 0 waits indefinitely. */
  worktreeCommandTimeout = "";
  worktreeLanding: ProjectSettings["worktreeLanding"] = "merge";
  autoMergeEnabled = false;
  /** Kept while there is no check command, without which there is no queue. */
  mergeQueueEnabled = true;
  mergeCheckCommand = "";
  afterMergeCommand = "";
  mergeBatchTexts: MergeBatchTexts = mergeBatchTexts(defaultProjectSettings());
  /** Text-field draft in minutes. */
  mergeCheckTimeoutDraft = "";
  mergeBatchStart: MergeBatchStart = "automatic";
  /** Undefined follows the setting for all projects. */
  mergeQueueModel: MergeQueueModelChoice | undefined;
  /** Empty lets the queue's timer decide. */
  mergeManagerSessionId = "";
  customInstructions = "";
  projectChatInstructions = "";
  browserDefaultUrl = "";
  @child get identity(): ProjectIdentityStore {
    return createStore(ProjectIdentityStore);
  }
  saving = false;
  addingLabel = false;
  private readonly pendingLabelIds = observable(new Set<string>());
  error: string | undefined;

  get client() {
    return ClientContext.consume(this)!;
  }

  private get projects() {
    return ProjectCatalogContext.consume(this)!;
  }

  get projectName() {
    return this.projectPath ? this.projects.nameForPath(this.projectPath) : "Project";
  }

  get worktreeCommandTimeoutSeconds() {
    return wholeNumber(this.worktreeCommandTimeout.trim() || "0", 0, 86_400);
  }

  /** Only while they decide anything. */
  get mergeBatchProblems() {
    return this.collectsForMinutes ? readMergeBatchTexts(this.mergeBatchTexts).problems : undefined;
  }

  get mergeCheckTimeoutSeconds() {
    const seconds = Math.round(Number(this.mergeCheckTimeoutDraft) * 60);
    return seconds >= 1 && seconds <= 86_400 ? seconds : undefined;
  }

  /** The queue's fields only show for projects that merge with Cake. */
  private get mergeQueueValid() {
    return (
      this.worktreeLanding !== "merge" ||
      (!Object.values(this.mergeBatchProblems ?? {}).some(Boolean) &&
        this.mergeCheckTimeoutSeconds !== undefined &&
        !this.mergeManagerNeedsQueue)
    );
  }

  get mergeQueueModels() {
    return this.props.mergeQueueModels();
  }

  get hasMergeQueue() {
    return this.mergeQueueEnabled && this.mergeCheckCommand.trim() !== "";
  }

  /** The timer starts batches: neither the user nor a merge manager does. */
  get collectsForMinutes() {
    return this.mergeManagerSessionId === "" && this.mergeBatchStart === "automatic";
  }

  /** Nothing could merge. */
  get mergeManagerNeedsQueue() {
    return this.mergeManagerSessionId !== "" && !this.hasMergeQueue;
  }

  /** The chosen session cannot decide any more, so finished work only waits. */
  get mergeManagerClosed() {
    return (
      this.mergeManagerSessionId !== "" &&
      !this.openSessions.some((item) => item.sessionId === this.mergeManagerSessionId)
    );
  }

  private get openSessions() {
    return this.projectPath
      ? SessionMetadataContext.consume(this)!.openSessions(this.projectPath)
      : [];
  }

  private get savedAutoMerge() {
    return this.projectPath !== undefined && this.props.autoMergeEnabled(this.projectPath);
  }

  private get savedMergeManager() {
    return (this.projectPath && this.projects.find(this.projectPath)?.mergeManagerSessionId) || "";
  }

  /** Open sessions, and the saved one also after it closed. */
  get mergeManagerChoices() {
    const open = this.openSessions.map(({ sessionId, title }) => ({ sessionId, title }));
    const saved = this.savedMergeManager;
    return !saved || open.some((item) => item.sessionId === saved)
      ? open
      : [{ sessionId: saved, title: "Closed session" }, ...open];
  }

  private get savedHomeUrl() {
    return (
      (this.projectPath && this.projects.find(this.projectPath)?.settings.browserDefaultUrl) || ""
    );
  }

  /** An address saved before addresses were checked stays until it is edited. */
  get browserHomeProblem() {
    const url = this.browserDefaultUrl.trim();
    return url === this.savedHomeUrl ? undefined : browserHomeProblem(url);
  }

  /** What a blank home page uses. */
  get inheritedHomeUrl() {
    return browserHomeUrl(undefined, BrowserPreferencesContext.consume(this)!.homeUrl);
  }

  get canSave() {
    return Boolean(
      this.projectPath &&
      this.worktreeCommandTimeoutSeconds !== undefined &&
      this.mergeQueueValid &&
      !this.browserHomeProblem &&
      !this.saving &&
      this.identity.valid &&
      !this.identity.busy,
    );
  }

  get labels() {
    return this.projectPath ? (this.projects.find(this.projectPath)?.workflow.labels ?? []) : [];
  }

  labelPending(labelId: string) {
    return this.pendingLabelIds.has(labelId);
  }

  open(projectPath: string) {
    if (this.saving) return;
    const settings = this.projects.find(projectPath)?.settings ?? defaultProjectSettings();
    this.projectPath = projectPath;
    this.worktreeCreateCommand = settings.worktreeCreateCommand;
    this.worktreeSetupCommands = settings.worktreeSetupCommands;
    this.worktreeSetupInstructions = settings.worktreeSetupInstructions;
    this.applyWorktreeLifecycle(settings);
    this.mergeCheckCommand = settings.mergeCheckCommand;
    this.afterMergeCommand = settings.afterMergeCommand;
    this.mergeBatchTexts = mergeBatchTexts(settings);
    this.autoMergeEnabled = this.savedAutoMerge;
    this.mergeQueueEnabled = settings.mergeQueueEnabled;
    this.mergeBatchStart = settings.mergeBatchStart;
    this.mergeQueueModel = this.projects.find(projectPath)?.mergeQueueModel;
    this.mergeCheckTimeoutDraft = String(
      // Two decimals are enough to get back any whole number of seconds that an agent set.
      Number((settings.mergeCheckTimeoutSeconds / 60).toFixed(2)),
    );
    this.mergeManagerSessionId = this.savedMergeManager;
    this.customInstructions = settings.customInstructions;
    this.projectChatInstructions = settings.projectChatInstructions;
    this.browserDefaultUrl = settings.browserDefaultUrl ?? "";
    this.identity.reset(this.projectName, settings.icon);
    this.error = undefined;
    this.loadModelOwners();
  }

  /** Only a choice that names an integration needs to know whether it can run. */
  private loadModelOwners() {
    const { presets, catalog, inherited } = this.mergeQueueModels;
    const named = [this.mergeQueueModel, inherited].map((choice) =>
      choice?.source === "model" ? choice.model : undefined,
    );
    if ([...named, ...presets.presets].some((selection) => !isPiSelection(selection)))
      void catalog.integrations.ensureLoaded();
  }

  close() {
    if (!this.saving) {
      this.identity.cancel();
      this.projectPath = undefined;
    }
  }

  setWorktreeCreateCommand(command: string) {
    this.worktreeCreateCommand = command;
  }

  setWorktreeSetupCommands(commands: string) {
    this.worktreeSetupCommands = commands;
  }

  setWorktreeSetupInstructions(instructions: string) {
    this.worktreeSetupInstructions = instructions;
  }

  setWorktreeRemoveCommand(command: string) {
    this.worktreeRemoveCommand = command;
  }

  setWorktreeCommandTimeout(seconds: string) {
    this.worktreeCommandTimeout = seconds;
  }

  setWorktreeLanding(landing: ProjectSettings["worktreeLanding"]) {
    this.worktreeLanding = landing;
  }

  setAutoMergeEnabled(enabled: boolean) {
    this.autoMergeEnabled = enabled;
  }

  setMergeQueueEnabled(enabled: boolean) {
    this.mergeQueueEnabled = enabled;
  }

  setMergeCheckCommand(command: string) {
    this.mergeCheckCommand = command;
  }

  setAfterMergeCommand(command: string) {
    this.afterMergeCommand = command;
  }

  setMergeBatchText(field: MergeBatchField, text: string) {
    this.mergeBatchTexts = { ...this.mergeBatchTexts, [field]: text };
  }

  setMergeBatchStart(start: MergeBatchStart) {
    this.mergeBatchStart = start;
  }

  setMergeQueueModel(choice: MergeQueueModelChoice | undefined) {
    this.mergeQueueModel = choice;
  }

  setMergeManager(sessionId: string) {
    this.mergeManagerSessionId = sessionId;
  }

  setMergeCheckTimeout(minutes: string) {
    this.mergeCheckTimeoutDraft = minutes;
  }

  private applyWorktreeLifecycle(settings: ProjectSettings) {
    this.worktreeRemoveCommand = settings.worktreeRemoveCommand;
    this.worktreeCommandTimeout = settings.worktreeCommandTimeoutSeconds
      ? String(settings.worktreeCommandTimeoutSeconds)
      : "";
    this.worktreeLanding = settings.worktreeLanding;
  }

  setCustomInstructions(instructions: string) {
    this.customInstructions = instructions;
  }

  setProjectChatInstructions(instructions: string) {
    this.projectChatInstructions = instructions;
  }

  setBrowserDefaultUrl(url: string) {
    this.browserDefaultUrl = url;
  }

  resetDefaults() {
    const settings = defaultProjectSettings();
    this.worktreeCreateCommand = settings.worktreeCreateCommand;
    this.worktreeSetupCommands = settings.worktreeSetupCommands;
    this.worktreeSetupInstructions = settings.worktreeSetupInstructions;
    const landing = this.worktreeLanding;
    this.applyWorktreeLifecycle(settings);
    this.worktreeLanding = landing;
    this.error = undefined;
  }

  async addLabel(name: string, color: SessionLabelColor) {
    const validation = validateSessionLabelName(name);
    if (!validation.ok || !this.projectPath || this.addingLabel) {
      if (!validation.ok) this.error = validation.message;
      return false;
    }
    this.addingLabel = true;
    try {
      return await this.mutateLabel({
        _tag: "AddLabel",
        label: { id: crypto.randomUUID(), name: validation.name, color },
      });
    } finally {
      this.addingLabel = false;
    }
  }

  async updateLabel(labelId: string, input: { name?: string; color?: SessionLabelColor }) {
    const validation = input.name === undefined ? undefined : validateSessionLabelName(input.name);
    if (validation && !validation.ok) {
      this.error = validation.message;
      return false;
    }
    return this.mutatePendingLabel(labelId, {
      _tag: "UpdateLabel",
      labelId: labelId,
      ...(validation ? { name: validation.name } : undefined),
      ...(input.color ? { color: input.color } : undefined),
    });
  }

  moveLabel(labelId: string, index: number) {
    return this.mutatePendingLabel(labelId, { _tag: "MoveLabel", labelId, index });
  }

  deleteLabel(labelId: string) {
    return this.mutatePendingLabel(labelId, { _tag: "DeleteLabel", labelId });
  }

  private async mutatePendingLabel(labelId: string, mutation: SessionLabelMutation) {
    if (this.pendingLabelIds.has(labelId)) return false;
    this.pendingLabelIds.add(labelId);
    try {
      return await this.mutateLabel(mutation);
    } finally {
      this.pendingLabelIds.delete(labelId);
    }
  }

  private async mutateLabel(mutation: SessionLabelMutation) {
    if (!this.projectPath || this.signal.aborted) return false;
    this.error = undefined;
    try {
      await this.client.projectWorkflow.mutate(
        { projectPath: this.projectPath, mutation },
        { signal: this.signal },
      );
      return !this.signal.aborted;
    } catch (error) {
      if (!this.signal.aborted) this.error = describeError(error).message;
      return false;
    }
  }

  async save() {
    const timeout = this.worktreeCommandTimeoutSeconds;
    if (!this.canSave || !this.projectPath || timeout === undefined) return false;
    const saved = this.projects.find(this.projectPath)?.settings ?? defaultProjectSettings();
    const path = this.projectPath;
    const settings: ProjectSettings = {
      worktreeCreateCommand: this.worktreeCreateCommand.trim(),
      worktreeSetupCommands: this.worktreeSetupCommands.trim(),
      worktreeSetupInstructions: this.worktreeSetupInstructions.trim(),
      worktreeRemoveCommand: this.worktreeRemoveCommand.trim(),
      worktreeCommandTimeoutSeconds: timeout,
      worktreeLanding: this.worktreeLanding,
      mergeQueueEnabled: this.mergeQueueEnabled,
      mergeBatchStart: this.mergeBatchStart,
      mergeCheckCommand: this.mergeCheckCommand.trim(),
      afterMergeCommand: this.afterMergeCommand.trim(),
      mergeBatchMinutes: saved.mergeBatchMinutes,
      mergeBatchTriggerSessions: saved.mergeBatchTriggerSessions,
      ...readMergeBatchTexts(this.mergeBatchTexts).values,
      mergeCheckTimeoutSeconds: this.mergeCheckTimeoutSeconds ?? saved.mergeCheckTimeoutSeconds,
      ...(this.mergeQueueModel ? { mergeQueueModel: this.mergeQueueModel } : null),
      customInstructions: this.customInstructions,
      projectChatInstructions: this.projectChatInstructions,
      browserDefaultUrl: this.browserDefaultUrl.trim(),
      ...(this.identity.icon ? { icon: this.identity.icon } : undefined),
    };
    this.saving = true;
    this.error = undefined;
    try {
      const autoMerge =
        this.worktreeLanding === "merge" && this.autoMergeEnabled !== this.savedAutoMerge
          ? this.autoMergeEnabled
          : undefined;
      // First, so that nothing saved below lets work merge that the user wants to merge.
      if (autoMerge === false)
        await this.client.managedWorktrees.setAutoMerge(path, false, { signal: this.signal });
      // First, so that a check command saved below never starts the timer of a managed project.
      if (this.worktreeLanding === "merge" && this.mergeManagerSessionId !== this.savedMergeManager)
        await this.client.managedWorktrees.setMergeManager(
          path,
          this.mergeManagerSessionId || null,
          { signal: this.signal },
        );
      const name = this.identity.name.trim();
      if (name === this.projectName)
        await this.client.workspaces.setProjectSettings(path, settings, { signal: this.signal });
      else
        await this.client.workspaces.setProjectSettings(
          path,
          settings,
          { signal: this.signal },
          name,
        );
      // Last, so that the first merge already follows the settings above.
      if (autoMerge)
        await this.client.managedWorktrees.setAutoMerge(path, true, { signal: this.signal });
      if (this.signal.aborted) return false;
      this.projectPath = undefined;
      return true;
    } catch (error) {
      if (!this.signal.aborted) this.error = describeError(error).message;
      return false;
    } finally {
      if (!this.signal.aborted) this.saving = false;
    }
  }
}
