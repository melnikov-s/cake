import { Store, batch, child, createStore, untracked } from "r-state-tree";
import {
  decodeArtifactLineageId,
  type ArtifactLineageId,
  type ArtifactLineagePage,
} from "../../contracts/artifacts/artifact-lineage";
import type { ArtifactCatalog } from "../models/ArtifactCatalog";
import { ArtifactDetailStore } from "./ArtifactDetailStore";
import { ClientContext } from "./context/ClientContext";

const pageSize = 50;

export class ArtifactLibraryStore extends Store<{
  model: ArtifactCatalog;
  artifactsChanged(lineageId: string): void;
  clearReferenceOperationError(lineageId?: ArtifactLineageId): void;
}> {
  search = "";
  kind = "all";
  globalOnly = false;
  total = 0;
  hasMore = false;
  loading = false;
  /** The current or failed read adds to what is shown. */
  readingMore = false;
  error: string | undefined;
  activeSessionId: string | undefined;
  boardPreviews: Record<string, string> = {};
  private visibleLineageIds: ReadonlyArray<string> = [];
  private committedSearch = "";
  private cursor: { search: string; globalOnly: boolean } | undefined;
  private request = 0;
  private previewRequests: Record<string, number> = {};
  private controller: AbortController | undefined;

  constructor(props: ArtifactLibraryStore["props"]) {
    super(props);
    this.effect(() => {
      void this.props.model.invalidationVersion;
      untracked(() => {
        void this.load({ keepLength: true });
      });
      return () => this.controller?.abort();
    });
  }

  get client() {
    return ClientContext.consume(this)!;
  }

  @child
  get detailStore(): ArtifactDetailStore {
    return createStore(ArtifactDetailStore, {
      model: this.props.model,
      artifactsChanged: this.props.artifactsChanged,
      clearReferenceOperationError: this.props.clearReferenceOperationError,
    });
  }

  get loadedCount() {
    return this.visibleLineageIds.length;
  }

  /** Only the server can count, and it does not know the kind filter. */
  get count() {
    if (this.kind === "all") return this.total;
    return this.hasMore ? undefined : this.lineages.length;
  }

  get lineages() {
    return this.visibleLineageIds
      .map((lineageId) => this.props.model.find(lineageId))
      .filter((lineage) => lineage !== undefined)
      .filter((lineage) => this.kind === "all" || lineage.latest?.kind === this.kind)
      .filter((lineage) => !this.globalOnly || lineage.global);
  }

  open(sessionId?: string) {
    this.activeSessionId = sessionId;
  }

  setSearch(search: string) {
    this.search = search;
  }

  setKind(kind: string) {
    this.kind = kind;
  }

  setGlobalOnly(globalOnly: boolean) {
    this.globalOnly = globalOnly;
    void this.read(0, 0);
  }

  receiveBoardChange(lineageId?: string) {
    const detail = this.detailStore;
    if (detail.selectedLineageId && (!lineageId || detail.selectedLineageId === lineageId))
      detail.messageBoardStore.receive();
    for (const lineage of this.lineages) {
      if (lineage.latest?.kind === "message-board" && (!lineageId || lineage.id === lineageId))
        void this.loadBoardPreview(
          decodeArtifactLineageId(lineage.id),
          this.request,
          this.controller?.signal ?? this.signal,
        );
    }
  }

  private async loadBoardPreview(
    lineageId: ArtifactLineageId,
    request: number,
    signal: AbortSignal,
  ) {
    const previewRequest = (this.previewRequests[lineageId] ?? 0) + 1;
    this.previewRequests = { ...this.previewRequests, [lineageId]: previewRequest };
    try {
      const preview = await this.client.artifacts.boardEntries(
        { lineageId, recent: true, limit: 3 },
        { signal: AbortSignal.any([this.signal, signal]) },
      );
      if (
        request !== this.request ||
        this.previewRequests[lineageId] !== previewRequest ||
        signal.aborted ||
        this.signal.aborted
      )
        return;
      this.boardPreviews = {
        ...this.boardPreviews,
        [lineageId]:
          preview.entries.map((entry) => `#${entry.sequence} ${entry.description}`).join(", ") ||
          "No coordination entries yet",
      };
    } catch {
      // The board itself exposes actionable errors; optional list previews must not block browsing.
    }
  }

  /** Reads the list from the start. An update keeps as many artifacts as were shown. */
  load({ keepLength = false } = {}) {
    if (!keepLength) this.committedSearch = this.search;
    return this.read(0, keepLength ? this.loadedCount : 0);
  }

  loadMore() {
    const sameQuery =
      this.cursor?.search === this.committedSearch && this.cursor.globalOnly === this.globalOnly;
    return this.read(sameQuery ? this.loadedCount : 0, 0);
  }

  private async read(from: number, atLeast: number) {
    const query = { search: this.committedSearch, globalOnly: this.globalOnly };
    const request = ++this.request;
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    const signal = AbortSignal.any([this.signal, controller.signal]);
    this.loading = true;
    this.readingMore = from > 0;
    this.error = undefined;
    try {
      const items: ArtifactLineagePage["items"][number][] = [];
      let page: ArtifactLineagePage;
      do {
        page = await this.client.artifacts.catalog(
          {
            search: query.search,
            offset: from + items.length,
            limit: pageSize,
            ...(query.globalOnly ? { global: true } : null),
          },
          { signal },
        );
        if (request !== this.request || this.signal.aborted) return;
        items.push(...page.items);
      } while (page.hasMore && page.items.length && items.length < atLeast);
      batch(() => {
        for (const item of items) this.props.model.upsertSummary(item);
        this.cursor = query;
        const kept = from ? this.visibleLineageIds : [];
        // An artifact published since the last page shifts the ones after it.
        this.visibleLineageIds = [...new Set([...kept, ...items.map((item) => item.id)])];
        this.total = page.total;
        this.hasMore = page.hasMore;
      });
      for (const item of items.filter((item) => item.latest.kind === "message-board"))
        void this.loadBoardPreview(item.id, request, controller.signal);
    } catch (error) {
      if (request !== this.request || controller.signal.aborted || this.signal.aborted) return;
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (request === this.request && !this.signal.aborted) this.loading = false;
    }
  }
}
