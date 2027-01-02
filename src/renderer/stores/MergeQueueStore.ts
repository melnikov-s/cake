import { computed, observable, Store } from "r-state-tree";
import {
  defaultProjectSettings,
  type MergeBatchStart,
  type ProjectSettings,
} from "../../contracts/application/application-data";
import type { MergeNowResult, ReviewedSession } from "../../contracts/worktrees/merge-manager";
import type { MergeQueueRestart } from "../../contracts/worktrees/merge-stop-text";
import {
  failedBefore,
  groupRuns,
  logPathOf,
  repairFor,
  skippedSteps,
  stepsOfCheck,
  type MergeCheckLogTarget,
} from "../../contracts/worktrees/merge-queue-history";
import type { MergeBatchCatalog } from "../models/MergeBatchCatalog";
import type { MergeCheckLog } from "../models/MergeCheckLog";
import type { WorktreeOperationCatalog } from "../models/WorktreeOperationCatalog";
import {
  mergeBatchFields,
  mergeBatchTexts,
  readMergeBatchTexts,
  type MergeBatchField,
  type MergeBatchTexts,
} from "../lib/merge-batch-settings";
import {
  isRequestShown,
  standstillOf,
  withRequest,
  type MergeQueueRequest,
  type RequestedMergeQueue,
} from "../lib/merge-queue-requests";
import {
  checkingSince,
  hasMergeQueue,
  mergeQueueState,
  stoppedByLabel,
} from "../lib/merge-queue-status";
import { applyEarlierMergeCheckOutput } from "../reducers/MergeCheckLogReducer";
import type { AutoMergeStore } from "./AutoMergeStore";
import type { Client } from "../client/Client";
import { ClientContext } from "./context/ClientContext";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";
import { ToastContext } from "./context/ToastContext";

const emptyQueue: RequestedMergeQueue = { projectPaths: [], sessions: [] };
/** Cake shows what it accepted within a moment, unless something keeps it from looking. */
const SHOWN_WITHIN_MS = 10_000;

/** What the user decides in a dialog, which stays open until Cake answers. */
type Decision = "return" | "merge-now";
const failureTitles = {
  start: "Could not start the merge queue",
  add: "Could not add this work",
  stop: "Could not stop the batch",
  hold: "Could not hold or release this work",
  return: "Could not send this work back",
  "merge-now": "Could not merge now",
} satisfies Record<Decision | MergeQueueRequest["kind"], string>;

/** How the queue and the user's work of one session stand. */
export interface MergeQueueEntry {
  /** Why work that the user had added came back. */
  readonly problem?: string | undefined;
  readonly change?: {
    /** It is in the queue now, so `run` takes it out. Otherwise it adds the work. */
    readonly queued: boolean;
    readonly pending: boolean;
    run(): Promise<void>;
  };
}

