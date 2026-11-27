import { listSessionAssistantControlTools } from "../app-control/AppControlBridge";
import {
  SESSION_ASSISTANT_ID,
  TUTOR_SESSION_ID,
} from "../../contracts/cake-chats/cake-chat-identity";
import type { Project } from "../models/Project";
import type { CakeChatTodoList } from "../models/CakeChatTodoList";
import { untracked, Store, child, computed, createStore, observable, snapshot } from "r-state-tree";
import type { CakeChatTarget } from "../../contracts/cake-chats/cake-chat-data";
import type { ModelPreset } from "../../contracts/conversations/session-contract";
import type { Conversation } from "../models/Conversation";
import type { ArtifactCatalog } from "../models/ArtifactCatalog";
import type { DiscussionCatalog } from "../models/DiscussionCatalog";
import type { CakeChatControls } from "../models/CakeChatControls";
import type { SubagentCatalog } from "../models/SubagentCatalog";
import type { ScheduledMessageCatalog } from "../models/ScheduledMessageCatalog";
import type { CakeChatPendingSessionsStore, CakeControlTool } from "./CakeChatPendingSessionsStore";
import { CakeChatSessionStore } from "./CakeChatSessionStore";
import type { SessionOperationCoordinatorStore } from "./SessionOperationCoordinatorStore";

export interface CakeChatRegistryStoreProps {
  projectForChat?(sessionId: string): Project | undefined;
  cakeChatTodos?(): CakeChatTodoList;
  sessionModel(sessionId: string): Conversation;
  artifactModel: ArtifactCatalog;
  controlsModel(sessionId: string): CakeChatControls;
  subagentCatalog(sessionId: string): SubagentCatalog;
  scheduledMessageCatalog(sessionId: string): ScheduledMessageCatalog;
  discussionCatalog(sessionId: string): DiscussionCatalog;
  discussionSessionModel(
    sessionId: string,
    workingDirectory: string,
    parentSessionId: string,
  ): Conversation;
  tools(): ReadonlyArray<CakeControlTool>;
  pendingSessions(): CakeChatPendingSessionsStore;
  operations: SessionOperationCoordinatorStore;
  isVisible(sessionId: string): boolean;
  modelPresets?(): readonly ModelPreset[];
  openModelPresetSettings?(): void;
}

/** Owns loaded Cake Chat target identities and their stable keyed Session Store instances. */
export class CakeChatRegistryStore extends Store<CakeChatRegistryStoreProps> {
  @snapshot readonly targets: string[] = observable([]);
  private readonly sessionsById = observable(new Map<string, CakeChatSessionStore>());

  @child
  get sessions(): CakeChatSessionStore[] {
    return this.targets.map((sessionId) =>
      createStore(CakeChatSessionStore, {
        key: sessionId,
        sessionId,
        project: () => this.props.projectForChat?.(sessionId),
        cakeChatTodos: () => this.props.cakeChatTodos?.(),
        model: this.props.sessionModel(sessionId),
        artifactModel: this.props.artifactModel,
        controls: this.props.controlsModel(sessionId),
        subagentCatalog: this.props.subagentCatalog(sessionId),
        scheduledMessageCatalog: this.props.scheduledMessageCatalog(sessionId),
        discussionCatalog: this.props.discussionCatalog(sessionId),
        discussionSessionModel: this.props.discussionSessionModel,
        target: () => this.target(sessionId),
        pendingSessions: this.props.pendingSessions(),
        operations: this.props.operations,
        modelPresets: () => this.props.modelPresets?.() ?? [],
        openModelPresetSettings: () => this.props.openModelPresetSettings?.(),
      }),
    );
  }

  /** Visible or running Cake Chats, including owned workers, stay synchronized until settlement. */
  @computed
  get observationTargets(): ReadonlyArray<CakeChatTarget> {
    return this.sessions
      .filter((session) => {
        const subagents = this.props.subagentCatalog(session.sessionId);
        return (
          !this.props.pendingSessions().isPending(session.sessionId) &&
          (session.sessionId === SESSION_ASSISTANT_ID ||
            session.sessionId === TUTOR_SESSION_ID ||
            this.props.isVisible(session.sessionId) ||
            isRunning(session.model) ||
            subagents.activities.some(
              (activity) =>
                !subagents.releasedHandleIds.includes(activity.handleId) &&
                (activity.status === "queued" || activity.status === "running"),
            ))
        );
      })
      .map((session) => this.target(session.sessionId));
  }

  find(sessionId: string) {
    const cached = untracked(() => this.sessionsById.get(sessionId));
    if (cached) return cached;
    const session = this.sessions.find((candidate) => candidate.sessionId === sessionId);
    if (session) this.sessionsById.set(sessionId, session);
    return session;
  }

  load(sessionId: string) {
    const existing = this.find(sessionId);
    if (existing) return existing;
    this.targets.push(sessionId);
    return this.find(sessionId)!;
  }

  remove(sessionId: string) {
    const index = this.targets.indexOf(sessionId);
    if (index >= 0) this.targets.splice(index, 1);
    this.sessionsById.delete(sessionId);
  }

  /** Reconciles pending identities against the authoritative catalog without replacing loaded Stores. */
  reconcile(authoritativeSessionIds: ReadonlySet<string>) {
    this.props.pendingSessions().reconcileMaterialized(authoritativeSessionIds);
  }

  target(sessionId: string): CakeChatTarget {
    return {
      sessionId,
      tools:
        sessionId === TUTOR_SESSION_ID
          ? []
          : sessionId === SESSION_ASSISTANT_ID
            ? listSessionAssistantControlTools()
            : this.props.tools(),
    };
  }
}

function isRunning(model: Conversation) {
  return model.streaming || model.activeTurnIds.length > 0;
}
