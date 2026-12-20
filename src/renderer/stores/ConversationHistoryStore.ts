import { observable, batch, Store } from "r-state-tree";
import type { Conversation } from "../models/Conversation";
import { ClientContext } from "./context/ClientContext";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { todoMessageMatches } from "../lib/todo-message-matches";
import { describeError } from "../lib/error-details";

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
    this.reaction(
      () => props.model.observedSnapshotRevision,
      (revision) => {
        if (revision !== 0) return;
        this.cancel();
        this.loaded = false;
        this.cursor = undefined;
        this.completedCursors.clear();
      },
    );
    this.effect(() => () => {
      this.cancel();
      props.model.earlierParts.splice(0);
    });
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

  /** Probe without publishing unrelated pages or moving the ordinary history cursor.
   * Only an explicit reader action commits the contiguous range (including gaps),
   * so clearing Focus still shows the originals in order. */
  async readAhead(cursor: string, signal: AbortSignal, todos?: readonly ProjectTodo[]) {
    const model = this.props.model;
    const generation = this.generation;
    let known: Set<string> | undefined;
    const visited = new Set<string>();
    const older: UiPart[] = [];
    let next: string | undefined = cursor;
    let matched = false;
    const current = () =>
      !signal.aborted &&
      !this.signal.aborted &&
      generation === this.generation &&
      model === this.props.model &&
      (!todos || cursor === this.nextCursor);
    // Never turn an upward wheel gesture into an unbounded history scan.
    const limit = todos ? 3 : 1;
    while (next !== undefined && visited.size < limit) {
      if (!current()) return;
      visited.add(next);
      const page = await ClientContext.consume(this)!.sessionChats.history(
        { sessionId: model.sessionId, cursor: next },
        { signal },
      );
      if (!current()) return;
      next = page.cursor;
      if (next !== undefined && (visited.has(next) || this.completedCursors.has(next)))
        throw new Error("Earlier history did not advance. Retry loading earlier messages.");
      const ids = (known ??= new Set(model.uiParts.map((part) => part.id)));
      const unique = page.parts.filter((part) => {
        if (ids.has(part.id)) return false;
        ids.add(part.id);
        return true;
      });
      older.unshift(...unique);
      if (
        !todos ||
        unique.some((part) => todos.some((todo) => todoMessageMatches(part, model.sessionId, todo)))
      ) {
        matched = true;
        break;
      }
    }
    if (!matched && next === undefined) return { kind: "exhausted" as const };
    return {
      kind: matched ? ("match" as const) : ("continue" as const),
      apply: () => {
        if (!current()) return false;
        batch(() => {
          model.earlierParts.unshift(...older);
          for (const key of visited) this.completedCursors.add(key);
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
      return result?.apply?.() ?? false;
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
