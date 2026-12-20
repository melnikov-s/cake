import { Store, observable } from "r-state-tree";
import { SESSION_TITLE_MAX_LENGTH } from "../../contracts/conversations/session-contract";
import { describeError } from "../lib/error-details";
import { ToastContext } from "./context/ToastContext";
import { ClientContext } from "./context/ClientContext";
import type { SessionPurpose } from "../../contracts/project-sessions/session-purpose";
import { ClientError } from "../client/Client";
import type { SessionCatalogStore } from "./SessionCatalogStore";
import type { SessionOperationCoordinatorStore } from "./SessionOperationCoordinatorStore";
import { SessionRegistryContext } from "./context/SessionRegistryContext";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";
import { ProjectPendingSessionsContext } from "./context/ProjectPendingSessionsContext";
import type { SessionLabel } from "../../contracts/application/application-data";

export interface SessionManagementStoreProps {
  operations: SessionOperationCoordinatorStore;
  catalog: SessionCatalogStore;
  globalLabels(): ReadonlyArray<SessionLabel>;
  reportError(error: unknown): void;
}

/** Owns Project Session rename, labels, archive/restore, deletion, and unread commands. */
export class SessionManagementStore extends Store<SessionManagementStoreProps> {
  private readonly transitioningSessionIds = observable(new Set<string>());
  /** Unread reminders this window's user set since visiting; finished-turn unread is the backend's. */
  private readonly userMarkedUnreadIds = observable(new Set<string>());

  get client() {
    return ClientContext.consume(this)!;
  }

  private get registry() {
    return SessionRegistryContext.consume(this)!;
  }

  private get projects() {
    return ProjectCatalogContext.consume(this)!;
  }

  private get pending() {
    return ProjectPendingSessionsContext.consume(this)!;
  }

  /** Restores a resolved session before submission; active sessions need no mutation. */
  ensureSessionActive(sessionId: string) {
    return this.props.catalog.find(sessionId)?.resolved === true
      ? this.resolveSession(sessionId, false)
      : true;
  }

  async setSessionPurpose(sessionId: string, purpose: SessionPurpose) {
    try {
      await this.client.projectSessions.setPurpose({ sessionId, purpose }, { signal: this.signal });
    } catch (error) {
      if (!this.signal.aborted) this.props.reportError(error);
    }
  }

  async renameSession(sessionId: string, name: string) {
    const title = name.trim().slice(0, SESSION_TITLE_MAX_LENGTH);
    if (!title || this.signal.aborted) return;
    if (this.pending.savedRecord(sessionId)?.status === "activating") return;
    if (this.pending.isDraft(sessionId)) {
      try {
        await this.pending.updateSavedMetadata(sessionId, { title });
      } catch (error) {
        if (!this.signal.aborted) this.props.reportError(error);
      }
      return;
    }
    if (this.pending.isTemporary(sessionId)) {
      this.pending.conversation(sessionId)?.setName(title);
      return;
    }
    const operationId = this.props.operations.start("project-workbench");
    try {
      await this.client.projectSessions.rename({ sessionId, name: title }, { signal: this.signal });
    } catch (error) {
      if (!this.signal.aborted) this.props.reportError(error);
    } finally {
      this.props.operations.finish(operationId);
    }
  }