/**
 * One window's view of the merge queues. The backend owns every queue; this only joins what it
 * reports with what the user asked for a moment ago, and keeps what the user is about to decide.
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
  /** Worktrees whose work the user is adding to a queue or taking out. */
  private readonly entering = observable(new Set<string>());
  /** What the backend's queues do not show yet. Each goes as soon as they do. */
  private readonly requests = observable(
    new Map<
      string,
      MergeQueueRequest & { readonly projectPath: string; readonly accepted?: boolean }
    >(),
  );
  /** Text of a project's fields for batches, from the first change until it is saved or dropped. */
  private readonly batchDrafts = observable(new Map<string, Partial<MergeBatchTexts>>());
  /** What the user switched, until it is saved. */
  private readonly switching = observable(
    new Map<string, Pick<Partial<ProjectSettings>, "mergeBatchStart" | "mergeQueueEnabled">>(),
  );
  /** Work that the user is about to send back, with the note for it. */
  returning: { readonly sessionIds: readonly string[]; readonly note: string } | undefined;
  /** Work that the user is about to add to this batch while it runs, as it was then. */
  adding:
    | { readonly batchId: string; readonly sessions: ReadonlyArray<ReviewedSession> }
    | undefined;
  private stepKey: string | undefined;
  /** The last save of project settings, which the next one waits for. */
  private saving: Promise<void> = Promise.resolve();
  /** Of the output before what is loaded. */
  loadingEarlier = false;
  earlierError: string | undefined;
  /** What the user is about to merge without the complete check: the running batch, or only this
   * work, which leaves that batch if it is in it. `moved`: the target has other commits than the ones that it was asked for. */
  mergingNow:
    | {
        readonly work: { readonly batchId: string } | { readonly sessionIds: readonly string[] };
        readonly moved?: Extract<MergeNowResult, { outcome: "target-moved" }>;
      }
    | undefined;

  constructor(props: MergeQueueStore["props"]) {
    super(props);
    // Nothing chosen for one project's queue may act on another one.
    this.reaction(
      () => this.shownProject,
      () => {
        this.selected.clear();
        this.returning = undefined;
        this.adding = undefined;
        this.stepKey = undefined;
        this.mergingNow = undefined;
      },
    );
    this.reaction(
      () =>
        [...this.requests].flatMap(([id, request]) => {
          const queue = this.queueOf(request.projectPath);
          return queue && !isRequestShown(queue, request) ? [] : [id];
        }),
      (shown) => {
        for (const id of shown) this.requests.delete(id);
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

  /** The backend's queue, with what the user asked of it and it does not show yet. */
  queue(projectPath: string): RequestedMergeQueue {
    const queue = this.queueOf(projectPath);
    if (!queue) return emptyQueue;
    return [...this.requests.values()]
      .filter(
        (request) =>
          queue.projectPaths.includes(request.projectPath) && !isRequestShown(queue, request),
      )
      .reduce<RequestedMergeQueue>(withRequest, queue);
  }

  /** What the queue does or waits for, with the time left until its next batch. */
  state(projectPath: string, left: string | undefined) {
    const queue = this.queue(projectPath);
    return mergeQueueState(queue, {
      start: this.startOf(projectPath),
      manager:
        this.managerOf(projectPath) === undefined
          ? undefined
          : (queue.managers?.find((manager) => manager.projectPath === projectPath) ?? {}),
      holdReasons: this.holdReasons(projectPath),
      left,
      agentIsIdle: this.batchAgent(projectPath)?.idleSince !== undefined,
    });
  }

  /** Who gets the queue going again after a stop. */
  restart(projectPath: string): MergeQueueRestart {
    const { startsAt, stopped } = this.queue(projectPath);
    if (startsAt !== undefined) return "timer";
    if (this.startOf(projectPath) === "manual") return "user";
    if (this.managerOf(projectPath) !== undefined) return "manager";
    return stopped === "user" || stopped === "agent" ? "whoever-wants" : "project-chat";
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

  /** Why nothing merges, what the view calls that, and who repairs it. */
  standstill(projectPath: string) {
    const queue = this.queue(projectPath);
    const problem = queue.problem ?? queue.paused;
    if (!problem) return undefined;
    // A stop that somebody wanted is explained too, but it is no problem.
    const wanted =
      problem === queue.problem && (queue.stopped === "user" || queue.stopped === "agent");
    return {
      problem,
      wanted,
      headline: wanted ? stoppedByLabel(queue.stopped) : problem.summary,
      repairs: this.workers(projectPath).filter(
        ({ role }) => role === "repair-target" || role === "repair-batch",
      ),
    };
  }

  /** The work of the batch that this stop or pause ended, for as long as the history has it. */
  stoppedWith(projectPath: string) {
    const { activity, problem, paused } = this.queue(projectPath);
    const { summary, checkId } = problem ?? paused ?? {};
    const batch =
      activity === undefined && summary !== undefined
        ? this.history(projectPath).find(
            (item) => item.problem?.summary === summary && item.problem.checkId === checkId,
          )
        : undefined;
    return new Set(
      batch?.sessions.flatMap(({ sessionId, outcome }) => (outcome === "left" ? [sessionId] : [])),
    );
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

  /** The session that decides about the running batch, and what it waits for. */
  batchAgent(projectPath: string) {
    const { agentSessionId } = this.queue(projectPath);
    return agentSessionId === undefined
      ? undefined
      : this.workers(projectPath).find(({ sessionId }) => sessionId === agentSessionId);
  }

  unfinished(projectPath: string) {
    return this.work(this.projectPaths(projectPath)).flatMap((work) => work.unfinished);
  }

  abandoned(projectPath: string) {
    return this.work(this.projectPaths(projectPath)).flatMap((work) => work.abandoned);
  }

  /** Whether a session is on its way through the queue, or works for it. */
  concerns(projectPath: string, sessionId: string) {
    const { sessions, closing } = this.queue(projectPath);
    return (
      sessions.some((session) => session.sessionId === sessionId) ||
      closing?.includes(sessionId) ||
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

  /**
   * What the user can do in a session about its place in the queue. Undefined if nothing: the
   * project has no queue, or the finished work of this session joins by itself.
   */
  entry(
    { sessionId, workspacePath }: { sessionId: string; workspacePath: string },
    projectPath: string,
    delegated: boolean,
  ): MergeQueueEntry | undefined {
    const request = this.props.operations.autoMergeRequests.findLast(
      (item) => item.workspacePath === workspacePath,
    );
    const joinsByItself =
      delegated && this.props.autoMerge().forProject(projectPath)?.enabled === true;
    const queued =
      request?.queuedAt !== undefined && request.state === "ready" && request.readyToMerge;
    const problem =
      request?.addedByUser && request.state === "failed" && !request.reviewSuperseded
        ? request.outcome?.message
        : undefined;
    if (
      queued ? joinsByItself && !request.addedByUser : joinsByItself || !this.hasQueue(projectPath)
    )
      return problem === undefined ? undefined : { problem };
    const input = { workspacePath, sessionId };
    return {
      problem,
      change: {
        queued,
        pending: this.entering.has(workspacePath),
        run: () =>
          this.enter(
            workspacePath,
            (client) =>
              queued ? client.takeOutOfMergeQueue(input) : client.addToMergeQueue(input),
            queued ? "Could not take this work out" : "Could not add this work",
          ),
      },
    };
  }

  private async enter(
    workspacePath: string,
    run: (client: Client["managedWorktrees"]) => Promise<void>,
    failure: string,
  ) {
    if (this.signal.aborted || this.entering.has(workspacePath)) return;
    this.entering.add(workspacePath);
    try {
      await run(this.client());
    } catch (error) {
      if (!this.signal.aborted) this.fail(failure, error);
    } finally {
      if (!this.signal.aborted) this.entering.delete(workspacePath);
    }
  }

  private batches(projectPath: string) {
    return this.props.batches.projectPath === projectPath ? this.props.batches.batches : [];
  }

  runningBatch(projectPath: string) {
    return this.queue(projectPath).activity
      ? // Waiting work can merge beside it, in a batch that began later.
        this.batches(projectPath).findLast((batch) => batch.endedAt === undefined)
      : undefined;
  }

  history(projectPath: string) {
    return this.batches(projectPath).filter((batch) => batch.endedAt !== undefined);
  }

  /** Finished batches and what merged on the fast track, newest first. */
  merges(projectPath: string) {
    const outside =
      this.props.batches.projectPath === projectPath ? this.props.batches.outside : [];
    return [
      ...this.history(projectPath).map((batch) => ({
        kind: "batch" as const,
        at: batch.endedAt ?? batch.startedAt,
        batch,
      })),
      ...outside.flatMap((merge) =>
        merge.how === "fast-track"
          ? [{ kind: "fast-track" as const, at: merge.mergedAt, merge }]
          : [],
      ),
    ].sort((a, b) => b.at - a.at);
  }

  check(projectPath: string, checkId: string | undefined) {
    return checkId === undefined
      ? undefined
      : this.batches(projectPath)
          .flatMap((batch) => batch.checks)
          .find((check) => check.id === checkId);
  }

  private steps(projectPath: string) {
    return this.batches(projectPath).flatMap((batch) =>
      groupRuns(batch.checks).flatMap((runs) => stepsOfCheck(runs, batch.endedAt !== undefined)),
    );
  }

  /** The step in which each of these runs ended. */
  lastSteps(projectPath: string, checkIds: readonly string[]) {
    return this.steps(projectPath).filter(
      ({ run, last }) => last && run && checkIds.includes(run.id),
    );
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

  /** The user reads the log of one step at a time. It can be open before the step starts. */
  @computed
  get openStep() {
    const { shownProject, stepKey } = this;
    return shownProject === undefined || stepKey === undefined
      ? undefined
      : this.steps(shownProject).find((step) => step.key === stepKey);
  }

  toggleStep(key: string) {
    this.stepKey = this.stepKey === key ? undefined : key;
    this.loadingEarlier = false;
    this.earlierError = undefined;
  }

  /** The log to read. Undefined if the open step has none. */
  @computed
  get openLog(): MergeCheckLogTarget | undefined {
    const { run, position = 0, startedAt } = this.openStep ?? {};
    return run && startedAt !== undefined && (run.endedAt === undefined || logPathOf(run, position))
      ? { checkId: run.id, step: position }
      : undefined;
  }

  get output() {
    const { log } = this.props;
    const { openLog } = this;
    return openLog && log.checkId === openLog.checkId && log.step === openLog.step
      ? log
      : undefined;
  }

  async loadEarlierOutput() {
    const { openLog: target, output, stepKey } = this;
    const before = output?.parts[0]?.from;
    if (!target || !output || !before || this.loadingEarlier) return;
    const isCurrent = () => !this.signal.aborted && this.stepKey === stepKey;
    this.loadingEarlier = true;
    this.earlierError = undefined;
    try {
      const part = await this.client().readMergeCheckOutput({ ...target, before });
      if (!isCurrent()) return;
      if (part.missing) throw new Error("This log was deleted.");
      applyEarlierMergeCheckOutput(output, target, part);
    } catch (error) {
      if (isCurrent()) this.earlierError = error instanceof Error ? error.message : String(error);
    } finally {
      if (isCurrent()) this.loadingEarlier = false;
    }
  }

  isPending(decision: Decision) {
    return this.pending.has(decision);
  }

  /** Whether the user has to wait before asking the same again. A second start would be another
   * batch, so that waits until the first one shows. */
  isAsked(projectPath: string, kind: MergeQueueRequest["kind"]) {
    const projectPaths = this.projectPaths(projectPath);
    return [...this.requests.values()].some(
      (request) =>
        request.kind === kind &&
        projectPaths.includes(request.projectPath) &&
        (kind === "start" || !request.accepted),
    );
  }

  /** Without a selection, or with `everything`, all that waits and is not held. */
  start(projectPath: string, everything = false) {
    if (this.isAsked(projectPath, "start")) return undefined;
    const queue = this.queue(projectPath);
    const selection = this.selection(projectPath);
    const chosen = everything ? [] : selection.filter((session) => !session.held);
    const sessions = chosen.flatMap(({ sessionId }) => this.reviewed(sessionId));
    return this.ask(
      projectPath,
      {
        kind: "start",
        askedAt: Date.now(),
        next: queue.activity !== undefined,
        stopped: standstillOf(queue),
        sessionIds: (chosen.length ? chosen : this.waiting(projectPath)).flatMap((session) =>
          session.held || session.chosen || session.adding ? [] : [session.sessionId],
        ),
      },
      (client) => client.startMergeBatch(projectPath, chosen.length ? sessions : undefined),
      selection.map(({ sessionId }) => sessionId),
    );
  }

  /** Whether batches start without the user or a merge manager. */
  startsByItself(projectPath: string) {
    return this.startOf(projectPath) === "automatic" && this.managerOf(projectPath) === undefined;
  }

  /** The running batch, while it can still take work. */
  private openBatch(projectPath: string) {
    const { activity, starting, stopping, mergingNow } = this.queue(projectPath);
    return activity === "merging" || starting !== undefined || stopping || mergingNow
      ? undefined
      : this.runningBatch(projectPath);
  }

  /** What the user can add to the running batch now: the selection, or everything that waits. */
  addable(projectPath: string) {
    if (!this.openBatch(projectPath)) return [];
    const selection = this.selection(projectPath);
    return (selection.length ? selection : this.waiting(projectPath)).filter(
      (session) => !session.held && !session.adding,
    );
  }

  askToAdd(projectPath: string) {
    const batch = this.openBatch(projectPath);
    const sessions = this.addable(projectPath).flatMap(({ sessionId }) => this.reviewed(sessionId));
    if (batch && sessions.length) this.adding = { batchId: batch.id, sessions };
  }

  dropAdding() {
    this.adding = undefined;
  }

  /** What joins the batch, and since when the check runs that starts again. Undefined once the batch
   * takes nothing any more, or none of the work waits as it did. */
  addReview(projectPath: string) {
    const { adding } = this;
    const batch = this.openBatch(projectPath);
    if (!adding || batch?.id !== adding.batchId) return undefined;
    const waiting = this.waiting(projectPath);
    const sessions = adding.sessions.filter(
      ({ sessionId, commit }) =>
        this.request(sessionId)?.commit === commit &&
        waiting.some((item) => item.sessionId === sessionId && !item.held),
    );
    const { activity } = this.queue(projectPath);
    return sessions.length
      ? {
          sessions,
          repairing: activity === "repairing",
          check: activity === "combining" ? ("none" as const) : checkingSince(batch),
        }
      : undefined;
  }

  addToBatch(projectPath: string) {
    const { adding } = this;
    const review = this.addReview(projectPath);
    if (!adding || !review || this.isAsked(projectPath, "add")) return undefined;
    const sessionIds = review.sessions.map(({ sessionId }) => sessionId);
    this.adding = undefined;
    return this.ask(
      projectPath,
      { kind: "add", sessionIds },
      async (client) => {
        const { notAdded } = await client.addToMergeBatch(projectPath, {
          batchId: adding.batchId,
          sessions: review.sessions,
        });
        return notAdded.map(({ sessionId }) => sessionId);
      },
      sessionIds,
      // The user can try the same again.
      () => {
        if (this.shownProject === projectPath) this.adding ??= adding;
      },
    );
  }

  stop(projectPath: string) {
    if (this.isAsked(projectPath, "stop")) return undefined;
    return this.ask(projectPath, { kind: "stop", sessionIds: [] }, (client) =>
      client.stopMergeBatch(projectPath),
    );
  }

  hold(projectPath: string, sessionIds: readonly string[], held: boolean) {
    if (this.isAsked(projectPath, "hold")) return undefined;
    // The last decision about a session counts.
    for (const [id, request] of this.requests)
      if (request.kind === "hold")
        this.requests.set(id, {
          ...request,
          sessionIds: request.sessionIds.filter((sessionId) => !sessionIds.includes(sessionId)),
        });
    return this.ask(
      projectPath,
      { kind: "hold", held, sessionIds },
      (client) => client.holdMergeWork(projectPath, { sessionIds, held }),
      sessionIds,
    );
  }

  askToMergeNow(work: NonNullable<MergeQueueStore["mergingNow"]>["work"]) {
    this.mergingNow = { work };
  }

  dropMergeNow() {
    if (!this.isPending("merge-now")) this.mergingNow = undefined;
  }

  /** What merges, and what of its check is skipped. Undefined if it is over or left the queue. */
  mergeNowReview(projectPath: string) {
    const work = this.mergingNow?.work;
    if (!work) return undefined;
    const running = "batchId" in work ? this.runningBatch(projectPath) : undefined;
    if ("batchId" in work && running?.id !== work.batchId) return undefined;
    const members = this.queue(projectPath).sessions.filter((session) =>
      "batchId" in work ? session.inBatch : work.sessionIds.includes(session.sessionId),
    );
    if (!members.length) return undefined;
    const sessions = members.flatMap(({ sessionId }) => this.reviewed(sessionId));
    const holds = members.flatMap(({ sessionId, held }) =>
      held ? [{ sessionId, reason: this.holdReason(projectPath, sessionId) }] : [],
    );
    const batches = this.batches(projectPath);
    const waiting = this.queue(projectPath).sessions.flatMap(({ sessionId }) =>
      this.reviewed(sessionId),
    );
    const chosen = new Set(members.map(({ sessionId }) => sessionId));
    return {
      count: members.length,
      /** The running batch goes on without them. */
      leaves: !running && members.some((session) => session.inBatch),
      sessions,
      holds,
      joined: (running?.sessions ?? []).flatMap(({ sessionId, joinedAt }) =>
        joinedAt === undefined ? [] : [sessionId],
      ),
      skipped: running ? skippedSteps(running) : failedBefore(batches, sessions),
      repair: running
        ? running.openRepair && { reason: running.openRepair.reason, missing: [] }
        : this.waitingRepair(batches, waiting, chosen),
      repairing: this.queue(projectPath).activity === "repairing" && running !== undefined,
    };
  }

  private waitingRepair(...input: Parameters<typeof repairFor>) {
    const found = repairFor(...input);
    return found && { reason: found.repair.reason, missing: found.missing };
  }

  mergeNow(projectPath: string) {
    const { mergingNow } = this;
    const review = this.mergeNowReview(projectPath);
    if (!mergingNow || !review) return undefined;
    const { work, moved } = mergingNow;
    return this.decide("merge-now", async (client) => {
      const result = await client.mergeNow(projectPath, {
        ...("batchId" in work ? { batchId: work.batchId } : { sessions: review.sessions }),
        ...(review.holds.length
          ? { heldSessionIds: review.holds.map(({ sessionId }) => sessionId) }
          : null),
        ...(review.joined.length ? { joinedSessionIds: review.joined } : null),
        ...(moved ? { target: moved.target } : null),
      });
      if (result.outcome === "target-moved") {
        this.mergingNow = { work, moved: result };
        return;
      }
      if ("sessionIds" in work) this.select(work.sessionIds, false);
      this.mergingNow = undefined;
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

  /**
   * Shows what the user asked for at once, until the backend's queue shows it. If Cake refuses, the
   * queue is as before, with the user's selection. `run` can return sessions that were left out.
   */
  private async ask(
    projectPath: string,
    request: MergeQueueRequest,
    run: (client: Client["managedWorktrees"]) => Promise<readonly string[] | void>,
    decided: readonly string[] = [],
    onRefusal?: () => void,
  ) {
    if (this.signal.aborted) return;
    const id = crypto.randomUUID();
    const selected = decided.filter((sessionId) => this.selected.has(sessionId));
    const takeBack = (title: string, error: unknown) => {
      this.requests.delete(id);
      if (this.shownProject === projectPath) this.select(selected, true);
      this.fail(title, error);
    };
    this.requests.set(id, { ...request, projectPath });
    this.select(selected, false);
    try {
      const leftOut = (await run(this.client())) ?? [];
      const current = this.requests.get(id);
      if (this.signal.aborted || !current) return;
      this.requests.set(id, {
        ...current,
        accepted: true,
        sessionIds: current.sessionIds.filter((sessionId) => !leftOut.includes(sessionId)),
      });
      setTimeout(() => {
        if (!this.signal.aborted && this.requests.has(id))
          takeBack(
            "The merge queue has not changed yet",
            "Cake accepted this, but the queue does not show it. Look at the queue again before you repeat it.",
          );
      }, SHOWN_WITHIN_MS);
    } catch (error) {
      if (this.signal.aborted) return;
      takeBack(failureTitles[request.kind], error);
      onRefusal?.();
    }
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

  batchStart(projectPath: string): MergeBatchStart {
    return (
      this.switching.get(projectPath)?.mergeBatchStart ??
      this.batchSettings(projectPath)?.mergeBatchStart ??
      "automatic"
    );
  }

  /**
   * What starts the work that waits now. Without Auto-merge a batch starts by itself only for what
   * the user added; other work joined before that was switched off.
   */
  startOf(projectPath: string): MergeBatchStart {
    const waiting = this.waiting(projectPath);
    return this.batchStart(projectPath) === "automatic" &&
      (!waiting.length ||
        this.props.autoMerge().forProject(projectPath)?.enabled ||
        waiting.some(({ sessionId }) => this.request(sessionId)?.addedByUser))
      ? "automatic"
      : "manual";
  }

  switchingBatchStart(projectPath: string) {
    return this.switching.get(projectPath)?.mergeBatchStart !== undefined;
  }

  setBatchStart(projectPath: string, start: MergeBatchStart) {
    return this.batchStart(projectPath) === start
      ? undefined
      : this.switchSetting(
          projectPath,
          { mergeBatchStart: start },
          "Could not change when batches start",
        );
  }

  queueEnabled(projectPath: string) {
    return this.switching.get(projectPath)?.mergeQueueEnabled ?? this.hasQueue(projectPath);
  }

  switchingQueue(projectPath: string) {
    return this.switching.get(projectPath)?.mergeQueueEnabled !== undefined;
  }

  setQueueEnabled(projectPath: string, enabled: boolean) {
    return this.switchSetting(
      projectPath,
      { mergeQueueEnabled: enabled },
      `Could not switch the merge queue ${enabled ? "on" : "off"}`,
    );
  }

  /** One at a time, because each of them saves all settings of the project. */
  private async switchSetting(
    projectPath: string,
    change: Pick<Partial<ProjectSettings>, "mergeBatchStart" | "mergeQueueEnabled">,
    failure: string,
  ) {
    if (this.signal.aborted || this.switching.has(projectPath)) return;
    this.switching.set(projectPath, change);
    try {
      await this.saveSettings(projectPath, () => change);
    } catch (error) {
      if (!this.signal.aborted) this.fail(failure, error);
    } finally {
      if (!this.signal.aborted) this.switching.delete(projectPath);
    }
  }

  private async saveSettings(
    projectPath: string,
    change: (settings: ProjectSettings) => Partial<ProjectSettings> | undefined,
  ) {
    const before = this.saving;
    const save = (async () => {
      await before.catch(() => undefined);
      const settings = this.batchSettings(projectPath);
      const changed = settings && !this.signal.aborted ? change(settings) : undefined;
      if (!settings || !changed) return;
      await ClientContext.consume(this)!.workspaces.setProjectSettings(projectPath, {
        ...settings,
        ...changed,
      });
    })();
    this.saving = save;
    await save;
  }

  /** The session that decides when this project's work merges, instead of the timer. */
  managerOf(projectPath: string) {
    return this.project(projectPath)?.mergeManagerSessionId;
  }

  batchSettings(projectPath: string) {
    return this.project(projectPath)?.settings;
  }

  batchTexts(projectPath: string): MergeBatchTexts {
    return {
      ...mergeBatchTexts(this.batchSettings(projectPath) ?? defaultProjectSettings()),
      ...this.batchDrafts.get(projectPath),
    };
  }

  batchProblems(projectPath: string) {
    return readMergeBatchTexts(this.batchTexts(projectPath)).problems;
  }

  editBatchText(projectPath: string, field: MergeBatchField, text: string) {
    this.batchDrafts.set(projectPath, { ...this.batchDrafts.get(projectPath), [field]: text });
  }

  dropBatchText(projectPath: string, field: MergeBatchField) {
    const { [field]: _dropped, ...others } = this.batchDrafts.get(projectPath) ?? {};
    this.batchDrafts.set(projectPath, others);
  }

  /** Saves every edited field that can be saved. The others keep their text. */
  async saveBatchTexts(projectPath: string) {
    const drafts = this.batchDrafts.get(projectPath);
    const settings = this.batchSettings(projectPath);
    if (!drafts || !settings || this.signal.aborted) return;
    const { values } = readMergeBatchTexts(this.batchTexts(projectPath));
    const saved = mergeBatchFields.filter((field) => values[field] !== undefined);
    try {
      await this.saveSettings(projectPath, (current) =>
        saved.some((field) => values[field] !== current[field]) ? values : undefined,
      );
    } catch (error) {
      if (!this.signal.aborted) this.fail("Could not change when batches start", error);
    } finally {
      // The user may have typed on meanwhile.
      if (!this.signal.aborted)
        for (const field of saved)
          if (this.batchDrafts.get(projectPath)?.[field] === drafts[field])
            this.dropBatchText(projectPath, field);
    }
  }
}
