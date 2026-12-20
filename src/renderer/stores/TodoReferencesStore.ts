import { observable, Store } from "r-state-tree";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";
import type { TodoListSource } from "./ProjectTodosStore";

/** Exact references are scoped to the owning chat, never to aggregate Workspace rows.
 * Batch overlapping readers (including repeated result cards) and release on unmount. */
export class TodoReferencesStore extends Store<{
  source(): TodoListSource | undefined;
  kind: "ids" | "targets";
  pinned?(): readonly string[];
  missing?(ids: readonly string[]): void;
  failed(message: string): void;
}> {
  private readonly readers = observable(new Map<symbol, readonly string[]>());
  items: readonly ProjectTodo[] = [];
  private request: AbortController | undefined;

  constructor(props: TodoReferencesStore["props"]) {
    super(props);
    this.reaction(
      () => {
        const source = this.props.source();
        const revision = source?.owner.todos.archiveRevision;
        if (!revision) return "";
        const keys = this.keys;
        return keys.length ? JSON.stringify([source.scope, revision, keys]) : "";
      },
      () => {
        this.request?.abort();
        const source = this.props.source();
        const keys = this.keys;
        if (!source?.owner.todos.archiveRevision || !keys.length) {
          this.items = [];
          return;
        }
        this.request = new AbortController();
        const signal = AbortSignal.any([this.signal, this.request.signal]);
        // A virtual list can mount many result cards during the same commit.
        queueMicrotask(() => void this.refresh(source.scope, keys, signal));
      },
    );
  }
  private get keys() {
    const keys = new Set(this.props.pinned?.());
    for (const reader of this.readers.values()) for (const key of reader) keys.add(key);
    if (this.props.kind === "ids")
      for (const item of this.props.source()?.owner.todos.items ?? []) keys.delete(item.id);
    return [...keys].sort();
  }
  retain(keys: readonly string[]) {
    const reader = Symbol();
    this.readers.set(reader, keys);
    return () => {
      this.readers.delete(reader);
    };
  }
  private async refresh(scope: string, keys: readonly string[], signal: AbortSignal) {
    if (signal.aborted) return;
    try {
      const client = ClientContext.consume(this)!.projectTodos;
      const items = new Map<string, ProjectTodo>();
      for (let start = 0; start < keys.length; start += 100) {
        const chunk = keys.slice(start, start + 100);
        const found =
          this.props.kind === "ids"
            ? await client.lookup({ scope, ids: chunk }, { signal })
            : await client.related({ scope, keys: chunk }, { signal });
        if (signal.aborted) return;
        for (const item of found) items.set(item.id, item);
      }
      this.items = [...items.values()];
      this.props.missing?.(keys.filter((key) => !items.has(key)));
    } catch (error) {
      if (!signal.aborted) this.props.failed(describeError(error).message);
    }
  }
}
