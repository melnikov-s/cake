import type { Project } from "../models/Project";
import type { CakeChatTodoList } from "../models/CakeChatTodoList";
import { Store, child, computed, createStore, observable, snapshot } from "r-state-tree";
import type { CakeChatTarget } from "../../contracts/cake-chats/cake-chat-data";
import type { ModelPreset } from "../../contracts/conversations/session-contract";
import type { Conversation } from "../models/Conversation";
import type { ArtifactCatalog } from "../models/ArtifactCatalog";
import type { RootProjection } from "../models/RootProjection";
import type { CakeChatPendingSessionsStore } from "./CakeChatPendingSessionsStore";
import { CakeChatSessionStore } from "./CakeChatSessionStore";
import type { SessionOperationCoordinatorStore } from "./SessionOperationCoordinatorStore";

export interface CakeChatRegistryStoreProps {
  projectForChat?(sessionId: string): Project | undefined;
  cakeChatTodos?(): CakeChatTodoList;
  sharedFocusRevision?(scope: string): string;
  projection: Pick<RootProjection, "loadedCakeChat" | "ensureCakeChat">;
  artifactModel: ArtifactCatalog;
  discussionSessionModel(
    sessionId: string,
    workingDirectory: string,
    parentSessionId: string,
  ): Conversation;
  pendingSessions(): CakeChatPendingSessionsStore;
  operations: SessionOperationCoordinatorStore;
  reopen?(sessionId: string): void;
  isVisible(sessionId: string): boolean;
  isRunning?(sessionId: string): boolean;
  modelPresets?(): readonly ModelPreset[];
  openModelPresetSettings?(): void;
}

/** Owns loaded Cake Chat target identities and their stable keyed Session Store instances. */
export class CakeChatRegistryStore extends Store<CakeChatRegistryStoreProps> {
  @snapshot readonly targets: string[] = observable([]);
  @computed private get sessionsById() {
    // Read membership directly too: load() looks up the new child inside the
    // same batch, before the child listener can invalidate the index.
    const sessions = this.sessions;
    return new Map(this.targets.map((id, index) => [id, sessions[index]!]));
  }

  @child
  get sessions(): CakeChatSessionStore[] {
    const { projection } = this.props;
    return this.targets.map((sessionId) =>
      createStore(CakeChatSessionStore, {
        key: sessionId,
        sessionId,
        project: () => this.props.projectForChat?.(sessionId),
        cakeChatTodos: () => this.props.cakeChatTodos?.(),
        sharedFocusRevision: this.props.sharedFocusRevision,
        ...projection.loadedCakeChat(sessionId),
        artifactModel: this.props.artifactModel,
        discussionSessionModel: this.props.discussionSessionModel,
        target: () => this.target(sessionId),
        pendingSessions: this.props.pendingSessions(),
        reopen: () => this.props.reopen?.(sessionId),
        operations: this.props.operations,
        modelPresets: () => this.props.modelPresets?.() ?? [],
        openModelPresetSettings: () => this.props.openModelPresetSettings?.(),
      }),
    );
  }

  /** Keep lifecycle and control/catalog demand independent of the visible transcript readers. */
  @computed
  get observationTargets(): ReadonlyArray<CakeChatTarget> {
    return this.sessions
      .filter((session) => {
        const subagents = session.props.subagentCatalog;
        return (
          !this.props.pendingSessions().isPending(session.sessionId) &&
          (this.props.isVisible(session.sessionId) ||
            this.props.isRunning?.(session.sessionId) ||
            session.model.transcriptReaders > 0 ||
            isRunning(session.model) ||
            subagents.hasActiveWorkers)
        );
      })
      .map((session) => this.target(session.sessionId));
  }

  find(sessionId: string) {
    return this.sessionsById.get(sessionId);
  }

  load(sessionId: string) {
    const existing = this.find(sessionId);
    if (existing) return existing;
    this.props.projection.ensureCakeChat(sessionId);
    this.targets.push(sessionId);
    return this.find(sessionId)!;
  }

  remove(sessionId: string) {
    const index = this.targets.indexOf(sessionId);
    if (index >= 0) this.targets.splice(index, 1);
  }

  /** Reconciles pending identities against the authoritative catalog without replacing loaded Stores. */
  reconcile(authoritativeSessionIds: ReadonlySet<string>) {
    this.props.pendingSessions().reconcileMaterialized(authoritativeSessionIds);
  }

  target(sessionId: string): CakeChatTarget {
    return { sessionId };
  }
}

function isRunning(model: Conversation) {
  return model.streaming || model.activeTurnIds.length > 0;
}
