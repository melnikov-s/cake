import { batch, child, createStore, Store } from "r-state-tree";
import { ContextTopicBrowserStore } from "./ContextTopicBrowserStore";
import type {
  ProjectChatPausedTurn,
  ProjectChatRecoveryRequest,
} from "../../contracts/cake-chats/project-chat-recovery";
import {
  isCakeChatSessionId,
  isProjectChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import {
  decodeContextInspection,
  type ContextInspectionNode,
} from "../../contracts/conversations/context-inspection";
import type {
  CakeChatMemoryBlocker,
  CakeChatMemoryPause,
} from "../../contracts/cake-chats/memory-blocker";
import { ClientContext } from "./context/ClientContext";
import { describeError } from "../lib/error-details";
import { estimateContextTokens } from "../lib/context-token-estimate";
import {
  decodeCakeChatMemoryStatus,
  type CakeChatMemoryStatus,
  type MemoryNodeStatus,
  type MemoryStatusRun,
} from "../../contracts/cake-chats/memory-status";
import {
  MEMORY_HEAL_DEFAULT_CONCURRENCY,
  MEMORY_HEAL_MAX_CONCURRENCY,
  type CakeChatMemoryHealRequest,
  type CakeChatMemoryHealResult,
} from "../../contracts/cake-chats/memory-heal";
import {
  cakeChatCacheFreshness,
  cakeChatSummaryReason,
  type CakeChatContextStatus,
} from "../../contracts/cake-chats/context-policy";

const memoryFailureKey = (failure: CakeChatMemoryBlocker) =>
  `${failure.id}+${failure.n}:${failure.reason}:${failure.model ?? ""}`;

/** Running, or paused for a chat turn: Fix all and its estimate are unavailable. */
const isHealActive = (state: string | undefined) => state === "running" || state === "waiting";

export type MemoryStatusFilter = "all" | MemoryStatusRun["state"];

/** Window-local context reader and explicit permanent-chat memory action. Browsing is read-only. */
export class ContextInspectorStore extends Store<{
  sessionId: string;
  isPending(): boolean;
  isBusy(): boolean;
  status?(): CakeChatContextStatus | undefined;
  memoryPause?(): CakeChatMemoryPause | undefined;
  projectPausedTurn?(): ProjectChatPausedTurn | undefined;
  memoryNotice?(): CakeChatMemoryBlocker | undefined;
  isStreaming?(): boolean;
}> {
  private now = Date.now();

  constructor(props: ContextInspectorStore["props"]) {
    super(props);
    this.effect(() => {
      const status = this.props.status?.();
      if (!status?.cache && !status?.memoryProgress && !isHealActive(status?.memoryHeal?.state))
        return;
      this.now = Date.now();
      const timer = setInterval(() => {
        this.now = Date.now();
      }, 1_000);
      return () => clearInterval(timer);
    });
    this.effect(() => () => this.close());
    // A finished pass changes persisted health: reread it while the dialog is open.
    let running = false;
    this.effect(() => {
      const now = this.props.status?.()?.memoryProgress !== undefined;
      if (running && !now && this.open) void this.loadMemoryStatus();
      running = now;
    });
    let healing = false;
    this.effect(() => {
      const now = isHealActive(this.props.status?.()?.memoryHeal?.state);
      if (healing && !now && this.open) void this.loadMemoryStatus();
      healing = now;
    });
  }

  get status() {
    return this.props.status?.();
  }
  /** Ticks each second while cache expiry or a memory pass is shown. */
  get clock() {
    return this.now;
  }
  get projectPausedTurn() {
    return this.usesTopicMemory ? this.props.projectPausedTurn?.() : undefined;
  }

  recoveringProjectTurn: ProjectChatRecoveryRequest["action"] | undefined;
  projectRecoveryError: string | undefined;

  async resolveProjectRecovery(action: ProjectChatRecoveryRequest["action"]) {
    const paused = this.projectPausedTurn;
    if (!paused || this.recoveringProjectTurn || this.signal.aborted) return;
    this.recoveringProjectTurn = action;
    this.projectRecoveryError = undefined;
    try {
      await ClientContext.consume(this)!.sessionChats.resolveProjectChatRecovery(
        { sessionId: this.props.sessionId, taskId: paused.taskId, action },
        { signal: this.signal },
      );
    } catch (error) {
      if (!this.signal.aborted) this.projectRecoveryError = describeError(error).message;
    } finally {
      if (!this.signal.aborted) this.recoveringProjectTurn = undefined;
    }
  }

  get memoryPause() {
    return this.usesTopicMemory ? undefined : this.props.memoryPause?.();
  }

  /** A background summary failure never blocks; its notice hides until a new failure. */
  private dismissedNotice: string | undefined;
  get memoryNotice() {
    const notice = this.usesTopicMemory ? undefined : this.props.memoryNotice?.();
    if (!notice || this.memoryPause) return undefined;
    return this.dismissedNotice === memoryFailureKey(notice) ? undefined : notice;
  }
  dismissMemoryNotice() {
    const notice = this.props.memoryNotice?.();
    if (notice) this.dismissedNotice = memoryFailureKey(notice);
  }

  retryingMemory = false;
  trimmingContext = false;
  memoryRetryError: string | undefined;

  get canRetryMemory() {
    return Boolean(
      this.memoryPause &&
      !this.retryingMemory &&
      !this.trimmingContext &&
      !(this.props.isStreaming?.() ?? this.props.isBusy()),
    );
  }

  async retryMemory() {
    if (!this.canRetryMemory || this.signal.aborted) return;
    this.retryingMemory = true;
    this.memoryRetryError = undefined;
    try {
      await ClientContext.consume(this)!.sessionChats.retryMemory(
        { sessionId: this.props.sessionId },
        { signal: this.signal },
      );
    } catch (error) {
      if (!this.signal.aborted) this.memoryRetryError = describeError(error).message;
    } finally {
      if (!this.signal.aborted) this.retryingMemory = false;
    }
  }

  /** Offered only when the live fit check says the trim makes the next turn fit. */
  async trimContext() {
    const kind = this.memoryPause?.fit?.recovery.kind;
    if (!this.canRetryMemory || this.signal.aborted) return;
    if (kind !== "prune" && kind !== "prune-drop") return;
    this.trimmingContext = true;
    this.memoryRetryError = undefined;
    try {
      await ClientContext.consume(this)!.sessionChats.trimMemoryContext(
        { sessionId: this.props.sessionId, dropOldest: kind === "prune-drop" },
        { signal: this.signal },
      );
    } catch (error) {
      if (!this.signal.aborted) this.memoryRetryError = describeError(error).message;
    } finally {
      if (!this.signal.aborted) this.trimmingContext = false;
    }
  }

  get cache() {
    return cakeChatCacheFreshness(this.status?.cache, this.now);
  }
  get cacheExpiry() {
    const cache = this.cache;
    if (cache.expiresAt === undefined) return cache.state === "uncertain" ? "Uncertain" : "Unknown";
    if (cache.expiresAt <= this.now) return "Expired";
    return `≈${Math.ceil((cache.expiresAt - this.now) / 60_000)} min`;
  }
  get usageTooltip() {
    const cache = {
      "likely-warm": "Likely warm",
      "likely-cold": "Likely cold",
      uncertain: "Uncertain",
      unknown: "Unknown",
    }[this.cache.state];
    const next = this.projectPausedTurn
      ? "Paused — choose whether to continue"
      : this.memoryPause
        ? "Paused — context full"
        : !this.status
          ? "Unknown"
          : this.usesTopicMemory
            ? this.summaryReason === "limit"
              ? "Reset context (limit)"
              : this.summaryReason === "cache-cold"
                ? "May reset context (cache)"
                : this.status.totalTokens === 0
                  ? "Start"
                  : "Continue"
            : this.status.activity === "summarizing"
              ? "Summarizing"
              : this.status.activity === "consolidating"
                ? "Consolidating"
                : this.summaryReason === "limit"
                  ? "Summarize (limit)"
                  : this.summaryReason
                    ? "Summarize"
                    : this.status.totalTokens === 0
                      ? "Start"
                      : "Continue";
    return `Cache: ${cache}\nExpires: ${this.cacheExpiry}\nNext: ${next}`;
  }
  get nextSend() {
    const status = this.status;
    if (this.memoryPause) return "Chat paused — context full and summaries failing";
    if (!status) return "Next message: context status unavailable";
    if (status.totalTokens === 0) return "Next message starts the conversation";
    if (status.activity && !this.usesTopicMemory) return "Preparing the next model context";
    const reason = this.summaryReason;
    if (this.usesTopicMemory && reason === "limit")
      return "Next message resets context · context limit reached";
    if (this.usesTopicMemory && reason === "cache-cold")
      return "Next message may reset context · prompt cache expired";
    return reason === "limit"
      ? "Next message summarizes · context limit reached"
      : reason
        ? "Next message summarizes · cache expired or uncertain"
        : "Next message continues the current context";
  }
  get summaryReason() {
    const reason = this.status ? cakeChatSummaryReason(this.status, this.now) : undefined;
    return this.usesTopicMemory && reason === "cache-unknown" ? undefined : reason;
  }
  get activityLabel() {
    if (this.usesTopicMemory) return undefined;
    return this.status?.activity === "summarizing"
      ? "Summarizing memory…"
      : this.status?.activity === "consolidating"
        ? "Consolidating memory…"
        : undefined;
  }
  get usesTopicMemory() {
    return isProjectChatSessionId(this.props.sessionId);
  }

  get supportsCompaction() {
    return isCakeChatSessionId(this.props.sessionId);
  }
  get canCompact() {
    return (
      this.supportsCompaction &&
      !this.props.isPending() &&
      !this.props.isBusy() &&
      !this.activityLabel &&
      !this.projectPausedTurn &&
      !this.memoryPause &&
      !this.compacting
    );
  }
  compacting = false;
  compactionError: string | undefined;
  compactionComplete = false;

  async compact() {
    if (!this.canCompact || this.signal.aborted) return;
    this.compacting = true;
    this.compactionError = undefined;
    this.compactionComplete = false;
    try {
      // Closing the reader cancels reads, not an already authorized compaction.
      await ClientContext.consume(this)!.sessionChats.compactMemory(
        { sessionId: this.props.sessionId },
        { signal: this.signal },
      );
      if (this.signal.aborted) return;
      await this.refresh();
      if (!this.signal.aborted) this.compactionComplete = true;
    } catch (error) {
      if (!this.signal.aborted) this.compactionError = describeError(error).message;
    } finally {
      if (!this.signal.aborted) this.compacting = false;
    }
  }

  open = false;
  loading = false;
  error: string | undefined;
  sources: readonly ContextInspectionNode[] = [];
  expanded: readonly string[] = ["memory"];
  details: Readonly<Record<string, readonly ContextInspectionNode[]>> = {};
  detailErrors: Readonly<Record<string, string>> = {};
  pending: readonly string[] = [];
  private generation = 0;
  private controller: AbortController | undefined;

  memoryStatus: CakeChatMemoryStatus | undefined;
  memoryStatusLoading = false;
  memoryStatusError: string | undefined;
  memoryFilter: MemoryStatusFilter = "all";
  /** Summary node scrolled to and marked by the last jump. */
  highlighted: string | undefined;
  jumpError: string | undefined;
  private statusGeneration = 0;

  get memoryProgress() {
    return this.status?.memoryProgress;
  }

  /** "Fix all": idle -> confirm (preview loaded) -> running -> finished/cancelled/failed. */
  healConcurrency: number = MEMORY_HEAL_DEFAULT_CONCURRENCY;
  healPreview: CakeChatMemoryHealResult["preview"];
  healPreviewLoading = false;
  healError: string | undefined;
  healRequesting = false;
  private healGeneration = 0;

  get memoryHeal() {
    return this.status?.memoryHeal;
  }
  get healing() {
    return isHealActive(this.memoryHeal?.state);
  }
  /** Excerpts Fix all can rebuild: their own call failed under a since-fixed Cake bug. */
  get brokenSummaries() {
    return this.memoryStatus?.nodes.degraded.fixable ?? 0;
  }
  /** Excerpts with their own failure that Fix all does not cover. */
  get uncoveredExcerpts() {
    const degraded = this.memoryStatus?.nodes.degraded;
    return degraded ? degraded.firstLevel + degraded.merged - degraded.fixable : 0;
  }
  get excerptDependents() {
    return this.memoryStatus?.nodes.degraded.dependent ?? 0;
  }
  get canHeal() {
    return (
      this.brokenSummaries > 0 &&
      !this.healing &&
      !this.healRequesting &&
      !(this.props.isStreaming?.() ?? this.props.isBusy())
    );
  }
  setHealConcurrency(value: number) {
    if (Number.isInteger(value))
      this.healConcurrency = Math.min(MEMORY_HEAL_MAX_CONCURRENCY, Math.max(1, value));
  }

  private async requestHeal(request: CakeChatMemoryHealRequest) {
    return ClientContext.consume(this)!.sessionChats.memoryHeal(
      { sessionId: this.props.sessionId, request },
      { signal: this.signal },
    );
  }

  /** First click: count what would be rebuilt and how many model calls that costs. */
  async previewHeal() {
    if (!this.canHeal || this.signal.aborted) return;
    const generation = ++this.healGeneration;
    this.healPreviewLoading = true;
    this.healError = undefined;
    try {
      const { preview } = await this.requestHeal({ action: "preview" });
      if (generation === this.healGeneration) this.healPreview = preview;
    } catch (error) {
      if (generation === this.healGeneration && !this.signal.aborted)
        this.healError = describeError(error).message;
    } finally {
      if (generation === this.healGeneration && !this.signal.aborted)
        this.healPreviewLoading = false;
    }
  }

  dismissHealPreview() {
    this.healGeneration++;
    this.healPreview = undefined;
    this.healPreviewLoading = false;
  }

  /** Second click, after the estimate: the only trigger that rebuilds summaries. */
  async startHeal() {
    if (!this.healPreview || !this.canHeal || this.signal.aborted) return;
    this.healRequesting = true;
    this.healError = undefined;
    try {
      await this.requestHeal({ action: "start", concurrency: this.healConcurrency });
      if (!this.signal.aborted) this.healPreview = undefined;
    } catch (error) {
      if (!this.signal.aborted) this.healError = describeError(error).message;
    } finally {
      if (!this.signal.aborted) this.healRequesting = false;
    }
  }

  async cancelHeal() {
    if (!this.healing || this.healRequesting || this.signal.aborted) return;
    this.healRequesting = true;
    this.healError = undefined;
    try {
      await this.requestHeal({ action: "cancel" });
    } catch (error) {
      if (!this.signal.aborted) this.healError = describeError(error).message;
    } finally {
      if (!this.signal.aborted) this.healRequesting = false;
    }
  }

  get visibleRuns() {
    const runs = this.memoryStatus?.runs ?? [];
    return this.memoryFilter === "all"
      ? runs
      : runs.filter((run) => run.state === this.memoryFilter);
  }

  setMemoryFilter(filter: MemoryStatusFilter) {
    this.memoryFilter = filter;
  }

  /** A loaded detail node carries its own status; active head lines use the status read. */
  nodeStatus(node: ContextInspectionNode): MemoryNodeStatus | undefined {
    if (node.memoryStatus) return node.memoryStatus;
    const detail = node.detail;
    if (detail?.memoryId === undefined || detail.memoryCount === undefined) return undefined;
    return this.memoryStatus?.head[`${detail.memoryId}+${detail.memoryCount}`];
  }

  /** Summarizing now: true when this node's range is being built in the running pass. */
  isSummarizing(node: ContextInspectionNode) {
    const detail = node.detail;
    return Boolean(
      detail?.memoryId !== undefined &&
      this.memoryProgress?.active.some(
        (item) => item.id === detail.memoryId && item.n === detail.memoryCount,
      ),
    );
  }

  async loadMemoryStatus() {
    if (!this.open || !this.supportsCompaction || this.usesTopicMemory || this.props.isPending())
      return;
    const generation = ++this.statusGeneration;
    const signal = AbortSignal.any([this.signal, this.controller?.signal ?? this.signal]);
    const current = () => this.open && generation === this.statusGeneration && !signal.aborted;
    this.memoryStatusLoading = true;
    this.memoryStatusError = undefined;
    try {
      const value = await ClientContext.consume(this)!.sessionChats.inspect(
        { sessionId: this.props.sessionId, kind: "memory-status" },
        { signal },
      );
      if (current()) this.memoryStatus = decodeCakeChatMemoryStatus(value);
    } catch (error) {
      if (current()) this.memoryStatusError = describeError(error).message;
    } finally {
      if (current()) this.memoryStatusLoading = false;
    }
  }

  /** Expand the active memory tree down to one summary, loading each level on the way. */
  async jumpTo(target: { id: number; n: number }) {
    this.jumpError = undefined;
    this.highlighted = undefined;
    const contains = (node: ContextInspectionNode) => {
      const detail = node.detail;
      return (
        detail?.memoryId !== undefined &&
        detail.memoryCount !== undefined &&
        detail.memoryId <= target.id &&
        target.id + target.n <= detail.memoryId + detail.memoryCount
      );
    };
    const memory = this.sources.find((node) => node.id === "memory");
    if (memory && !this.expanded.includes(memory.id)) this.expanded = [...this.expanded, memory.id];
    let level = memory?.children ?? [];
    for (;;) {
      const node = level.find(contains);
      if (!node) {
        this.jumpError = `Summary ${target.id}+${target.n} is not in the active memory view yet; it appears after the next memory update.`;
        return;
      }
      if (node.detail?.memoryId === target.id && node.detail.memoryCount === target.n) {
        this.highlighted = node.id;
        return;
      }
      if (!this.expanded.includes(node.id)) this.expanded = [...this.expanded, node.id];
      if (!this.details[node.id]) await this.loadDetail(node);
      if (this.signal.aborted || !this.open) return;
      const children = this.details[node.id];
      if (!children) {
        this.jumpError = this.detailErrors[node.id] ?? "Earlier detail is unavailable.";
        return;
      }
      level = children;
    }
  }

  get estimatedTokens(): number | undefined {
    if (!this.open || this.loading || this.error || (this.usesTopicMemory && !this.controller))
      return undefined;
    return estimateContextTokens(this.sources);
  }

  view: "topics" | "context" = "topics";

  @child
  get topicBrowser(): ContextTopicBrowserStore {
    return createStore(ContextTopicBrowserStore, {
      sessionId: this.props.sessionId,
      isPending: this.props.isPending,
    });
  }

  showView(view: ContextInspectorStore["view"]) {
    this.view = view;
    if (view === "context" && !this.controller) void this.refresh();
  }

  refreshView() {
    return this.usesTopicMemory && this.view === "topics"
      ? this.topicBrowser.refresh()
      : this.refresh();
  }

  show() {
    if (this.open || this.signal.aborted) return;
    this.open = true;
    void this.refreshView();
  }

  close() {
    this.generation++;
    this.controller?.abort();
    this.controller = undefined;
    batch(() => {
      this.open = false;
      this.view = "topics";
      if (!this.signal.aborted && this.usesTopicMemory) this.topicBrowser.close();
      this.loading = false;
      this.error = undefined;
      this.sources = [];
      this.expanded = ["memory"];
      this.details = {};
      this.detailErrors = {};
      this.pending = [];
      this.memoryStatus = undefined;
      this.memoryStatusLoading = false;
      this.memoryStatusError = undefined;
      this.memoryFilter = "all";
      this.highlighted = undefined;
      this.jumpError = undefined;
      this.healGeneration++;
      this.healPreview = undefined;
      this.healPreviewLoading = false;
      this.healError = undefined;
    });
  }

  private current(generation: number, signal: AbortSignal) {
    return this.open && generation === this.generation && !signal.aborted;
  }

  async refresh() {
    if (!this.open) return;
    const generation = ++this.generation;
    this.controller?.abort();
    this.controller = new AbortController();
    const signal = AbortSignal.any([this.signal, this.controller.signal]);
    batch(() => {
      this.loading = true;
      this.error = undefined;
      this.sources = [];
      this.details = {};
      this.detailErrors = {};
      this.pending = [];
      this.expanded = ["memory"];
      this.highlighted = undefined;
      this.jumpError = undefined;
    });
    try {
      // An unsent conversation has no Pi runtime or assembled context to inspect.
      // Do not materialize one merely to browse, or confuse acquisition failure with emptiness.
      if (this.props.isPending()) return;
      void this.loadMemoryStatus();
      const value = await ClientContext.consume(this)!.sessionChats.inspect(
        { sessionId: this.props.sessionId, kind: "context-outline" },
        { signal },
      );
      const inspection = decodeContextInspection(value);
      if (this.current(generation, signal)) this.sources = inspection.sources;
    } catch (error) {
      if (this.current(generation, signal)) this.error = describeError(error).message;
    } finally {
      if (this.current(generation, signal)) this.loading = false;
    }
  }

  toggle(node: ContextInspectionNode) {
    if (this.expanded.includes(node.id)) {
      this.expanded = this.expanded.filter((id) => id !== node.id);
      return;
    }
    this.expanded = [...this.expanded, node.id];
    if (node.detail && !this.details[node.id]) void this.loadDetail(node);
  }

  async loadDetail(node: ContextInspectionNode) {
    if (!node.detail || !this.controller || this.pending.includes(node.id)) return;
    const generation = this.generation;
    const signal = AbortSignal.any([this.signal, this.controller.signal]);
    this.pending = [...this.pending, node.id];
    this.detailErrors = Object.fromEntries(
      Object.entries(this.detailErrors).filter(([id]) => id !== node.id),
    );
    try {
      const value = await ClientContext.consume(this)!.sessionChats.inspect(
        { sessionId: this.props.sessionId, kind: "memory-detail", ...node.detail },
        { signal },
      );
      const detail = decodeContextInspection(value);
      if (this.current(generation, signal))
        this.details = { ...this.details, [node.id]: detail.sources };
    } catch (error) {
      if (this.current(generation, signal))
        this.detailErrors = { ...this.detailErrors, [node.id]: describeError(error).message };
    } finally {
      if (this.current(generation, signal))
        this.pending = this.pending.filter((id) => id !== node.id);
    }
  }
}
