import { observable, Store } from "r-state-tree";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";
import type { TodoListSource } from "./ProjectTodosStore";

interface TargetRead {
  request?: AbortController;
  items?: readonly ProjectTodo[];
}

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
  private readonly targets = observable(new Map<string, TargetRead>());
  private targetRevision = "";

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
        if (this.props.kind === "targets") {
          this.syncTargets(source, keys);
          return;
        }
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
  // The RPC caps results, not just inputs. Give each target its own budget and
  // share pending reads, hits and misses while that target stays mounted.
  private syncTargets(source: TodoListSource | undefined, keys: readonly string[]) {
    const revision = source?.owner.todos.archiveRevision;
    const version = JSON.stringify([source?.scope, revision]);
    const needed = new Set(revision ? keys : []);
    for (const [key, target] of this.targets) {
      if (version === this.targetRevision && needed.has(key)) continue;
      target.request?.abort();
      this.targets.delete(key);
    }
    this.targetRevision = version;
    for (const key of needed) if (!this.targets.has(key)) this.targets.set(key, {});
    this.publishTargets();
    if (source && needed.size) this.startTargets(source.scope);
  }
  private publishTargets() {
    const items = new Map<string, ProjectTodo>();
    for (const target of this.targets.values())
      for (const item of target.items ?? []) items.set(item.id, item);
    this.items = [...items.values()];
  }
  private startTargets(scope: string) {
    let available = 4;
    for (const target of this.targets.values()) if (target.request) available--;
    for (const [key, target] of this.targets) {
      if (!available) break;
      if (target.request || target.items) continue;
      available--;
      void this.readTarget(scope, key, target);
    }
  }
  private async readTarget(scope: string, key: string, target: TargetRead) {
    target.request = new AbortController();
    const signal = AbortSignal.any([this.signal, target.request.signal]);
    try {
      const client = ClientContext.consume(this)!.projectTodos;
      target.items = await client.related({ scope, keys: [key] }, { signal });
      if (!signal.aborted && target.items.length) this.publishTargets();
    } catch (error) {
      target.items = [];
      if (!signal.aborted) this.props.failed(describeError(error).message);
    } finally {
      target.request = undefined;
      if (!signal.aborted) this.startTargets(scope);
    }
  }
  private async refresh(scope: string, keys: readonly string[], signal: AbortSignal) {
    if (signal.aborted) return;
    try {
      const client = ClientContext.consume(this)!.projectTodos;
      const items = new Map<string, ProjectTodo>();
      for (let start = 0; start < keys.length; start += 100) {
        const chunk = keys.slice(start, start + 100);
        const found = await client.lookup({ scope, ids: chunk }, { signal });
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
