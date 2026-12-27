import { AutomationNotesStore } from "./AutomationNotesStore";
import { Store, child, createStore } from "r-state-tree";
import type {
  Automation,
  AutomationContext,
  AutomationDefinition,
  AutomationId,
  AutomationRun,
} from "../../contracts/automations/automation-data";
import type { AutomationTriggerResult } from "../../contracts/automations/automation-control";
import type { WaitingMessages } from "../models/WaitingMessages";
import {
  ScheduledMessageInteractionStore,
  type ScheduledMessageCapabilities,
} from "./ScheduledMessageInteractionStore";
import type { AutomationCatalog } from "../models/AutomationCatalog";
import { AutomationEditorStore } from "./AutomationEditorStore";
import { AutomationHistoryStore } from "./AutomationHistoryStore";
import { ClientContext } from "./context/ClientContext";

/** Management/status hub workflow, distinct from independently living run conversations. */
export class AutomationsStore extends Store<{
  catalog: AutomationCatalog;
  waiting: WaitingMessages;
  projectPathOf(sessionId: string): string | undefined;
  modelName: ScheduledMessageCapabilities["modelName"];
  openRun?(run: AutomationRun): void;
}> {
  project: AutomationContext | undefined;
  state: "active" | "paused" | "suspended" | "archived" | undefined;
  runningOnly = false;
  globalHistory = false;
  selectedId: AutomationId | undefined;
  tab: "definition" | "runs" | "notes" = "definition";
  changing = false;
  error: string | undefined;
  lastTrigger: AutomationTriggerResult | undefined;
  archiveConfirmationId: AutomationId | undefined;
  private get client() {
    return ClientContext.consume(this)!;
  }
  get catalog() {
    return this.props.catalog;
  }

  @child get editor(): AutomationEditorStore {
    return createStore(AutomationEditorStore);
  }
  /** What waits in chats of the chosen project. */
  @child get waiting(): ScheduledMessageInteractionStore {
    return createStore(ScheduledMessageInteractionStore, {
      capabilities: {
        messages: () => {
          const { project } = this;
          const { messages } = this.props.waiting;
          if (!project) return messages;
          const projectPath = project._tag === "Project" ? project.projectPath : undefined;
          return messages.filter(
            ({ targetSessionId }) => this.props.projectPathOf(targetSessionId) === projectPath,
          );
        },
        cancel: (id) => this.client.scheduledMessages.cancel(id, { signal: this.signal }),
        ...(this.props.modelName ? { modelName: this.props.modelName } : null),
      },
    });
  }
  @child get history(): AutomationHistoryStore {
    return createStore(AutomationHistoryStore);
  }
  @child get notes(): AutomationNotesStore {
    return createStore(AutomationNotesStore);
  }
  get filtered() {
    const context = this.project;
    return this.catalog.automations.filter(
      (item) =>
        (!this.runningOnly || item.activity.runningSessions > 0) &&
        (!this.state || item.state._tag === this.state) &&
        (!context ||
          (context._tag === "Global"
            ? item.context._tag === "Global"
            : item.context._tag === "Project" && item.context.projectPath === context.projectPath)),
    );
  }
  get runningAutomationCount() {
    return this.catalog.automations.filter((item) => item.activity.runningSessions > 0).length;
  }
  setProject(project: AutomationContext | undefined) {
    this.project = project;
  }
  setState(state: AutomationsStore["state"]) {
    this.state = state;
    this.runningOnly = false;
  }
  showRunning() {
    this.state = undefined;
    this.runningOnly = true;
  }
  async showGlobalHistory() {
    this.showOverview();
    this.globalHistory = true;
    this.history.select(undefined);
    await this.history.load();
  }
  showOverview() {
    this.globalHistory = false;
    this.selectedId = undefined;
    this.notes.select(undefined);
    this.editor.close();
    this.archiveConfirmationId = undefined;
  }

  async select(automationId: AutomationId) {
    this.globalHistory = false;
    this.selectedId = automationId;
    this.tab = "definition";
    this.lastTrigger = undefined;
    this.archiveConfirmationId = undefined;
    this.history.select(automationId);
    this.notes.select(automationId);
    await this.editor.open(automationId);
  }

  beginCreate(definition: AutomationDefinition) {
    this.globalHistory = false;
    this.selectedId = undefined;
    this.tab = "definition";
    this.archiveConfirmationId = undefined;
    this.lastTrigger = undefined;
    this.history.select(undefined);
    this.notes.select(undefined);
    this.editor.beginCreate(definition);
  }

  async save() {
    const automation = await this.editor.save();
    if (!automation || this.editor.automation?.id !== automation.id) return;
    this.selectedId = automation.id;
    this.history.select(automation.id);
    this.notes.select(automation.id);
  }

  async showTab(tab: AutomationsStore["tab"]) {
    this.tab = tab;
    if (tab === "notes") await this.notes.load();
    if (tab === "runs" && !this.history.loaded) await this.history.load();
  }

  async pause(automationId: AutomationId) {
    return this.change(() =>
      this.client.automations.pause({ automationId }, { signal: this.signal }),
    );
  }
  async activate(automationId: AutomationId) {
    return this.change(() =>
      this.client.automations.activate({ automationId }, { signal: this.signal }),
    );
  }
  async runNow(automationId: AutomationId) {
    return this.change(async () => {
      const result = await this.client.automations.trigger(
        { automationId },
        { signal: this.signal },
      );
      if (this.signal.aborted) return;
      this.lastTrigger = result;
      if (result._tag === "started" && this.props.openRun) {
        const page = await this.client.automations.history(
          { automationId, limit: 20 },
          { signal: this.signal },
        );
        const run = page.runs.find((run) => run.id === result.runId);
        if (!this.signal.aborted && run) this.props.openRun(run);
      }
      if (this.history.automationId === automationId && this.history.loaded)
        await this.history.load();
    });
  }

  /** A running definition requires an explicit let-finish/stop decision. No implicit stopping. */
  async requestArchive(automationId: AutomationId) {
    if (
      this.catalog.automations.find((item) => item.id === automationId)?.activity.runningSessions
    ) {
      this.archiveConfirmationId = automationId;
      return false;
    }
    return this.archive(automationId, "let-finish");
  }
  dismissArchiveConfirmation() {
    this.archiveConfirmationId = undefined;
  }
  async archive(automationId: AutomationId, runningSessions: "let-finish" | "stop") {
    return this.change(async () => {
      try {
        await this.client.automations.archive(
          { automationId, runningSessions },
          { signal: this.signal },
        );
      } finally {
        // An error is shown on the page behind the question.
        if (!this.signal.aborted) this.archiveConfirmationId = undefined;
      }
    });
  }

  private async change(command: () => Promise<Automation | void>) {
    if (this.changing) return false;
    this.changing = true;
    this.error = undefined;
    try {
      await command();
      return !this.signal.aborted;
    } catch (error) {
      if (!this.signal.aborted) this.error = error instanceof Error ? error.message : String(error);
      return false;
    } finally {
      if (!this.signal.aborted) this.changing = false;
    }
  }
}
