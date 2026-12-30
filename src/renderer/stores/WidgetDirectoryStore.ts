import { computed, Store, untracked } from "r-state-tree";
import {
  decodeArtifactRevisionNumber,
  type ArtifactLineageId,
  type ProjectWidget,
} from "../../contracts/artifacts/artifact-lineage";
import type { ArtifactCatalog } from "../models/ArtifactCatalog";
import type { WidgetAttachmentStore } from "./WidgetAttachmentStore";
import { ClientContext } from "./context/ClientContext";
import { ArtifactNavigationContext } from "./context/ArtifactNavigationContext";

/** The directory is a metadata query, independent of the library's search and pagination.
 * Only the chosen revision is opened. The artifact model owns immutable snapshots. */
export class WidgetDirectoryStore extends Store<{
  model: ArtifactCatalog;
  attachments: WidgetAttachmentStore;
  visible(): boolean;
}> {
  private items: readonly ProjectWidget[] = [];
  loading = false;
  error?: string;
  openError?: string;
  private retry = 0;
  private scope = "";
  private choice?: { scope: string; widget: ProjectWidget; inline: boolean };

  constructor(props: WidgetDirectoryStore["props"]) {
    super(props);
    this.effect(() => {
      if (!this.props.visible()) return;
      const key = this.scopeKey;
      void this.props.model.invalidationVersion;
      void this.retry;
      const controller = new AbortController();
      untracked(() => void this.refresh(key, controller.signal));
      return () => controller.abort();
    });
    this.effect(() => {
      const selected = this.selected;
      if (!this.props.visible() || !selected || this.snapshot(selected)) return;
      void this.retry;
      const controller = new AbortController();
      untracked(() => void this.load(selected, controller.signal));
      return () => controller.abort();
    });
  }

  get context() {
    return ArtifactNavigationContext.consume(this)?.();
  }
  private get scopeKey() {
    return JSON.stringify([this.context?.project?.path, this.context?.session?.sessionId]);
  }
  private get client() {
    return ClientContext.consume(this)!.artifacts;
  }
  private async refresh(key: string, signal: AbortSignal) {
    if (this.scope !== key) this.items = [];
    this.scope = key;
    this.loading = true;
    this.error = undefined;
    try {
      const context = this.context;
      const values =
        context?.project || context?.session
          ? await this.client.projectWidgets(
              {
                ...(context.project ? { projectPath: context.project.path } : null),
                ...(context.session ? { sessionId: context.session.sessionId } : null),
              },
              { signal },
            )
          : [];
      if (!signal.aborted) this.items = values;
    } catch (error) {
      if (!signal.aborted) {
        this.items = [];
        this.error = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (!signal.aborted) this.loading = false;
    }
  }
  reload() {
    this.retry++;
  }
  private async load(widget: ProjectWidget, signal: AbortSignal) {
    this.openError = undefined;
    try {
      const revision = await this.client.readExact(widget.lineageId, widget.revision, { signal });
      if (signal.aborted) return;
      if (revision.snapshot.kind !== "widget") throw new Error("This revision is not a widget.");
      this.props.model.upsertRevision(revision, widget.latestRevision);
    } catch (error) {
      if (!signal.aborted) this.openError = error instanceof Error ? error.message : String(error);
    }
  }
  async preview(widget: ProjectWidget, signal: AbortSignal) {
    const { lineageId, revision } = widget;
    const image = await this.client.widgetPreview({ lineageId, revision }, { signal });
    return image?.data;
  }
  snapshot(widget: ProjectWidget) {
    const artifact = this.props.model.find(widget.lineageId)?.revision(widget.revision)?.snapshot;
    return artifact?.kind === "widget" ? artifact : undefined;
  }
  get projectWidgets() {
    return this.scope === this.scopeKey ? this.items : [];
  }
  @computed
  get recent() {
    const tabs = new Set(this.props.attachments.tabWidgets.map((entry) => entry.lineageId));
    return this.projectWidgets.filter((widget) => !tabs.has(widget.lineageId));
  }
  @computed
  private get byId() {
    return new Map(this.projectWidgets.map((widget) => [widget.lineageId, widget]));
  }
  find(id: ArtifactLineageId) {
    return this.byId.get(id);
  }
  choose(widget?: ProjectWidget, inline = false) {
    this.choice = widget ? { scope: this.scopeKey, widget, inline } : undefined;
  }
  get chosenLineageId() {
    const choice = this.choice;
    if (!choice || choice.scope !== this.scopeKey) return undefined;
    const { lineageId, revision, latestRevision } = this.shown(choice.widget);
    if (choice.inline && revision !== latestRevision) return undefined;
    return lineageId;
  }
  /** An update in place replaces the program here as it does in the chat. */
  private shown(widget: ProjectWidget): ProjectWidget {
    const lineage = this.props.model.find(widget.lineageId);
    const revision = lineage?.shownRevision(widget.revision) ?? widget.revision;
    if (!lineage || revision === widget.revision) return widget;
    return {
      ...widget,
      revision: decodeArtifactRevisionNumber(revision),
      latestRevision: decodeArtifactRevisionNumber(lineage.latestRevision),
    };
  }
  @computed
  get selected() {
    const choice = this.choice;
    if (!choice || choice.scope !== this.scopeKey) return undefined;
    // An inline historical reference is exact, not a request for the current head.
    if (choice.inline) return this.shown(choice.widget);
    return this.recent.find((widget) => widget.lineageId === choice.widget.lineageId);
  }
}