  async resolveSession(
    sessionId: string,
    resolved: boolean,
    onResolved?: (sessionIds: readonly string[]) => Promise<void> | void,
    origin: "user" | "agent" = "user",
    onFailure?: (reason: string) => void,
  ) {
    // The Sessions list loads on demand; agent resolution must also reach sessions that only
    // the background signals know, such as from a window showing To-dos.
    const session =
      this.props.catalog.find(sessionId) ?? this.props.catalog.backgroundSession(sessionId);
    if (!session || this.signal.aborted) return false;
    if (this.pending.savedRecord(sessionId)?.status === "activating") return false;
    if (this.pending.isDraft(sessionId)) {
      if (!resolved || !(await this.deleteSession(sessionId))) return false;
      await onResolved?.([sessionId]);
      return !this.signal.aborted;
    }
    if (resolved && this.pending.isTemporary(sessionId)) {
      this.registry.removeSession(sessionId);
      await onResolved?.([sessionId]);
      return !this.signal.aborted;
    }
    if (session.familyParentSessionId && session.familyParentSessionId !== sessionId) {
      onFailure?.(`Use the family parent ${session.familyParentSessionId}.`);
      return false;
    }
    const transitionSessionId = session.sessionId;
    if (
      this.transitioningSessionIds.has(transitionSessionId) ||
      (resolved && this.props.catalog.isResolving(sessionId))
    )
      return false;
    this.transitioningSessionIds.add(transitionSessionId);
    const familyId = "familyId" in session ? session.familyId : undefined;
    const family = familyId
      ? [...this.props.catalog.sessionsById.values()].filter(
          (member) => member.familyId === familyId,
        )
      : undefined;
    const resolutionSessionIds = family?.map((member) => member.sessionId) ?? [sessionId];
    const optimistic = resolved && origin === "user";
    if (optimistic) this.props.catalog.beginResolution(resolutionSessionIds);
    // An authoritative resolve followed by a restore can precede the RPC reply.
    // Don't retire the new live visit on behalf of the old command.
    const retire = async (ids: readonly string[]) => {
      if (
        optimistic &&
        !this.props.catalog.isResolving(sessionId) &&
        this.props.catalog.resolutionState(sessionId) === false
      )
        return;
      await onResolved?.(ids);
    };
    let committedIds: readonly string[] | undefined;
    const resolvingStoppedFamily =
      resolved &&
      origin === "user" &&
      family?.some(
        (member) => "latestTurnOutcome" in member && member.latestTurnOutcome === "aborted",
      );
    try {
      if (this.signal.aborted) return false;
      const target = {
        sessionId: transitionSessionId,
        workingDirectory: session.workingDirectory,
        userInitiated: origin === "user",
      };
      if (resolved) await this.client.projectSessions.resolve(target, { signal: this.signal });
      else await this.client.projectSessions.restore(target, { signal: this.signal });
      if (this.signal.aborted) return false;
      if (resolved) committedIds = resolutionSessionIds;
      else this.props.catalog.finishResolution(resolutionSessionIds);
      if (resolvingStoppedFamily)
        ToastContext.consume(this)!.show({
          title: "Family resolved",
          message:
            "Any requests paused by Stop were canceled. Restoring the family won’t restart them.",
          coalesceKey: `resolve:${sessionId}`,
        });
      if (resolved) await retire(resolutionSessionIds);
      return !this.signal.aborted;
    } catch (error) {
      if (this.signal.aborted) return false;
      const failure = error instanceof ClientError ? error.domainFailure : undefined;
      if (resolved && failure?._tag === "ResolutionCleanupFailed") {
        committedIds = failure.resolvedSessionIds;
        await retire(failure.resolvedSessionIds);
        if (this.signal.aborted) return false;
        this.props.reportError(
          new Error(
            failure.cleanupFailures
              .map(
                (cleanup) =>
                  `Sessions resolved; cleanup failed for ${cleanup.workingDirectory}: ${cleanup.message}`,
              )
              .join("\n"),
          ),
        );
        return true;
      }
      // Sidebar actions can target a different session, including while Project Chat
      // is open. A workbench error bound to the displayed session may never render.
      const message =
        failure?._tag === "ResolutionRejected" ? failure.message : describeError(error).message;
      if (onFailure) onFailure(message);
      else if (resolved && origin === "user")
        ToastContext.consume(this)!.show({
          tone: "error",
          title: "Could not resolve session",
          message,
          coalesceKey: `resolve:${sessionId}`,
        });
      else this.props.reportError(error);
      return false;
    } finally {
      if (optimistic && !this.signal.aborted)
        this.props.catalog.finishResolution(resolutionSessionIds, committedIds);
      this.transitioningSessionIds.delete(transitionSessionId);
    }
  }

  areLabelsPending(sessionId: string) {
    return this.transitioningSessionIds.has(sessionId);
  }

