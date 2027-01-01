import { batch, child, computed, createStore, Store } from "r-state-tree";
import { ChatSubjectsStore } from "./ChatSubjectsStore";
import { isPermanentChatId } from "../../contracts/cake-chats/cake-chat-identity";
import type { ConversationSnapshot } from "../../contracts/conversations/session-contract";
import {
  decodeContextInspection,
  type ContextInspection,
  type ContextInspectionNode,
} from "../../contracts/conversations/context-inspection";
import { ClientContext } from "./context/ClientContext";
import { describeError } from "../lib/error-details";
import { contextNodeTokens, contextTokens, formatTokenCount } from "../lib/context-token-estimate";
import { promptCachePrediction } from "../../utils/prompt-cache-prediction";
import { sessionEnd } from "../../utils/chat-session-end";

const nextMessage = {
  unknown: "Unknown",
  start: "Starts the conversation",
  continue: "Continues this context",
  "model-changed": "Starts fresh: the model changed",
  "cache-expired": "Starts fresh: the prompt cache expired",
  "context-limit": "Starts fresh: the context limit is reached",
  "instructions-closed": "Starts fresh: a skill or instruction was closed",
  "voice-entered": "Starts fresh: voice mode is on",
  "voice-left": "Starts fresh: voice mode is off",
} as const;

/** What a model's context holds. For a permanent chat, also how full it is, what the next message
 * will do and what the chat has been about. Only reads. */
export class ContextInspectorStore extends Store<{
  sessionId: string;
  isPending(): boolean;
  chat?(): Pick<ConversationSnapshot, "parts" | "usage"> & {
    model?: { provider: string; modelId: string } | undefined;
  };
}> {
  private now = Date.now();

  constructor(props: ContextInspectorStore["props"]) {
    super(props);
    this.effect(() => {
      if (!this.status) return;
      this.now = Date.now();
      const timer = setInterval(() => {
        this.now = Date.now();
      }, 1_000);
      return () => clearInterval(timer);
    });
    this.effect(() => () => this.close());
  }

  get isPermanentChat() {
    return isPermanentChatId(this.props.sessionId);
  }
  @computed
  get status() {
    return this.isPermanentChat ? this.props.chat?.().usage?.chatContext : undefined;
  }
  get tokens() {
    if (!this.status) return undefined;
    // A session that has not answered yet has counted nothing.
    return this.props.chat?.().usage?.context?.tokens ?? 0;
  }
  /** Rows of the session that is current. Those above belong to earlier ones. */
  @computed
  private get session() {
    const { parts = [], usage, model } = this.props.chat?.() ?? {};
    const start = parts.findLastIndex(({ id }) => id.startsWith("chat-compaction:"));
    return {
      parts: parts.slice(start + 1),
      usage,
      model: model && { provider: model.provider, modelId: model.modelId },
    };
  }
  get cache() {
    const { parts, usage, model } = this.session;
    return this.status?.current
      ? promptCachePrediction(parts, model, this.now, usage?.cache)
      : undefined;
  }
  get cacheLabel() {
    const cache = this.cache;
    if (!cache) return "Unknown";
    return cache.remainingMs === undefined
      ? cache.state === "uncertain"
        ? "Uncertain"
        : "Expired"
      : `Warm, ≈${Math.ceil(cache.remainingMs / 60_000)} min left`;
  }
  get next(): keyof typeof nextMessage {
    const { status } = this;
    if (!status) return "unknown";
    if (!status.current) return "start";
    if (status.current.changesModel) return "model-changed";
    const { model, ...snapshot } = this.session;
    return (
      sessionEnd({
        snapshot,
        started: undefined,
        wanted: model,
        configuredLimit: status.limitTokens,
        hasClosedInstructions: status.current.closedInstructions === true,
        ...(status.current.voice ? { voice: status.current.voice } : null),
        now: this.now,
      }) ?? "continue"
    );
  }
  get nextLabel() {
    return nextMessage[this.next];
  }
  get usageTooltip() {
    return `Cache: ${this.cacheLabel}\nNext message: ${this.nextLabel}`;
  }

  open = false;
  loading = false;
  error: string | undefined;
  /** A permanent chat's other view is its topics and to-dos. */
  view: "context" | "topics" = "context";
  inspection: ContextInspection | undefined;
  expanded: readonly string[] = ["memory"];
  details: Readonly<Record<string, readonly ContextInspectionNode[]>> = {};
  detailErrors: Readonly<Record<string, string>> = {};
  pending: readonly string[] = [];
  private generation = 0;
  private controller: AbortController | undefined;

  /** Largest first, with what is not in the context at the end. */
  @computed
  get sources(): readonly ContextInspectionNode[] {
    const rank = (node: ContextInspectionNode) =>
      node.loaded === false ? -1 : (contextNodeTokens(node) ?? 0);
    return (this.inspection?.sources ?? []).toSorted((left, right) => rank(right) - rank(left));
  }
  /** What the sources add up to. */
  @computed
  get sourceTokens(): number | undefined {
    if (!this.open || this.loading || this.error || !this.inspection) return undefined;
    return this.inspection.unavailable ? undefined : contextTokens(this.inspection);
  }
  /** How the sizes were found, and why they can differ from the meter. */
  get sizeNotice(): string | undefined {
    const { sourceTokens, tokens, inspection } = this;
    if (sourceTokens === undefined || !this.sources.length) return undefined;
    const found =
      inspection?.notice ?? "Cake estimates these sizes at about 4 characters per token.";
    const [sum, meter] = [sourceTokens, tokens ?? sourceTokens].map(formatTokenCount);
    if (sum === meter) return found;
    return `The sources add up to ${sum} tokens. ${
      tokens
        ? `The meter shows ${meter}, which was measured after the last reply.`
        : "The meter starts with the first reply."
    } ${found}`;
  }

  @child
  get subjects(): ChatSubjectsStore {
    return createStore(ChatSubjectsStore, {
      sessionId: this.props.sessionId,
      isPending: this.props.isPending,
    });
  }

  get showsTopics() {
    return this.isPermanentChat && this.view === "topics";
  }

  refreshView() {
    return this.showsTopics ? this.subjects.refresh() : this.refresh();
  }

  showView(view: ContextInspectorStore["view"]) {
    if (this.view === view) return;
    this.view = view;
    if (view === "topics" || !this.controller) void this.refreshView();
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
      if (!this.signal.aborted && this.isPermanentChat) this.subjects.close();
      this.loading = false;
      this.error = undefined;
      this.view = "context";
      this.inspection = undefined;
      this.expanded = ["memory"];
      this.details = {};
      this.detailErrors = {};
      this.pending = [];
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
      this.inspection = undefined;
      this.details = {};
      this.detailErrors = {};
      this.pending = [];
      this.expanded = ["memory"];
    });
    try {
      // An unsent conversation has no Pi runtime or assembled context to inspect.
      // Do not materialize one merely to browse, or confuse acquisition failure with emptiness.
      if (this.props.isPending()) {
        this.inspection = {
          sources: [],
          unavailable: "This chat has no session yet. The next message starts one.",
        };
        return;
      }
      const value = await ClientContext.consume(this)!.sessionChats.inspect(
        { sessionId: this.props.sessionId, kind: "context-outline" },
        { signal },
      );
      const inspection = decodeContextInspection(value);
      if (this.current(generation, signal)) this.inspection = inspection;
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
