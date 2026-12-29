import { computed, observable, Store } from "r-state-tree";
import type { MergeBatchStart, MergeQueue } from "../../contracts/worktrees/auto-merge";
import type { MergeBatchCatalog } from "../models/MergeBatchCatalog";
import type { MergeCheckLog } from "../models/MergeCheckLog";
import type { WorktreeOperationCatalog } from "../models/WorktreeOperationCatalog";
import { hasMergeQueue, mergeQueueState } from "../lib/merge-queue-status";
import type { AutoMergeStore } from "./AutoMergeStore";
import type { Client } from "../client/Client";
import { ClientContext } from "./context/ClientContext";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";
import { ToastContext } from "./context/ToastContext";
import { parseBatchMinutes } from "./ProjectSettingsStore";

const emptyQueue: MergeQueue = { projectPaths: [], sessions: [] };

type Decision = "start" | "stop" | "hold" | "return";
const failureTitles = {
  start: "Could not start the merge queue",
  stop: "Could not stop the batch",
  hold: "Could not hold or release this work",
  return: "Could not send this work back",
} satisfies Record<Decision, string>;

/**
 * One window's view of the merge queues. The backend owns every queue; this only joins what it
 * reports and keeps what the user is about to decide.
 */
export class MergeQueueStore extends Store<{
  operations: WorktreeOperationCatalog;
  batches: MergeBatchCatalog;
  log: MergeCheckLog;
  autoMerge(): AutoMergeStore;
  /** The project whose queue the window shows in place of its Project Chat. */
  shown(): string | undefined;
}> {
  private readonly selected = observable(new Set<string>());
  private readonly pending = observable(new Set<Decision>());
  /** Text of a queue's time field, from the first change until it is saved or dropped. */
  private readonly batchMinutesDrafts = observable(new Map<string, string>());
  /** Work that the user is about to send back, with the note for it. */
  returning: { readonly sessionIds: readonly string[]; readonly note: string } | undefined;
  private checkId: string | undefined;

  constructor(props: MergeQueueStore["props"]) {
    super(props);
    // Nothing chosen for one project's queue may act on another one.
    this.reaction(
      () => this.shownProject,
      () => {
        this.selected.clear();
        this.returning = undefined;
        this.checkId = undefined;
      },
    );
  }

  private project(projectPath: string) {
    return ProjectCatalogContext.consume(this)!.find(projectPath);
  }

  @computed
  get shownProject() {
    const projectPath = this.props.shown();
    return projectPath !== undefined && this.listed(projectPath) ? projectPath : undefined;
  }

  /** Whether finished work of this project goes through a merge queue, also while that is empty. */
  hasQueue(projectPath: string) {
    return hasMergeQueue(this.project(projectPath));
  }

  /** Work can still wait in the queue of a project that has just given it up. */
  listed(projectPath: string) {
    return this.hasQueue(projectPath) || this.queueOf(projectPath) !== undefined;
  }

  private queueOf(projectPath: string) {
    return this.props.operations.mergeQueues.find((queue) =>
      queue.projectPaths.includes(projectPath),
    );
  }

  queue(projectPath: string): MergeQueue {
    return this.queueOf(projectPath) ?? emptyQueue;
  }

  /** What the queue does or waits for, with the time left until its next batch. */
  state(projectPath: string, left: string | undefined) {
    const queue = this.queue(projectPath);
    return mergeQueueState(queue, {
      start: this.batchStart(projectPath),
      manager:
        this.managerOf(projectPath) === undefined
          ? undefined
          : (queue.managers?.find((manager) => manager.projectPath === projectPath) ?? {}),
      holdReasons: this.holdReasons(projectPath),
      left,
    });
  }

  holdReasons(projectPath: string) {
    return [
      ...new Set(
        this.queue(projectPath).sessions.flatMap(
          ({ sessionId }) => this.holdReason(projectPath, sessionId) ?? [],
        ),
      ),
    ];
  }

  /** Why a session is held, by whoever decides for the queue or by its Project Chat. */
  holdReason(projectPath: string, sessionId: string) {
    const session = this.queue(projectPath).sessions.find((item) => item.sessionId === sessionId);
    if (!session?.held) return undefined;
    const { landingHolds } = this.props.operations;
    return session.holdReason ?? landingHolds.find((hold) => hold.sessionId === sessionId)?.reason;
  }

  /** Projects on one repository share a queue. */
  projectPaths(projectPath: string) {
    return [...new Set([projectPath, ...this.queue(projectPath).projectPaths])];
  }

  private work(projectPaths: readonly string[]) {
    return this.props.operations.mergeQueueWork.filter((work) =>
      projectPaths.includes(work.projectPath),
    );
  }

  /** Who works for this queue. */
  workers(projectPath: string) {
    return this.work(this.projectPaths(projectPath)).flatMap((work) => work.workers);
  }

  unfinished(projectPath: string) {
    return this.work(this.projectPaths(projectPath)).flatMap((work) => work.unfinished);
  }

  abandoned(projectPath: string) {
    return this.work(this.projectPaths(projectPath)).flatMap((work) => work.abandoned);
  }

  /** Whether a session is on its way through the queue, or works for it. */
  concerns(projectPath: string, sessionId: string) {
    return (
      this.queue(projectPath).sessions.some((session) => session.sessionId === sessionId) ||
      this.workers(projectPath).some((worker) => worker.sessionId === sessionId)
    );
  }

  waiting(projectPath: string) {
    return this.queue(projectPath).sessions.filter((session) => !session.inBatch);
  }

  /** The declaration that a session waits with. A decision about it names its exact commit. */
  request(sessionId: string) {
    return this.props.operations.autoMergeRequests.findLast((item) => item.sessionId === sessionId);
  }

  private batches(projectPath: string) {
    return this.props.batches.projectPath === projectPath ? this.props.batches.batches : [];
  }

  runningBatch(projectPath: string) {
    return this.queue(projectPath).activity
      ? this.batches(projectPath).find((batch) => batch.endedAt === undefined)
      : undefined;
  }

  history(projectPath: string) {
    return this.batches(projectPath).filter((batch) => batch.endedAt !== undefined);
  }

  check(projectPath: string, checkId: string | undefined) {
    return checkId === undefined
      ? undefined
      : this.batches(projectPath)
          .flatMap((batch) => batch.checks)
          .find((check) => check.id === checkId);
  }

  // What the user is about to decide.

  isSelected(sessionId: string) {
    return this.selected.has(sessionId);
  }

  /** Work can leave the queue while it is selected. */
  selection(projectPath: string) {
    return this.waiting(projectPath).filter(({ sessionId }) => this.selected.has(sessionId));
  }

  select(sessionIds: readonly string[], selected: boolean) {
    for (const sessionId of sessionIds)
      if (selected) this.selected.add(sessionId);
      else this.selected.delete(sessionId);
  }

  /** The user reads the output of one check at a time. */
  get openCheckId() {
    return this.shownProject === undefined ? undefined : this.checkId;
  }

  toggleOutput(checkId: string) {
    this.checkId = this.checkId === checkId ? undefined : checkId;
  }

  get output() {
    const { log } = this.props;
    return log.checkId !== undefined && log.checkId === this.openCheckId ? log : undefined;
  }

  isPending(decision: Decision) {
    return this.pending.has(decision);
  }

  /** Without a selection, everything that waits and is not held. */
  start(projectPath: string) {
    const chosen = this.selection(projectPath).filter((session) => !session.held);
    const sessions = chosen.flatMap(({ sessionId }) => this.reviewed(sessionId));
    return this.decide("start", async (client) => {
      await client.startMergeBatch(projectPath, chosen.length ? sessions : undefined);
      this.selected.clear();
    });
  }

  stop(projectPath: string) {
    return this.decide("stop", (client) => client.stopMergeBatch(projectPath));
  }

  hold(projectPath: string, sessionIds: readonly string[], held: boolean) {
    return this.decide("hold", async (client) => {
      await client.holdMergeWork(projectPath, { sessionIds, held });
      this.select(sessionIds, false);
    });
  }

  askForNote(sessionIds: readonly string[]) {
    this.returning = { sessionIds, note: "" };
  }

  editNote(note: string) {
    if (this.returning) this.returning = { ...this.returning, note };
  }

  dropNote() {
    if (!this.isPending("return")) this.returning = undefined;
  }

  /** The note stays if the work could not go back. */
  sendBack(projectPath: string) {
    const { returning } = this;
    if (!returning?.note.trim()) return undefined;
    const sessions = returning.sessionIds.flatMap((sessionId) => this.reviewed(sessionId));
    return this.decide("return", async (client) => {
      await client.returnMergeWork(projectPath, { sessions, note: returning.note });
      this.select(returning.sessionIds, false);
      this.returning = undefined;
    });
  }

  private reviewed(sessionId: string) {
    const request = this.request(sessionId);
    return request ? [{ sessionId, commit: request.commit }] : [];
  }

  private async decide(
    decision: Decision,
    run: (client: Client["managedWorktrees"]) => Promise<void>,
  ) {
    if (this.signal.aborted || this.pending.has(decision)) return;
    this.pending.add(decision);
    try {
      await run(this.client());
    } catch (error) {
      if (!this.signal.aborted) this.fail(failureTitles[decision], error);
    } finally {
      if (!this.signal.aborted) this.pending.delete(decision);
    }
  }

  private client() {
    return ClientContext.consume(this)!.managedWorktrees;
  }

  private fail(title: string, error: unknown) {
    ToastContext.consume(this)!.show({
      tone: "error",
      title,
      message: error instanceof Error ? error.message : String(error),
    });
  }

  // When batches start.

  /** With a queue, the project's Auto-merge preference says who starts its batches. */
  batchStart(projectPath: string): MergeBatchStart {
    const store = this.props.autoMerge();
    return (store.pendingTarget(projectPath) ?? store.forProject(projectPath)?.enabled)
      ? "automatic"
      : "manual";
  }

  switchingBatchStart(projectPath: string) {
    return this.props.autoMerge().pendingTarget(projectPath) !== undefined;
  }

  setBatchStart(projectPath: string, start: MergeBatchStart) {
    return this.batchStart(projectPath) === start
      ? undefined
      : this.props
          .autoMerge()
          .set(projectPath, start === "automatic", "Could not change when batches start");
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
        this.fail("Could not change how long the merge queue collects work", error);
    } finally {
      // The user may have typed on meanwhile.
      if (!this.signal.aborted && this.batchMinutesDrafts.get(projectPath) === draft)
        this.batchMinutesDrafts.delete(projectPath);
    }
  }
}
