import { batch, computed, Store } from "r-state-tree";
import type { IndexedPassageFact } from "../../contracts/cake-chats/project-chat-sections";
import type { UiPart } from "../../contracts/conversations/session-contract";
import type { Conversation } from "../models/Conversation";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";

interface HistoryWindow {
  readonly parts: readonly UiPart[];
  readonly cursor?: string;
  readonly newerCursor?: string;
}

/** Visible Project Chat owns index demand and a separate, bounded jump window.
 * A jump never advances or fills gaps in the ordinary contiguous pager. */
export class ProjectChatScrollNavigatorStore extends Store<{ model: Conversation }> {
  facts: readonly IndexedPassageFact[] | undefined;
  window: HistoryWindow | undefined;
  loading = false;
  error: string | undefined;
  indexError: string | undefined;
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
        ] as const,
      () => this.refreshIndex(),
    );
    this.effect(() => () => {
      this.indexRequest?.abort();
      this.windowRequest?.abort();
    });
  }

  @computed
  get hasNewer() {
    const window = this.window;
    if (!window) return false;
    if (window.newerCursor) return true;
    // The cursor only says we reached the end when the detached page was read.
    // Compare settled Durable message positions so later arrivals still point
    // readers to the live transcript, without refreshing or moving this window.
    const lastLoaded = window.parts.findLast(
      (part) => part.kind === "text" && part.entryId && /^[1-9]\d*$/.test(part.entryId),
    );
    const lastLive = this.props.model.parts.findLast(
      (part) =>
        part.kind === "text" &&
        part.deliveryState !== "queued" &&
        part.deliveryState !== "steering" &&
        part.piId &&
        /^[1-9]\d*$/.test(part.piId),
    );
    return (
      lastLoaded?.kind === "text" &&
      lastLive !== undefined &&
      Number(lastLive.piId) > Number(lastLoaded.entryId)
    );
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
      !this.props.model.historyCursor
    )
      return;
    const request = new AbortController();
    this.indexRequest = request;
    this.indexError = undefined;
    const client = ClientContext.consume(this)!;
    const target = { sessionId: this.props.model.sessionId };
    void (async () => {
      while (this.indexDirty && !request.signal.aborted) {
        this.indexDirty = false;
        const { facts } = await client.sessionChats.projectChatSections(target, {
          signal: request.signal,
        });
        if (request.signal.aborted) return;
        if (facts) this.applyIndex(facts);
        else this.indexDirty = true;
      }
    })()
      .catch((error: unknown) => {
        if (!request.signal.aborted) this.indexError = describeError(error).message;
      })
      .finally(() => {
        if (this.indexRequest === request) this.indexRequest = undefined;
      });
  }

  private applyIndex(facts: readonly IndexedPassageFact[]) {
    const earlier = this.props.model.earlierParts;
    const window = this.window;
    // The recent page receives fresh parts from the normal snapshot stream.
    // Earlier windows are detached, so update their identity-only overlays too.
    const loadedInputs = new Map<string, IndexedPassageFact | undefined>();
    for (const part of [...earlier, ...(window?.parts ?? [])]) {
      if (part.kind === "text" && part.projectChatInput)
        loadedInputs.set(part.projectChatInput.id, undefined);
    }
    if (loadedInputs.size) {
      for (const fact of facts) {
        if (
          fact.inputId &&
          loadedInputs.has(fact.inputId) &&
          (!loadedInputs.get(fact.inputId) || fact.kind === "human")
        )
          loadedInputs.set(fact.inputId, fact);
      }
    }
    const correct = (part: UiPart): UiPart => {
      const fact =
        part.kind === "text" && part.projectChatInput && loadedInputs.get(part.projectChatInput.id);
      if (!fact || part.kind !== "text") return part;
      const todoId = fact.todoId ?? null;
      // A waiting topic can turn out to continue the previous one, which removes its heading.
      const topicTitle =
        part.role !== "user" || part.topicTitle === undefined
          ? part.topicTitle
          : fact.newTopic
            ? fact.title
            : null;
      if (
        (part.taskTodoId ?? null) === todoId &&
        part.taskAttributionPending === fact.pending &&
        part.topicTitle === topicTitle &&
        part.topic?.id === fact.topic?.id &&
        part.topic?.state === fact.topic?.state
      )
        return part;
      const { topic: _previous, ...rest } = part;
      return {
        ...rest,
        taskTodoId: todoId,
        taskAttributionPending: fact.pending,
        topicTitle,
        ...(fact.topic ? { topic: fact.topic } : null),
      };
    };
    batch(() => {
      this.facts = facts;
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
    this.loading = false;
    this.error = undefined;
  }

  returnToRecent() {
    this.cancelRead();
    this.window = undefined;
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

  private async read(cursor: string, direction: "earlier" | "newer" | "jump", anchor?: string) {
    const previous = this.window;
    this.windowRequest?.abort();
    const request = new AbortController();
    this.windowRequest = request;
    this.loading = true;
    this.error = undefined;
    try {
      const page = await ClientContext.consume(this)!.sessionChats.history(
        { sessionId: this.props.model.sessionId, cursor },
        { signal: request.signal },
      );
      if (request.signal.aborted) return false;
      if (anchor && !page.parts.some((part) => part.id === anchor))
        throw new Error("This section was not found in Project Chat history.");
      if (page.cursor === cursor || page.newerCursor === cursor)
        throw new Error("Project Chat history did not advance.");
      if (direction === "jump" || !previous) this.window = page;
      else {
        const ids = new Set(previous.parts.map((part) => part.id));
        const incoming = page.parts.filter((part) => !ids.has(part.id));
        if (direction === "earlier")
          this.window = {
            ...page,
            newerCursor: previous.newerCursor,
            parts: [...incoming, ...previous.parts],
          };
        else {
          // Overlapping projections may finish a tool that had been clipped at the
          // previous newer edge. Refresh it in place without duplicating messages.
          const updated = new Map(
            page.parts.filter((part) => part.kind === "tool").map((part) => [part.id, part]),
          );
          this.window = {
            ...previous,
            newerCursor: page.newerCursor,
            parts: [...previous.parts.map((part) => updated.get(part.id) ?? part), ...incoming],
          };
        }
      }
      return true;
    } catch (error) {
      if (!request.signal.aborted) this.error = describeError(error).message;
      return false;
    } finally {
      if (this.windowRequest === request) {
        this.windowRequest = undefined;
        this.loading = false;
      }
    }
  }
}
