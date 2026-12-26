import { Store, observable, child, createStore } from "r-state-tree";
import {
  defaultProjectSettings,
  type ProjectSettings,
  type SessionLabelColor,
  type SessionLabelMutation,
} from "../../contracts/application/application-data";
import { ProjectIdentityStore } from "./ProjectIdentityStore";
import { validateSessionLabelName } from "../../utils/session-label-name";
import { ClientContext } from "./context/ClientContext";
import { describeError } from "../lib/error-details";
import { browserHomeProblem, browserHomeUrl } from "../../contracts/browser/browser-address";
import { BrowserPreferencesContext } from "./context/BrowserPreferencesContext";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";

/** Owns the project-settings dialog draft and its serialized save workflow. */
export class ProjectSettingsStore extends Store {
  projectPath: string | undefined;
  worktreeCreateCommand = "";
  worktreeSetupCommands = "";
  worktreeSetupInstructions = "";
  worktreeRemoveCommand = "";
  /** Text-field draft; blank or 0 waits indefinitely. */
  worktreeCommandTimeout = "";
  worktreeLanding: ProjectSettings["worktreeLanding"] = "merge";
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
    const text = this.worktreeCommandTimeout.trim();
    if (!text) return 0;
    const seconds = Number(text);
    return Number.isInteger(seconds) && seconds >= 0 && seconds <= 86_400 ? seconds : undefined;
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
    this.customInstructions = settings.customInstructions;
    this.projectChatInstructions = settings.projectChatInstructions;
    this.browserDefaultUrl = settings.browserDefaultUrl ?? "";
    this.identity.reset(this.projectName, settings.icon);
    this.error = undefined;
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
    const path = this.projectPath;
    const settings: ProjectSettings = {
      worktreeCreateCommand: this.worktreeCreateCommand.trim(),
      worktreeSetupCommands: this.worktreeSetupCommands.trim(),
      worktreeSetupInstructions: this.worktreeSetupInstructions.trim(),
      worktreeRemoveCommand: this.worktreeRemoveCommand.trim(),
      worktreeCommandTimeoutSeconds: timeout,
      worktreeLanding: this.worktreeLanding,
      customInstructions: this.customInstructions,
      projectChatInstructions: this.projectChatInstructions,
      browserDefaultUrl: this.browserDefaultUrl.trim(),
      ...(this.identity.icon ? { icon: this.identity.icon } : undefined),
    };
    this.saving = true;
    this.error = undefined;
    try {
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