  async setSessionLabels(sessionId: string, labelIds: readonly string[]) {
    const session = this.props.catalog.find(sessionId);
    const pendingSession = this.registry.findTarget(sessionId);
    const projectPath =
      session?.projectPath ??
      (pendingSession
        ? this.props.catalog.projectPathFor(pendingSession.workspacePath)
        : undefined);
    if (!projectPath || session?.resolved || this.signal.aborted) return false;
    if (this.pending.savedRecord(sessionId)?.status === "activating") return false;
    if (this.transitioningSessionIds.has(sessionId)) return false;
    const project = this.projects.find(projectPath);
    if (!project) return false;
    const availableIds = new Set(
      [...this.props.globalLabels(), ...project.workflow.labels].map((label) => label.id),
    );
    if (labelIds.some((labelId) => !availableIds.has(labelId))) {
      this.props.reportError(new Error("A selected label no longer exists"));
      return false;
    }

    this.transitioningSessionIds.add(sessionId);
    try {
      if (this.pending.isDraft(sessionId)) {
        await this.pending.updateSavedMetadata(sessionId, {
          labelIds: [...labelIds],
        });
        return !this.signal.aborted;
      }
      if (this.pending.isTemporary(sessionId)) {
        await this.pending.setLabels(sessionId, labelIds);
        return !this.signal.aborted;
      }
      if (!session) return false;
      await this.client.projectWorkflow.setSessionLabels(
        { projectPath, sessionId, workingDirectory: session.workingDirectory, labelIds },
        { signal: this.signal },
      );
      return !this.signal.aborted;
    } catch (error) {
      if (!this.signal.aborted) this.props.reportError(error);
      return false;
    } finally {
      this.transitioningSessionIds.delete(sessionId);
    }
  }

  async deleteSession(sessionId: string) {
    if (this.signal.aborted) return false;
    try {
      if (this.pending.isDraft(sessionId)) return await this.pending.deleteDraft(sessionId);
      if (!this.props.catalog.find(sessionId)?.resolved) return false;
      await this.client.workspaces.deleteSession(sessionId, { signal: this.signal });
      if (this.signal.aborted) return false;
      this.registry.removeSession(sessionId);
      return true;
    } catch (error) {
      if (!this.signal.aborted) this.props.reportError(error);
      return false;
    }
  }

  /** A new visit settles earlier reminders when it ends; only one set during the visit survives. */
  beginVisit(sessionId: string) {
    this.userMarkedUnreadIds.delete(sessionId);
  }

  /** Marks what the user has seen read, keeping a reminder they set during this visit. */
  async acknowledgeVisit(sessionId: string) {
    if (!this.props.catalog.find(sessionId)?.unread || this.userMarkedUnreadIds.has(sessionId))
      return;
    await this.setSessionUnread(sessionId, false);
  }

  async setSessionUnread(sessionId: string, unread: boolean) {
    if (!this.props.catalog.find(sessionId) || this.signal.aborted) return;
    if (unread) this.userMarkedUnreadIds.add(sessionId);
    else this.userMarkedUnreadIds.delete(sessionId);
    try {
      await this.client.workspaces.setSessionUnread(sessionId, unread, { signal: this.signal });
    } catch (error) {
      if (!this.signal.aborted) this.props.reportError(error);
    }
  }

  async resolveSessionsById(
    sessionIds: readonly string[],
    resolved: boolean,
    onResolved?: (sessionIds: readonly string[]) => Promise<void> | void,
    origin: "user" | "agent" = "user",
    onFailure?: (sessionId: string, reason: string) => void,
  ) {
    if (this.signal.aborted) return 0;
    const requestedIds = new Set(sessionIds);
    const plans = new Map<string, string[]>();
    for (const sessionId of requestedIds) {
      const session = this.props.catalog.find(sessionId);
      const parentSessionId = session?.familyParentSessionId;
      const targetSessionId =
        parentSessionId && parentSessionId !== sessionId && requestedIds.has(parentSessionId)
          ? parentSessionId
          : sessionId;
      const members = plans.get(targetSessionId) ?? [];
      members.push(sessionId);
      plans.set(targetSessionId, members);
    }
    let resolvedCount = 0;
    for (const [sessionId, members] of plans) {
      let reason = "Session unavailable or already changing. Refresh and retry.";
      if (
        await this.resolveSession(
          sessionId,
          resolved,
          onResolved,
          origin,
          onFailure
            ? (message) => {
                reason = message;
              }
            : undefined,
        )
      )
        resolvedCount += members.length;
      else for (const id of members) onFailure?.(id, reason);
    }
    return resolvedCount;
  }
}
