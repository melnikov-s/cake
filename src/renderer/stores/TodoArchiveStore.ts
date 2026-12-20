import { Store } from "r-state-tree";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";
import type { TodoListSource } from "./ProjectTodosStore";

const pageSize = 20;
interface ArchiveRow {
  scope: string;
  item: ProjectTodo;
}

/** One disposable page shared by the project and aggregate Workspace views. */
export class TodoArchiveStore extends Store<{
  sources(): readonly TodoListSource[];
  query(): string;
  showFirst(item: ProjectTodo): void;
}> {
  expanded = false;
  loading = false;
  error: string | undefined;
  rows: readonly ArchiveRow[] = [];
  offset = 0;
  total = 0;
  private request: AbortController | undefined;

  constructor(props: TodoArchiveStore["props"]) {
    super(props);
    // Refresh an explicitly requested page, never warm the archive on projection updates.
    this.reaction(
      () => this.expanded && JSON.stringify(this.scopes),
      (next, previous) => {
        if (next && previous) void this.load(this.offset, false);
      },
    );
  }

  private get scopes() {
    return this.props
      .sources()
      .flatMap(({ scope, owner }) =>
        owner.todos.archiveRevision ? [{ scope, revision: owner.todos.archiveRevision }] : [],
      );
  }
  close() {
    this.request?.abort();
    this.expanded = false;
    this.error = undefined;
    this.rows = [];
    this.total = this.offset = 0;
    this.loading = false;
  }
  open() {
    this.expanded = true;
    void this.load(0, true);
  }
  search() {
    if (this.expanded) {
      this.rows = [];
      void this.load(0, false);
    }
  }
  get hasNext() {
    return this.offset + this.rows.length < this.total;
  }
  move(direction: -1 | 1) {
    void this.load(this.offset + direction * pageSize, true);
  }
  retry() {
    void this.load(this.offset, true);
  }

  private async load(offset: number, navigate: boolean) {
    this.request?.abort();
    this.request = new AbortController();
    const signal = AbortSignal.any([this.signal, this.request.signal]);
    this.loading = true;
    this.error = undefined;
    const query = this.props.query().trim();
    const rows: ArchiveRow[] = [];
    let total = 0;
    try {
      // Concatenate in catalog order. Fetch only the intersecting slice per owner;
      // after filling the page, ask only for counts, never for more archived rows.
      for (const { scope } of this.scopes) {
        const start = Math.max(0, offset - total);
        const remaining = pageSize - rows.length;
        const page = await ClientContext.consume(this)!.projectTodos.archive(
          { scope, ...(query && { query }), offset: start, limit: remaining },
          { signal },
        );
        if (signal.aborted) return;
        total += page.total;
        if (remaining && start < page.total)
          for (const item of page.items) rows.push({ scope, item });
      }
      if (offset && offset >= total) {
        void this.load(Math.max(0, Math.floor((total - 1) / pageSize) * pageSize), navigate);
        return;
      }
      this.rows = rows;
      this.total = total;
      this.offset = offset;
      if (navigate && rows[0]) this.props.showFirst(rows[0].item);
    } catch (error) {
      if (!signal.aborted) {
        this.rows = [];
        this.error = describeError(error).message;
      }
    } finally {
      if (!signal.aborted) this.loading = false;
    }
  }
}
