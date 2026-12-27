import { batch, computed, snapshot, Store, untracked } from "r-state-tree";
import { isProjectChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import type { ChatSectionMessage } from "../../contracts/cake-chats/chat-sections";
import type { UiPart } from "../../contracts/conversations/session-contract";
import type { Conversation } from "../models/Conversation";
import { describeError } from "../lib/error-details";
import type { ConversationHistoryStore } from "./ConversationHistoryStore";
import { ClientContext } from "./context/ClientContext";
import { HostConnectionContext } from "./context/HostConnectionContext";

interface HistoryWindow {
  readonly parts: readonly UiPart[];
  readonly cursor?: string;
  readonly newerCursor?: string;
}

/** Enough to find the place again when the newest ones were edited away or never indexed. */
const KNOWN_LIMIT = 50;
/** Older ones count as seen, so the saved window state stays small. */
const UNSEEN_LIMIT = 500;

type Edge = "earlier" | "newer";
const entryIds = (parts: readonly UiPart[]) =>
  new Set(parts.flatMap((part) => (part.kind === "text" && part.entryId ? [part.entryId] : [])));

function extend(previous: HistoryWindow, page: HistoryWindow, direction: Edge): HistoryWindow {
  const ids = new Set(previous.parts.map((part) => part.id));
  const incoming = page.parts.filter((part) => !ids.has(part.id));
  if (direction === "earlier")
    return {
      cursor: page.cursor,
      newerCursor: previous.newerCursor,
      parts: [...incoming, ...previous.parts],
    };
  // Overlapping projections may finish a tool that had been clipped at the
  // previous newer edge. Refresh it in place without duplicating messages.
  const updated = new Map(
    page.parts.filter((part) => part.kind === "tool").map((part) => [part.id, part]),
  );
  return {
    cursor: previous.cursor,
    newerCursor: page.newerCursor,
    parts: [...previous.parts.map((part) => updated.get(part.id) ?? part), ...incoming],
  };
}

/** Visible Project Chat owns index demand and a separate, bounded jump window.
 * A jump never fills gaps in the ordinary contiguous pager. A window that reaches the
 * messages loaded there has no gap left, so it becomes part of the live chat. */
export class ProjectChatScrollNavigatorStore extends Store<{
  model: Conversation;
  history: Pick<ConversationHistoryStore, "prepend">;
}> {
  messages: readonly ChatSectionMessage[] | undefined;
  window: HistoryWindow | undefined;
  loading: Edge | "jump" | undefined;
  /** Why the last jump failed. */
  error: string | undefined;
  /** Each end fails and retries on its own; loading one must not retry the other. */
  edgeErrors: Partial<Record<Edge, string>> = {};
  /** Why the index is missing or old. It stays until the index loads. */
  indexError: string | undefined;
  /** The newest messages this device has accounted for. Empty until the chat first loads. */
  @snapshot private known: readonly string[] = [];
  /** Messages that arrived and have not been on screen, oldest first. */
  @snapshot private unseen: readonly string[] = [];
  private indexErrorDismissed = false;
  private readers = 0;
  private indexRequest: AbortController | undefined;
  private windowRequest: AbortController | undefined;
  private indexDirty = true;

  constructor(props: ProjectChatScrollNavigatorStore["props"]) {
    super(props);
    this.reaction(
      () =>
        [
          props.model.observedSnapshotRevision,
          props.model.transcriptSnapshotRevision,
          props.model.historyCursor,
          this.connected,
        ] as const,
      () => this.refreshIndex(),
    );
    this.effect(() => {
      const { sessionId, transcriptCurrent, historyCursor } = props.model;
      const { newestLoaded, messages } = this;
      if (isProjectChatSessionId(sessionId) && transcriptCurrent && (newestLoaded || messages))
        untracked(() => this.noteArrivals(messages, historyCursor !== undefined));
    });
    this.effect(() => () => {
      this.indexRequest?.abort();
      this.windowRequest?.abort();
    });
  }

  private get connected() {
    return HostConnectionContext.consume(this)?.connected !== false;
  }

  /** Streaming changes the loaded messages constantly, but rarely which one is newest. */
  @computed
  private get newestLoaded() {
    const part = this.props.model.uiParts.findLast(
      (item) => item.kind === "text" && item.entryId !== undefined,
    );
    return part?.kind === "text" ? part.entryId : undefined;
  }

  @computed
  get unseenIds(): ReadonlySet<string> {
    return new Set(this.unseen);
  }

  /** These messages are on screen. */
  see(ids: readonly string[]) {
    if (ids.some((id) => this.unseenIds.has(id)))
      this.unseen = this.unseen.filter((id) => !ids.includes(id));
  }

  /** Whatever follows the newest known message arrived since. */
  private noteArrivals(messages: readonly ChatSectionMessage[] | undefined, hasEarlier: boolean) {
    const { known } = this;
    let ids = [...entryIds(this.props.model.uiParts)];
    const isKnown = (id: string) => known.includes(id);
    if (hasEarlier && !ids.some(isKnown) && (known.length || !ids.length)) {
      // More arrived than is loaded. The index has the rest once it reaches the loaded messages.
      const indexed = new Set(messages?.map(({ id }) => id));
      if (ids.length && !ids.some((id) => indexed.has(id))) return;
      ids = [...indexed, ...ids.filter((id) => !indexed.has(id))];
    }
    if (!ids.length) return;
    const last = ids.findLastIndex(isKnown);
    if (last < 0) {
      // The first time here, or nothing left to compare with: take all of it as seen.
      this.known = ids.slice(-KNOWN_LIMIT);
      return;
    }
    const arrived = ids.slice(last + 1);
    if (!arrived.length) return;
    batch(() => {
      this.known = [...known, ...arrived].slice(-KNOWN_LIMIT);
      this.unseen = [...this.unseen, ...arrived].slice(-UNSEEN_LIMIT);
    });
  }

  get notice() {
    if (this.error) return this.error;
    if (this.indexErrorDismissed || !this.indexError) return undefined;
    return `Section index did not load: ${this.indexError}`;
  }

  /** A dismissed index error stays hidden while Cake keeps retrying by itself. */
  dismissNotice() {
    this.error = undefined;
    this.indexErrorDismissed = this.indexError !== undefined;
  }

  retryIndex() {
    this.indexError = undefined;
    this.indexErrorDismissed = false;
    this.refreshIndex();
  }

  retain() {
    ++this.readers;
    this.refreshIndex();
    return () => {
      if (--this.readers) return;
      this.indexRequest?.abort();
      this.indexRequest = undefined;
      this.returnToRecent();
    };
  }

  refreshIndex() {
    this.indexDirty = true;
    if (
      !this.readers ||
      this.indexRequest ||
      this.signal.aborted ||
      !this.connected ||
      !this.props.model.historyCursor
    )
      return;
    const request = new AbortController();
    this.indexRequest = request;
    const client = ClientContext.consume(this)!;
    const target = { sessionId: this.props.model.sessionId };
    void (async () => {
      while (this.indexDirty && !request.signal.aborted) {
        this.indexDirty = false;
        const { messages } = await client.sessionChats.chatSections(target, {
          signal: request.signal,
        });
        if (request.signal.aborted) return;
        this.applyIndex(messages);
      }
    })()
      .catch((error: unknown) => {
        // A lost connection has its own status, and reconnecting loads the index again.
        if (!request.signal.aborted && this.connected)
          this.indexError = describeError(error).message;
      })
      .finally(() => {
        if (this.indexRequest === request) this.indexRequest = undefined;
      });
  }

  private applyIndex(messages: readonly ChatSectionMessage[]) {
    // The recent page receives fresh parts from the normal snapshot stream.
    // Earlier pages and windows are detached, so correct their subjects here.
    const subjects = new Map(messages.map((message) => [message.id, message]));
    const correct = (part: UiPart): UiPart => {
      if (part.kind !== "text" || part.entryId === undefined) return part;
      const message = subjects.get(part.entryId);
      if (!message) return part;
      const taskTodoId = message.todoId ?? null;
      if (
        (part.taskTodoId ?? null) === taskTodoId &&
        part.topic?.id === message.topic?.id &&
        part.topic?.title === message.topic?.title
      )
        return part;
      const { topic: _previous, ...rest } = part;
      return { ...rest, taskTodoId, ...(message.topic ? { topic: message.topic } : null) };
    };
    const earlier = this.props.model.earlierParts;
    const window = this.window;
    batch(() => {
      this.messages = messages;
      this.error = undefined;
      this.indexError = undefined;
      this.indexErrorDismissed = false;
      earlier.forEach((part, i) => {
        const corrected = correct(part);
        if (corrected !== part) earlier[i] = corrected;
      });
      if (window) {
        const parts = window.parts.map(correct);
        if (parts.some((part, i) => part !== window.parts[i])) this.window = { ...window, parts };
      }
    });
  }

  cancelRead() {
    this.windowRequest?.abort();
    this.windowRequest = undefined;
    this.loading = undefined;
    this.error = undefined;
  }

  returnToRecent() {
    this.cancelRead();
    this.show(undefined);
  }

  jump(cursor: string, anchor: string) {
    return this.read(cursor, "jump", anchor);
  }

  loadEarlier() {
    if (this.window?.cursor && !this.loading) void this.read(this.window.cursor, "earlier");
  }

  loadNewer() {
    if (this.window?.newerCursor && !this.loading) void this.read(this.window.newerCursor, "newer");
  }

  private show(window: HistoryWindow | undefined) {
    this.window = window;
    this.edgeErrors = {};
  }

  /** Adds the window to the live chat if nothing is missing between them. */
  private rejoin({ parts, cursor, newerCursor }: HistoryWindow) {
    const live = this.props.model.uiParts;
    const messages = entryIds(live);
    const shared = parts.findIndex(
      (part) => part.kind === "text" && part.entryId !== undefined && messages.has(part.entryId),
    );
    if (shared < 0 && newerCursor !== undefined) return false;
    const known = new Set(live.map((part) => part.id));
    const older = (shared < 0 ? parts : parts.slice(0, shared)).filter(({ id }) => !known.has(id));
    batch(() => {
      if (older.length) this.props.history.prepend(older, cursor);
      this.show(undefined);
    });
    return true;
  }

  private async read(cursor: string, direction: Edge | "jump", anchor?: string) {
    const previous = this.window;
    this.windowRequest?.abort();
    const request = new AbortController();
    this.windowRequest = request;
    this.loading = direction;
    this.error = undefined;
    if (direction !== "jump") this.edgeErrors = { ...this.edgeErrors, [direction]: undefined };
    try {
      const page = await ClientContext.consume(this)!.sessionChats.history(
        { sessionId: this.props.model.sessionId, cursor },
        { signal: request.signal },
      );
      if (request.signal.aborted) return false;
      if (anchor && !page.parts.some((part) => part.kind === "text" && part.entryId === anchor))
        throw new Error("This section was not found in Project Chat history.");
      if (page.cursor === cursor || page.newerCursor === cursor)
        throw new Error("Project Chat history did not advance.");
      const window = direction === "jump" || !previous ? page : extend(previous, page, direction);
      if (!this.rejoin(window)) {
        if (direction === "jump") this.show(window);
        else this.window = window;
      }
      return true;
    } catch (error) {
      if (request.signal.aborted) return false;
      const { message } = describeError(error);
      if (direction === "jump") this.error = message;
      else this.edgeErrors = { ...this.edgeErrors, [direction]: message };
      return false;
    } finally {
      if (this.windowRequest === request) {
        this.windowRequest = undefined;
        this.loading = undefined;
      }
    }
  }
}
