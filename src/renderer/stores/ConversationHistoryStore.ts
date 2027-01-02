import { observable, batch, Store } from "r-state-tree";
import type { Conversation } from "../models/Conversation";
import { ClientContext } from "./context/ClientContext";
import type { ConversationFileSearch } from "../../contracts/conversations/conversation-data";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { todoMessageMatches } from "../lib/todo-message-matches";
import { describeError } from "../lib/error-details";
import { readableParts } from "../reducers/readableParts";

// A gap can span enough pages to exceed the argument limit of unshift(...parts).
// Shift the existing history once and publish the entire range together.
function prependParts(history: UiPart[], parts: readonly UiPart[]) {
  if (!parts.length) return;
  batch(() => {
    const previous = history.length;
    history.length += parts.length;
    if (previous) history.copyWithin(parts.length, 0, previous);
    for (const [index, part] of parts.entries()) history[index] = part;
  });
}

/** Window-local paging workflow. Pi owns disk originals; Conversation owns their
 * transient projection. One request at a time; disposal cancels reads, never model runs. */
export class ConversationHistoryStore extends Store<{
  model: Conversation;
}> {
  loading = false;
  error: string | undefined;
  private loaded = false;
  private cursor: string | undefined;
  private generation = 0;
  private request: { controller: AbortController; done: Promise<boolean> } | undefined;
  private readers = 0;
  private readonly completedCursors = observable(new Set<string>());

  constructor(props: ConversationHistoryStore["props"]) {
    super(props);
    const restart = () => {
      this.cancel();
      this.loaded = false;
      this.cursor = undefined;
      this.completedCursors.clear();
    };
    this.reaction(
      () => props.model.observedSnapshotRevision,
      (revision) => {
        if (revision === 0) restart();
      },
    );
    // A snapshot that no longer meets the loaded pages drops them.
    this.reaction(
      () => props.model.earlierParts.length > 0,
      (loaded) => {
        if (!loaded) restart();
      },
    );
    this.effect(() => () => {
      this.cancel();
      props.model.earlierParts.splice(0);
    });
  }

  get awaitingInitialPage() {
    const model = this.props.model;
    return model.lifecycleObserved && !model.transcriptCurrent && !model.observationError;
  }

  get initialPageError() {
    const model = this.props.model;
    return model.transcriptCurrent ? undefined : model.observationError;
  }

  get hasMore() {
    return this.nextCursor !== undefined;
  }

  get nextCursor() {
    return this.loaded ? this.cursor : this.props.model.historyCursor;
  }

  /** A hidden/switched transcript must not keep a stalled read (or its runtime lease) alive. */
  retain() {
    this.readers += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.readers === 0) this.cancel();
    };
  }

  private cancel() {
    this.generation += 1;
    this.request?.controller.abort();
    this.request = undefined;
    this.loading = false;
    this.error = undefined;
  }

  /** True when a page advanced. Explicit navigation can join a reader-initiated load. */
  load(): Promise<boolean> {
    if (this.request) return this.request.done;
    const cursor = this.nextCursor;
    if (cursor === undefined || this.signal.aborted) return Promise.resolve(false);
    const controller = new AbortController();
    const generation = this.generation;
    const done = Promise.withResolvers<boolean>();
    this.request = { controller, done: done.promise };
    this.loading = true;
    this.error = undefined;
    void this.loadPage(cursor, controller, generation).then(done.resolve, done.reject);
    return done.promise;
  }

  /** Adds messages read elsewhere that end where the loaded ones start; `cursor` continues them. */
  prepend(parts: readonly UiPart[], cursor: string | undefined) {
    this.cancel();
    prependParts(this.props.model.earlierParts, parts);
    this.cursor = cursor;
    this.loaded = true;
  }

  /** Looks for files beyond a cursor without adding messages to the chat. */
  async readFiles(search: Omit<ConversationFileSearch, "sessionId">, signal: AbortSignal) {
    const { sessionId } = this.props.model;
    const page = await ClientContext.consume(this)!.sessionChats.findFiles(
      { ...search, sessionId },
      { signal: AbortSignal.any([this.signal, signal]) },
    );
    return { ...page, parts: readableParts(page.parts, sessionId, "leave-out") };
  }

  /** Probe without publishing unrelated pages or moving the ordinary history cursor.
   * Applying a match commits the contiguous range (including gaps), so clearing
   * Focus still shows the originals in order. */
  async readAhead(cursor: string, signal: AbortSignal, todos?: readonly ProjectTodo[]) {
    const model = this.props.model;
    const generation = this.generation;
    const uniqueParts = (parts: readonly UiPart[], ids: Set<string>) =>
      parts.filter((part) => {
        if (ids.has(part.id)) return false;
        ids.add(part.id);
        return true;
      });
    const loadedIds = () => new Set(model.uiParts.map((part) => part.id));
    let known: Set<string> | undefined;
    const pages = new Map<string, UiPart[] | undefined>();
    let next: string | undefined = cursor;
    let matched = false;
    let continuesFocus = false;
    const current = () =>
      !signal.aborted &&
      !this.signal.aborted &&
      generation === this.generation &&
      model === this.props.model &&
      (!todos || cursor === this.nextCursor);
    const read = async (key: string) => {
      const page = await ClientContext.consume(this)!.sessionChats.history(
        { sessionId: model.sessionId, cursor: key },
        { signal },
      );
      return { ...page, parts: readableParts(page.parts, model.sessionId, "leave-out") };
    };
    while (next !== undefined) {
      if (!current()) return;
      const key: string = next;
      const page = await read(key);
      if (!current()) return;
      next = page.cursor;
      if (
        next !== undefined &&
        (next === key || pages.has(next) || this.completedCursors.has(next))
      )
        throw new Error("Earlier history did not advance. Retry loading earlier messages.");
      const unique = uniqueParts(page.parts, (known ??= loadedIds()));
      const matches =
        todos &&
        unique.filter((part) =>
          todos.some((todo) => todoMessageMatches(part, model.sessionId, todo)),
        );
      matched = !matches || matches.length > 0;
      if (todos && matches?.length) {
        // The first loaded reply answers a message on this page.
        const reply = model.uiParts.find((part) => part.kind === "text");
        continuesFocus =
          reply?.kind === "text" &&
          reply.role === "assistant" &&
          todos.some((todo) => todoMessageMatches(reply, model.sessionId, todo));
      }
      // Keep the common short gap ready. Beyond that, retain only cursors and
      // IDs, not every unrelated message body in a potentially huge chat.
      pages.set(key, matched || pages.size < 3 ? unique : undefined);
      if (matched) break;
    }
    if (!matched) return { kind: "exhausted" as const };
    return {
      kind: "match" as const,
      continuesFocus,
      apply: async () => {
        if (!current()) return false;
        // Restore skipped pages only when applying. Publish once so the list can
        // anchor the reader across the entire prepend.
        const range: UiPart[][] = [];
        let ids: Set<string> | undefined;
        for (const [key, cached] of pages) {
          if (cached) {
            range.push(cached);
            continue;
          }
          const page = await read(key);
          if (!current()) return false;
          if (!ids) {
            ids = loadedIds();
            for (const parts of range) for (const part of parts) ids.add(part.id);
          }
          range.push(uniqueParts(page.parts, ids));
        }
        batch(() => {
          prependParts(model.earlierParts, range.length === 1 ? range[0]! : range.reverse().flat());
          for (const key of pages.keys()) this.completedCursors.add(key);
          this.cursor = next;
          this.loaded = true;
        });
        return true;
      },
    };
  }

  private async loadPage(cursor: string, controller: AbortController, generation: number) {
    const signal = AbortSignal.any([this.signal, controller.signal]);
    if (signal.aborted) return false;
    try {
      const result = await this.readAhead(cursor, signal);
      return (await result?.apply?.()) ?? false;
    } catch (error) {
      if (!signal.aborted && generation === this.generation)
        this.error = describeError(error).message;
      return false;
    } finally {
      if (!signal.aborted && generation === this.generation) {
        this.loading = false;
        this.request = undefined;
      }
    }
  }
}
