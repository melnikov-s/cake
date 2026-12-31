import { computed, Store } from "r-state-tree";
import type { BackgroundJob } from "../../contracts/conversations/background-work";
import type { AutoMergeRequest } from "../../contracts/worktrees/auto-merge";
import type { MergeQueueProblem } from "../../contracts/worktrees/merge-queue-history";
import { sessionTitles } from "../../contracts/worktrees/merge-stop-text";
import { projectTodoCategory, projectTodoSessionIds } from "../../contracts/projects/project-todos";
import { agentRunLabels, mergeManagerProblem, mergeQueueProblem } from "../lib/merge-queue-status";
import { isActiveSessionActivity, isBackgroundActivity } from "../lib/session-activity";
import type { SessionLabel } from "../../contracts/application/application-data";
import type { WorktreeOperationCatalog } from "../models/WorktreeOperationCatalog";
import type { SessionActivity, SessionWorkActivity } from "../lib/session-activity";
import type { MergeQueueWait } from "../lib/session-wait";
import type { ProjectCatalogStore } from "./ProjectCatalogStore";
import type { SessionCatalogStore } from "./SessionCatalogStore";
import type { SessionRegistryStore } from "./SessionRegistryStore";

/** Joins shared Project Session labels and live activity for every renderer surface. */
export class SessionMetadataStore extends Store<{
  projects: ProjectCatalogStore;
  catalog: SessionCatalogStore;
  sessions: SessionRegistryStore;
  worktreeOperations?: WorktreeOperationCatalog;
  globalLabels(): ReadonlyArray<SessionLabel>;
}> {
  workingDirectory(sessionId: string) {
    return (
      this.props.catalog.backgroundSession(sessionId)?.workingDirectory ??
      this.props.sessions.findTarget(sessionId)?.workspacePath
    );
  }

  projectPath(sessionId: string) {
    const directory = this.workingDirectory(sessionId);
    return (
      this.props.catalog.backgroundSession(sessionId)?.projectPath ??
      (directory ? this.props.catalog.projectPathFor(directory) : undefined)
    );
  }

  resolutionState(sessionId: string) {
    return this.props.catalog.resolutionState(sessionId);
  }

  sessionContributionStats(sessionId: string) {
    const directory = this.workingDirectory(sessionId);
    return directory ? this.props.catalog.managedWorktree(directory)?.contributionStats : undefined;
  }

  isUserSession(sessionId: string) {
    return this.props.catalog.isUserSession(sessionId);
  }

  sessionTitle(sessionId: string) {
    return this.props.catalog.find(sessionId)?.title;
  }

  /** Sessions of this project that still take messages. */
  openSessions(projectPath: string) {
    return this.props.catalog
      .projectSessions(projectPath)
      .filter(
        ({ sessionId, resolved, handoff }) =>
          !resolved && (!handoff || handoff.currentSessionId === sessionId),
      );
  }

  sessionModifiedAt(sessionId: string) {
    return this.props.catalog.find(sessionId)?.modifiedAt;
  }

  exists(sessionId: string) {
    return !!(
      this.props.catalog.backgroundSession(sessionId) || this.props.sessions.findTarget(sessionId)
    );
  }

  isResolved(sessionId: string) {
    return this.props.catalog.isResolved(sessionId);
  }

  get globalLabels() {
    return this.props.globalLabels();
  }

  projectLabels(projectPath: string) {
    const local = this.props.projects.find(projectPath)?.workflow.labels ?? [];
    return [...this.globalLabels, ...local];
  }

  availableSessionLabels(sessionId: string) {
    const session = this.props.catalog.find(sessionId);
    const pendingSession = this.props.sessions.findTarget(sessionId);
    const projectPath =
      session?.projectPath ??
      (pendingSession
        ? this.props.catalog.projectPathFor(pendingSession.workspacePath)
        : undefined);
    return projectPath ? this.projectLabels(projectPath) : [];
  }

  sessionLabelIds(sessionId: string): readonly string[] {
    const availableIds = new Set(this.availableSessionLabels(sessionId).map((label) => label.id));
    if (this.props.sessions.pendingSessions.isTemporary(sessionId))
      return (this.props.sessions.pendingSessions.conversation(sessionId)?.labelIds ?? []).filter(
        (labelId) => availableIds.has(labelId),
      );
    const session = this.props.catalog.find(sessionId);
    if (!session || session.resolved) return [];
    const assignment = this.props.projects
      .find(session.projectPath)
      ?.workflow.assignments.find((candidate) => candidate.sessionId === sessionId);
    return (assignment?.labelIds ?? []).filter((labelId) => availableIds.has(labelId));
  }

  sessionLabels(sessionId: string) {
    const byId = new Map(this.availableSessionLabels(sessionId).map((label) => [label.id, label]));
    return this.sessionLabelIds(sessionId).flatMap((labelId) => {
      const label = byId.get(labelId);
      return label ? [label] : [];
    });
  }

  /** Linked work can be resolved or absent from the demand-loaded Sessions list. */
  linkedSessionLabels(sessionId: string): readonly SessionLabel[] {
    const session = this.props.catalog.backgroundSession(sessionId);
    let projectPath = session?.projectPath;
    let labelIds: readonly string[] | undefined;
    if (projectPath && this.props.sessions.pendingSessions.isTemporary(sessionId)) {
      labelIds = this.sessionLabelIds(sessionId);
    } else if (projectPath) {
      labelIds = this.props.projects
        .find(projectPath)
        ?.workflow.assignments.find((assignment) => assignment.sessionId === sessionId)?.labelIds;
    } else if (this.props.catalog.resolutionState(sessionId) === true) {
      // The cold archive signal retains identity, not project ownership. A unique retained
      // assignment supplies both; do not guess if metadata is missing or ambiguous.
      for (const project of this.props.projects.projects) {
        const assignment = project.workflow.assignments.find(
          (entry) => entry.sessionId === sessionId,
        );
        if (!assignment) continue;
        if (projectPath !== undefined) return [];
        projectPath = project.path;
        labelIds = assignment.labelIds;
      }
    }
    if (!projectPath || !labelIds?.length) return [];
    const byId = new Map(this.projectLabels(projectPath).map((label) => [label.id, label]));
    return labelIds.flatMap((id) => byId.get(id) ?? []);
  }

  /** Sparse active membership for list ordering, without loading/querying every session. */
  @computed
  get activeSessionIds() {
    const ids = new Set(
      this.props.catalog.backgroundSessions
        .filter((session) => session.running || session.waitingForBackground)
        .map((session) => session.sessionId),
    );
    for (const session of this.props.sessions.activeSessions) {
      if (isActiveSessionActivity(session.turnActivity)) ids.add(session.sessionId);
    }
    for (const operation of this.props.worktreeOperations?.operations ?? []) {
      if (
        operation.kind === "landing" &&
        !this.props.catalog.find(operation.sessionId)?.resolved &&
        (operation.phase === "waiting" || operation.phase === "queued")
      )
        ids.add(operation.sessionId);
    }
    return ids;
  }

  /** Why the user is needed, per session that an open to-do of a project links to. */
  @computed
  private get todoAttentionReasons() {
    const reasons = new Map<string, string>();
    for (const project of this.props.projects.projects)
      for (const item of project.todos.items) {
        if (projectTodoCategory(item) !== "attention" || !item.attentionReason) continue;
        for (const sessionId of projectTodoSessionIds(item))
          if (!reasons.has(sessionId)) reasons.set(sessionId, item.attentionReason);
      }
    return reasons;
  }

  todoAttentionReason(sessionId: string) {
    return this.todoAttentionReasons.get(sessionId);
  }

  /** The sessions that a project's merge queue spawned or sent back, and what each of them does. */
  mergeQueueWorkers(projectPath: string) {
    return (
      this.props.worktreeOperations?.mergeQueueWork.find((work) => work.projectPath === projectPath)
        ?.workers ?? []
    );
  }

  /** What Cake runs for the session in its merge batch. The result wakes it. */
  private mergeAgentRun(sessionId: string) {
    for (const { workers } of this.props.worktreeOperations?.mergeQueueWork ?? [])
      for (const worker of workers)
        if (worker.sessionId === sessionId && worker.run) return worker.run;
    return undefined;
  }

  /** The session's place in its repository's merge queue. */
  mergeQueueWait(sessionId: string): MergeQueueWait | undefined {
    const operations = this.props.worktreeOperations;
    for (const queue of operations?.mergeQueues ?? []) {
      if (queue.closing?.includes(sessionId)) return { for: "merge-queue", merged: true };
      const member = queue.sessions.find((session) => session.sessionId === sessionId);
      if (!member) continue;
      const projectPath = this.projectPath(sessionId);
      const manager = queue.managers?.find((manager) => manager.projectPath === projectPath);
      // The first paragraph is the reason. The queue itself also shows the output after it.
      const paused = member.inBatch || queue.problem ? undefined : queue.paused;
      if (paused)
        return { for: "merge-queue", paused: true, stopped: this.pauseReason(paused, projectPath) };
      const problem =
        mergeQueueProblem(queue)?.detail.split("\n\n", 1)[0] ??
        (manager?.problem && !member.inBatch ? mergeManagerProblem(manager.problem) : undefined);
      if (problem)
        return {
          for: "merge-queue",
          stopped: `Merge queue stopped: ${problem}`,
        };
      if (member.inBatch) return { for: "merge-queue", activity: queue.activity };
      if (member.held)
        return {
          for: "merge-queue",
          held: true,
          ...(member.holdReason === undefined ? null : { holdReason: member.holdReason }),
        };
      const project = operations?.autoMergeProjects.find(
        (project) => project.projectPath === projectPath,
      );
      // Projects on one repository share the timer. It is not for one that has a merge manager, or
      // where no batch starts by itself.
      return {
        for: "merge-queue",
        ...(project?.enabled && !manager
          ? { startsAt: queue.startsAt, workingSessions: queue.workingSessions }
          : null),
      };
    }
    return undefined;
  }

  private pauseReason({ detail }: MergeQueueProblem, projectPath: string | undefined) {
    const repairing = (projectPath === undefined ? [] : this.mergeQueueWorkers(projectPath))
      .filter(({ role }) => role === "repair-target")
      .map(({ sessionId }) => this.sessionTitle(sessionId) ?? "Session");
    return [
      `Merge queue paused: ${detail.split("\n\n", 1)[0]}`,
      ...(repairing.length
        ? [`${sessionTitles(repairing)} ${repairing.length === 1 ? "is" : "are"} repairing it.`]
        : []),
    ].join(" ");
  }

  /** The name of the session whose work it waits for, as that is called now, unless it is at work. */
  mergeWaitTitle(sessionId: string) {
    if (isActiveSessionActivity(this.sessionActivity(sessionId))) return undefined;
    const waitsFor = this.props.worktreeOperations?.mergeWaits.find(
      (wait) => wait.sessionId === sessionId,
    )?.waitsFor;
    return waitsFor && (this.sessionTitle(waitsFor.sessionId) ?? waitsFor.title);
  }

  /** Why its Project Chat keeps the session's finished work from landing. */
  landingHold(sessionId: string) {
    return this.props.worktreeOperations?.landingHolds.find((hold) => hold.sessionId === sessionId)
      ?.reason;
  }

  /** How the session's finished work merges. Undefined if there is no choice. */
  fastTrack(sessionId: string) {
    return this.props.worktreeOperations?.fastTracks.find((item) => item.sessionId === sessionId);
  }

  /** Whether its finished work skips the merge queue. */
  onFastTrack(sessionId: string) {
    return this.fastTrack(sessionId)?.enabled === true;
  }

  /** Latest structured declaration wins; reading a report never consumes readiness. */
  sessionMergeReadiness(sessionId: string) {
    const request = this.props.worktreeOperations?.autoMergeRequests.findLast(
      (request) => request.sessionId === sessionId,
    );
    const directory = this.workingDirectory(sessionId);
    const projectPath =
      this.props.catalog.find(sessionId)?.projectPath ??
      (directory ? this.props.catalog.projectPathFor(directory) : undefined);
    return this.effectiveMergeReadiness(
      request,
      Boolean(
        projectPath &&
        this.props.projects.find(projectPath)?.settings.worktreeLanding === "pull-request",
      ) || this.landingHold(sessionId) !== undefined,
      this.isResolved(sessionId),
    );
  }

  /** Temporary indexed join for one list calculation; no retained readiness cache. */
  createMergeReadinessLookup() {
    const latest = new Map<string, AutoMergeRequest>();
    for (const request of this.props.worktreeOperations?.autoMergeRequests ?? [])
      latest.set(request.sessionId, request);
    const held = new Set(this.props.worktreeOperations?.landingHolds.map((hold) => hold.sessionId));
    const externalProjects = new Set(
      this.props.projects.projects
        .filter((project) => project.settings.worktreeLanding === "pull-request")
        .map((project) => project.path),
    );
    const directories = new Map(
      this.props.sessions.targets.map((target) => [target.sessionId, target.workspacePath]),
    );
    return (sessionId: string) => {
      const request = latest.get(sessionId);
      if (!request) return undefined;
      const session = this.props.catalog.find(sessionId);
      const directory = session?.workingDirectory ?? directories.get(sessionId);
      const projectPath =
        session?.projectPath ??
        (directory ? this.props.catalog.projectPathFor(directory) : undefined);
      return this.effectiveMergeReadiness(
        request,
        held.has(sessionId) || Boolean(projectPath && externalProjects.has(projectPath)),
        session?.resolved === true,
      );
    };
  }

  private effectiveMergeReadiness(
    request: AutoMergeRequest | undefined,
    /** The user has nothing to merge here: it merges outside Cake, or Project Chat holds it. */
    unavailable: boolean,
    resolved: boolean,
  ) {
    if (
      unavailable &&
      request?.state !== "failed" &&
      request?.state !== "landing" &&
      !request?.outcome?.merged
    )
      return undefined;
    // Keep actual landing failures/outcomes inspectable after a workflow change.
    // A partial family resolution can resolve this member while leaving landing follow-up.
    const resolutionFailed = request?.outcome?.merged && !request.outcome.resolutionSucceeded;
    if (resolved && !resolutionFailed) return undefined;
    return request?.readyToMerge && request.state !== "landed" ? request : undefined;
  }

  /** To-do readiness must survive read acknowledgement and resolve/restore. */
  sessionWorkActivity(sessionId: string): SessionWorkActivity | undefined {
    const activity = this.sessionStatus(sessionId);
    if (activity && activity !== "unread") return activity;
    const summary = this.props.catalog.backgroundSession(sessionId);
    const outcome =
      summary && "latestTurnOutcome" in summary ? summary.latestTurnOutcome : undefined;
    return outcome === "complete" ? "ready" : undefined;
  }

  /** What the session left running, or waits for in the merge queue, for its chat, the bar above its
   * message box and its row. */
  backgroundJobs(sessionId: string): readonly BackgroundJob[] {
    const { catalog } = this.props;
    if (catalog.resolutionState(sessionId) === true) return [];
    const jobs = catalog.backgroundSession(sessionId)?.backgroundJobs ?? [];
    const run = this.mergeAgentRun(sessionId);
    return run
      ? [
          ...jobs,
          {
            id: run.id,
            description: agentRunLabels(run).name,
            state: "running",
            since: run.startedAt,
          },
        ]
      : jobs;
  }

  sessionActivity(sessionId: string): SessionActivity | undefined {
    const catalog = this.props.catalog;
    if (catalog.resolutionState(sessionId) === true) return undefined;
    const status = this.sessionStatus(sessionId);
    if (status && status !== "error" && status !== "unread") return status;
    if (!catalog.isUserSession(sessionId)) return undefined;
    // A completed live turn can arrive just ahead of the journal/catalog update.
    const unreadAfterFailure =
      status === "error" && this.props.sessions.peekSession(sessionId)?.turnActivity === "unread";
    return status === "unread" || unreadAfterFailure || catalog.backgroundSession(sessionId)?.unread
      ? "unread"
      : undefined;
  }

  /** Whether Stop ends something in it. What Cake runs for it in the merge queue goes on. */
  canStop(sessionId: string) {
    const activity = this.sessionActivity(sessionId);
    return (
      isActiveSessionActivity(activity) &&
      (!isBackgroundActivity(activity) ||
        this.props.catalog.backgroundSession(sessionId)?.waitingForBackground === true)
    );
  }

  private sessionStatus(sessionId: string): SessionActivity | "error" | undefined {
    const session = this.props.catalog.backgroundSession(sessionId);
    if (session && "resolved" in session && session.resolved) return undefined;
    const activity = this.props.sessions.peekSession(sessionId)?.turnActivity;
    if (activity === "waiting") return activity;
    // A blocked journal is authoritative even if a retained projection still has
    // the accepted turn id from before the restart.
    if (session && "recoveryIssue" in session && session.recoveryIssue && !session.running)
      return "blocked";
    if (session?.running || activity === "running") return "running";
    if (session?.waitingForBackground || this.mergeAgentRun(sessionId)) {
      const jobs = this.backgroundJobs(sessionId);
      return jobs.length && jobs.every(({ state }) => state === "queued") ? "queued" : "background";
    }
    if (this.activeSessionIds.has(sessionId)) return "running";
    if (session && "latestTurnOutcome" in session) {
      if (session.latestTurnOutcome === "failed") return "error";
      // The cold journal doesn't distinguish a deliberate stop from a request failure.
      if (session.latestTurnOutcome === "aborted") return activity;
      if (session.latestTurnOutcome === "complete") return undefined;
    }
    return activity;
  }
}
