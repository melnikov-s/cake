import { observable, Store } from "r-state-tree";
import type { WorktreeOperationCatalog } from "../models/WorktreeOperationCatalog";
import { ClientContext } from "./context/ClientContext";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";
import { ToastContext } from "./context/ToastContext";
import { parseBatchMinutes } from "./ProjectSettingsStore";

/** Window-local submission state; only the backend projection grants authorization. */
export class AutoMergeStore extends Store<{ operations: WorktreeOperationCatalog }> {
  private readonly pending = observable(new Map<string, boolean>());
  private readonly startingBatches = observable(new Set<string>());
  /** Text of a queue's time field, from the first change until it is saved or dropped. */
  private readonly batchMinutesDrafts = observable(new Map<string, string>());

  private project(projectPath: string) {
    return ProjectCatalogContext.consume(this)!.find(projectPath);
  }

  forProject(projectPath: string) {
    return this.props.operations.autoMergeProjects.find((item) => item.projectPath === projectPath);
  }

  queueFor(projectPath: string) {
    return this.props.operations.mergeQueues.find((queue) =>
      queue.projectPaths.includes(projectPath),
    );
  }

  /** Whether finished work of this project goes through a merge queue, also while that is empty. */
  hasQueue(projectPath: string) {
    const project = this.project(projectPath);
    return Boolean(project?.settings.mergeCheckCommand.trim() || project?.mergeManagerSessionId);
  }

  /** The queue has no pause of its own: it merges a project's work while Auto-merge is on. */
  paused(projectPath: string) {
    return !this.forProject(projectPath)?.enabled;
  }

  /** The session that decides when this project's work merges, instead of the timer. */
  managerOf(projectPath: string) {
    return this.project(projectPath)?.mergeManagerSessionId;
  }

  batchMinutes(projectPath: string) {
    return this.project(projectPath)?.settings.mergeBatchMinutes;
  }

  batchMinutesText(projectPath: string) {
    return this.batchMinutesDrafts.get(projectPath) ?? String(this.batchMinutes(projectPath) ?? "");
  }

  batchMinutesValid(projectPath: string) {
    return parseBatchMinutes(this.batchMinutesText(projectPath)) !== undefined;
  }

  editBatchMinutes(projectPath: string, text: string) {
    this.batchMinutesDrafts.set(projectPath, text);
  }

  dropBatchMinutes(projectPath: string) {
    this.batchMinutesDrafts.delete(projectPath);
  }

  /** Saves an edited time. An invalid one stays in the field and is not saved. */
  async saveBatchMinutes(projectPath: string) {
    const draft = this.batchMinutesDrafts.get(projectPath);
    const minutes = draft === undefined ? undefined : parseBatchMinutes(draft);
    const settings = this.project(projectPath)?.settings;
    if (minutes === undefined || !settings || this.signal.aborted) return;
    try {
      if (minutes !== settings.mergeBatchMinutes)
        await ClientContext.consume(this)!.workspaces.setProjectSettings(projectPath, {
          ...settings,
          mergeBatchMinutes: minutes,
        });
    } catch (error) {
      if (!this.signal.aborted)
        ToastContext.consume(this)!.show({
          tone: "error",
          title: "Could not change how long the merge queue collects work",
          message: error instanceof Error ? error.message : String(error),
        });
    } finally {
      // The user may have typed on meanwhile.
      if (!this.signal.aborted && this.batchMinutesDrafts.get(projectPath) === draft)
        this.batchMinutesDrafts.delete(projectPath);
    }
  }

  starting(projectPath: string) {
    return this.startingBatches.has(projectPath);
  }

  async startBatch(projectPath: string) {
    if (this.signal.aborted || this.startingBatches.has(projectPath)) return;
    this.startingBatches.add(projectPath);
    try {
      await ClientContext.consume(this)!.managedWorktrees.startMergeBatch(projectPath);
    } catch (error) {
      if (!this.signal.aborted)
        ToastContext.consume(this)!.show({
          tone: "error",
          title: "Could not start the merge queue",
          message: error instanceof Error ? error.message : String(error),
        });
    } finally {
      if (!this.signal.aborted) this.startingBatches.delete(projectPath);
    }
  }

  pendingTarget(projectPath: string) {
    return this.pending.get(projectPath);
  }

  async toggle(projectPath: string) {
    // Shared across every control for this project, including unmount/remount during navigation.
    if (this.signal.aborted || this.pending.has(projectPath)) return;
    const enabled = !this.forProject(projectPath)?.enabled;
    this.pending.set(projectPath, enabled);
    try {
      // Let an accepted durable write finish if the window closes; never update a disposed Store.
      await ClientContext.consume(this)!.managedWorktrees.setAutoMerge(projectPath, enabled);
    } catch (error) {
      if (!this.signal.aborted)
        ToastContext.consume(this)!.show({
          tone: "error",
          title: "Could not change auto-merge",
          message: error instanceof Error ? error.message : String(error),
        });
    } finally {
      if (!this.signal.aborted) this.pending.delete(projectPath);
    }
  }
}
