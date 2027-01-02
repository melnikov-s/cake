import { AutomationNotesStore } from "./AutomationNotesStore";
import { Store, child, createStore } from "r-state-tree";
import type {
  Automation,
  AutomationId,
  AutomationRun,
} from "../../contracts/automations/automation-data";
import { contextProjectPath } from "../../contracts/automations/automation-data";
import type { AutomationTriggerResult } from "../../contracts/automations/automation-control";
import type { WaitingMessages } from "../models/WaitingMessages";
import {
  ScheduledMessageInteractionStore,
  type ScheduledMessageCapabilities,
} from "./ScheduledMessageInteractionStore";
import {
  automationAttention,
  automationEntry,
  automationSigns,
  groupEntries,
  sortEntries,
} from "../lib/automation-groups";
import type { AutomationCatalog } from "../models/AutomationCatalog";
import { AutomationEditorStore } from "./AutomationEditorStore";
import { AutomationHistoryStore } from "./AutomationHistoryStore";
import { ClientContext } from "./context/ClientContext";

type AutomationPane = "runs" | "task" | "notes";

/** What the Automations tab lists and opens, and the unsaved definition in the form. */
export class AutomationsStore extends Store<{
  catalog: AutomationCatalog;
  waiting: WaitingMessages;
  /** The project whose tab this is. Without one it lists the automations of all projects. */
  projectPath(): string | undefined;
  /** Whether the tab shows, and so needs fresh history. */
  visible(): boolean;
  projectPathOf(sessionId: string): string | undefined;
  modelName: ScheduledMessageCapabilities["modelName"];
  openRun?(run: AutomationRun): void;
}> {
  query = "";
  showingArchived = false;
  /** The runs of everything that the tab lists, in place of the list. */
  private historyChosen = false;
  private selectedId: AutomationId | undefined;
  pane: AutomationPane = "runs";
  /** The saved definition of the opened automation. */
  detail: Automation | undefined;
  detailError: string | undefined;
  private detailRequest: AbortController | undefined;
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

  constructor(props: AutomationsStore["props"]) {
    super(props);
    // The catalog's revision changes with every run and edit, and carries no runs or definition.
    this.reaction(
      () => this.freshness,
      (freshness) => {
        if (freshness !== undefined) void this.refresh();
      },
    );
    this.effect(() => () => this.detailRequest?.abort());
  }

  @child get editor(): AutomationEditorStore {
    return createStore(AutomationEditorStore);
  }
  /** What waits in chats of the project, or in all chats. */
  @child get waiting(): ScheduledMessageInteractionStore {
    return createStore(ScheduledMessageInteractionStore, {
      capabilities: {
        messages: () => {
          const projectPath = this.props.projectPath();
          const { messages } = this.props.waiting;
          if (projectPath === undefined) return messages;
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

  private get allEntries() {
    const { automations, unresolvedSessions } = this.catalog;
    return automations.map((automation) => automationEntry(automation, unresolvedSessions));
  }
  /** Everything that the tab is about, whatever the search says. */
  get entries() {
    const projectPath = this.props.projectPath();
    return projectPath === undefined
      ? this.allEntries
      : this.allEntries.filter(
          ({ automation }) => contextProjectPath(automation.context) === projectPath,
        );
  }
  get signs() {
    return automationSigns(this.entries);
  }
  private get found() {
    const query = this.query.trim().toLowerCase();
    return this.entries.filter(({ automation }) => automation.name.toLowerCase().includes(query));
  }
  /** The groups of a project's tab, without the archive. */
  get groups() {
    return groupEntries(this.found).filter(({ group }) => group !== "archived");
  }
  get archived() {
    return sortEntries(this.found.filter(({ group }) => group === "archived"));
  }
  /** For Cake Chat: what is open in each project, and at the end what has none. */
  entriesOf(projectPath: string | undefined) {
    return sortEntries(
      this.found.filter(
        ({ automation, group }) =>
          group !== "archived" && contextProjectPath(automation.context) === projectPath,
      ),
    );
  }
  /** What needs the user in a project's chat, or without a project in Cake Chat. */
  attentionFor(projectPath: string | undefined) {
    return automationAttention(this.allEntries, projectPath);
  }

  /** The opened automation. Another project's tab does not show it. */
  get opened() {
    return this.entries.find(({ automation }) => automation.id === this.selectedId);
  }
  /** The chosen automation, also before the catalog can say whether it still exists. */
  get openedId() {
    return this.catalog.loaded ? this.opened?.automation.id : this.selectedId;
  }
  get showingHistory() {
    return this.historyChosen && !this.opened;
  }
  private get historyTarget() {
    if (this.opened) return { automationId: this.opened.automation.id! };
    if (!this.historyChosen) return undefined;
    const projectPath = this.props.projectPath();
    return projectPath === undefined ? {} : { context: { _tag: "Project" as const, projectPath } };
  }
  private get freshness() {
    if (!this.props.visible() || !this.historyTarget) return undefined;
    return JSON.stringify([this.historyTarget, this.catalog.revision]);
  }
  private async refresh() {
    const target = this.historyTarget;
    if (!target) return;
    const { opened } = this;
    await Promise.all([
      this.history.show(target),
      opened?.automation.id && this.loadDetail(opened.automation.id),
    ]);
  }
  private async loadDetail(automationId: AutomationId) {
    this.detailRequest?.abort();
    const request = new AbortController();
    this.detailRequest = request;
    const signal = AbortSignal.any([this.signal, request.signal]);
    this.detailError = undefined;
    try {
      const { automation } = await this.client.automations.inspect({ automationId }, { signal });
      if (!signal.aborted) this.detail = automation;
    } catch (error) {
      if (!signal.aborted)
        this.detailError = error instanceof Error ? error.message : String(error);
    }
  }

  setQuery(query: string) {
    this.query = query;
  }
  toggleArchived() {
    this.showingArchived = !this.showingArchived;
  }
  showHistory() {
    this.showList();
    this.historyChosen = true;
  }
  showList() {
    this.historyChosen = false;
    this.selectedId = undefined;
    this.detail = undefined;
    this.notes.select(undefined);
    this.error = undefined;
    this.archiveConfirmationId = undefined;
  }

  select(automationId: AutomationId) {
    if (this.selectedId === automationId) return;
    this.selectedId = automationId;
    this.pane = "runs";
    this.detail = undefined;
    this.error = undefined;
    this.lastTrigger = undefined;
    this.archiveConfirmationId = undefined;
    this.notes.select(automationId);
  }

  async showPane(pane: AutomationPane) {
    this.pane = pane;
    if (pane === "notes") await this.notes.load();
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
