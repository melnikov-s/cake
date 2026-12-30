import { Store, observable, untracked } from "r-state-tree";
import type { ChangedFile, WorktreeChanges } from "../../contracts/worktrees/worktree-changes";
import { workingDirectoryEditorLocation } from "../../contracts/editor/editor-location";
import type { WorktreeStoreProps } from "./WorktreeStore";
import { ClientContext } from "./context/ClientContext";
import { SessionPresentationContext } from "./context/SessionPresentationContext";
import { ToastContext } from "./context/ToastContext";
import type { SideChatStore } from "./SideChatStore";
import { describeError } from "../lib/error-details";

export interface SessionChangesStoreProps {
  sessionId?(): string;
  workspacePath(): string;
  enabled(): boolean;
  isStreaming(): boolean;
  worktreeOperation: WorktreeStoreProps["operation"];
  panel(): SideChatStore;
}

/** One ordinary session's transient branch review, using the shared accessory slot. */
export class SessionChangesStore extends Store<SessionChangesStoreProps> {
  data: WorktreeChanges | undefined;
  /** The user's comparison base for this session's view; never persisted. */
  selectedBase: string | undefined;
  loading = false;
  width = 334;
  error: string | undefined;
  readonly expandedCommits = observable(new Set<string>());
  /** The same committed work by file or by commit. */
  committedView: "files" | "commits" = "files";
  uncommittedExpanded = true;
  private request = 0;
  private dataPath: string | undefined;

  constructor(props: SessionChangesStore["props"]) {
    super(props);
    this.effect(() => {
      const enabled = this.props.enabled();
      const path = this.props.workspacePath();
      untracked(() => {
        if (path !== this.dataPath) this.selectedBase = undefined;
        if (enabled) void this.refresh();
      });
    });
    this.effect(() => {
      if (!this.props.enabled() || !this.open) return;
      // inspectChanges is a fresh Git read, not a filesystem subscription. Edits
      // from VS Code, terminals and other sessions need no Cake turn to finish.
      let active = true;
      let timer: ReturnType<typeof setTimeout>;
      const poll = async () => {
        if (!this.loading) await this.refresh();
        if (active) timer = setTimeout(poll, 2_000);
      };
      timer = setTimeout(poll, 2_000);
      return () => {
        active = false;
        clearTimeout(timer);
      };
    });
    this.reaction(
      () => this.props.isStreaming(),
      (streaming, previous) => {
        if (previous && !streaming && this.props.enabled()) void this.refresh();
      },
    );
    this.reaction(
      () => {
        const operation = this.props.worktreeOperation();
        return operation && `${operation.operationId}:${operation.phase}`;
      },
      () => {
        if (this.props.enabled()) void this.refresh();
      },
    );
  }

  get open() {
    return this.props.panel().target?.changes === this;
  }

  close() {
    if (this.open) this.props.panel().close();
  }

  toggle() {
    if (this.open) this.props.panel().close();
    else {
      this.props.panel().open({ key: "changes", title: "Changes", changes: this });
      void this.refresh();
    }
  }

  setWidth(width: number) {
    this.width = width;
  }

  toggleCommit(hash: string) {
    if (this.expandedCommits.has(hash)) this.expandedCommits.delete(hash);
    else this.expandedCommits.add(hash);
  }

  showCommitted(view: "files" | "commits") {
    this.committedView = view;
  }

  toggleUncommitted() {
    this.uncommittedExpanded = !this.uncommittedExpanded;
  }

  selectBase(branch: string) {
    this.selectedBase = branch;
    void this.refresh();
  }

  /** Latest read wins; requests are cancelled with their owning session. */
  async refresh() {
    const request = ++this.request;
    const path = this.props.workspacePath();
    this.loading = true;
    try {
      const data = await ClientContext.consume(this)!.managedWorktrees.inspectChanges(
        {
          workspacePath: path,
          base: this.selectedBase,
        },
        { signal: this.signal },
      );
      if (this.signal.aborted || request !== this.request) return;
      this.data = data;
      this.dataPath = path;
      this.error = undefined;
      if (this.selectedBase !== data.base) this.selectedBase = undefined;
    } catch (error) {
      if (!this.signal.aborted && request === this.request)
        this.error = describeError(error).message;
    } finally {
      if (!this.signal.aborted && request === this.request) this.loading = false;
    }
  }

  /** Without it, a file opens as its current text. */
  get editorAvailable() {
    return SessionPresentationContext.consume(this)!.editorAvailable;
  }

  async openFile(file: ChangedFile, committed = false) {
    const location = workingDirectoryEditorLocation(
      committed && this.data?.baseRevision
        ? {
            path: file.path,
            view: "changes",
            base: this.data.baseRevision,
            revision: this.data.headRevision,
            side: file.deleted ? "before" : "after",
          }
        : {
            path: file.path,
            view: "changes",
            base: this.data?.baseRevision ?? this.data?.headRevision,
            side: file.workingTreeExists ? "after" : "before",
          },
    );
    // Presentation reports a failed open as a toast.
    await SessionPresentationContext.consume(this)!.openFile(location);
  }

  async openWorkspaceChanges() {
    try {
      if (await SessionPresentationContext.consume(this)!.openWorkspaceChanges()) this.close();
    } catch (error) {
      if (this.signal.aborted) return;
      const described = describeError(error);
      // A one-off action failure; the panel error is reserved for reading changes.
      ToastContext.consume(this)?.show({
        tone: "error",
        title: "Could not open changes in VS Code",
        message: described.message,
        coalesceKey: "open-workspace-changes",
      });
    }
  }
}
