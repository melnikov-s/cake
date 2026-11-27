import { Schema, type Stream } from "effect";
import type { TutorLearning } from "../models/TutorLearning";
import {
  CAKE_CHAT_SESSION_ID,
  TUTOR_SESSION_ID,
} from "../../contracts/cake-chats/cake-chat-identity";
import { rendererStartupTiming } from "../lib/startup-timing";
import { batch, effect as reactiveEffect, reaction, untracked, type Model } from "r-state-tree";
import type {
  CakeChatCatalogQuery,
  CakeChatTarget,
  CakeChatControlUpdate,
} from "../../contracts/cake-chats/cake-chat-data";
import type {
  CakeChatCatalogUpdate,
  DiscussionCatalogUpdate,
  ProjectCatalogUpdate,
  SessionCatalogUpdate,
} from "../../contracts/application/catalog-data";
import { SessionChatError } from "../../contracts/conversations/conversation-data";
import type { AutomationCatalogUpdate } from "../../contracts/automations/automation-control";
import type { AutomationCatalog } from "../models/AutomationCatalog";
import { applySessionSignalsUpdate } from "../reducers/SessionSignalsReducer";
import type { ProjectSessionSignalsUpdate } from "../../contracts/project-sessions/project-session-signals";
import { applyAutomationCatalogUpdate } from "../reducers/AutomationReducer";
import { DiscussionSessionError } from "../../contracts/discussion-sessions/discussion-session-data";
import type {
  DiscussionSessionTarget,
  DiscussionSessionUpdate,
} from "../../contracts/discussion-sessions/discussion-session-data";
import { hasSidecarConversation } from "../../contracts/discussion-sessions/discussion-session-data";
import type { ReviewThread } from "../models/ReviewThread";
import type {
  ProjectSessionCatalogQuery,
  ProjectSessionTarget,
} from "../../contracts/project-sessions/project-session-data";
import {
  SubagentHandleId,
  type SubagentWorkerTarget,
} from "../../contracts/subagents/subagent-data";
import { subagentTranscriptKey } from "../stores/SubagentTranscriptDemandStore";
import type { ScheduledMessageUpdate } from "../../contracts/scheduled-messages/scheduled-message-data";
import type { ManagedWorktreeCatalogUpdate } from "../../contracts/worktrees/managed-worktree-data";
import type { WorktreeOperationCatalogUpdate } from "../../contracts/worktrees/worktree-operation-data";
import type { CakeIpcClientService } from "../../ipc/client/CakeIpcClient";
import type { Runtime } from "../runtime";
import type { RootStore } from "../stores/RootStore";
import type { CakeChatCatalog } from "../models/CakeChatCatalog";
import type { ProjectCatalog } from "../models/ProjectCatalog";
import type { RootProjection } from "../models/RootProjection";
import type { Conversation } from "../models/Conversation";
import type { DiscussionCatalog } from "../models/DiscussionCatalog";
import type { SubagentCatalog } from "../models/SubagentCatalog";
import type { ScheduledMessageCatalog } from "../models/ScheduledMessageCatalog";
import type { CakeChatControls } from "../models/CakeChatControls";
import type { SessionCatalog } from "../models/SessionCatalog";
import type { WorktreeCatalog } from "../models/WorktreeCatalog";
import type { WorktreeOperationCatalog } from "../models/WorktreeOperationCatalog";
import {
  applyCakeChatCatalogGroupUpdate,
  applyProjectCatalogUpdate,
  applySessionCatalogGroupUpdate,
  CatalogIdentityCollisionError,
} from "../reducers/CatalogReducer";
import {
  applyConversationUpdate,
  applyDiscussionSessionUpdate,
  unloadConversationProjection,
} from "../reducers/ConversationReducer";
import { applyDiscussionCatalogUpdate } from "../reducers/DiscussionReducer";
import { applyCakeChatControlUpdate } from "../reducers/CakeChatControlReducer";
import { applySubagentMetadata, applyWorkerTranscript } from "../reducers/SubagentReducer";
import { applyScheduledMessageUpdate } from "../reducers/ScheduledMessageReducer";
import { applyManagedWorktreeCatalogUpdate } from "../reducers/WorktreeCatalogReducer";
import { applyWorktreeOperationCatalogUpdate } from "../reducers/WorktreeOperationReducer";
import type { StreamFailureAction } from "./observe-stream";
import type { ChatConfiguration } from "../../contracts/conversations/session-contract";
import type { ConversationNavigationMetadataTarget } from "../lib/conversation-navigation-tree";

type ObservedProjectSessionTarget = ProjectSessionTarget & {
  readonly workingDirectory: string;
  readonly allowCreate?: boolean;
  readonly configuration?: ChatConfiguration;
};

interface ModelSource {
  readonly tutorVisible?: () => boolean;
  readonly navigationTargets?: () => readonly ConversationNavigationMetadataTarget[];
  readonly focusedDiscussionOwners?: () => readonly ConversationNavigationMetadataTarget[];
  readonly focusedDiscussionTargets?: () => readonly ReviewThread[];
  readonly discussionSessionTargets?: () => readonly ReviewThread[];
  readonly selectedConversationId?: () => string | undefined;
  readonly subagentTranscriptTargets?: () => readonly SubagentWorkerTarget[];
  readonly projection: RootProjection;
  readonly observeSessionSignals?: boolean;
  readonly projectSessionCatalogQueries: () => ReadonlyArray<ProjectSessionCatalogQuery>;
  readonly onProjectSessionTitleChanged?: (sessionId: string, title: string) => void;
  readonly cakeChatCatalogQueries?: () => ReadonlyArray<CakeChatCatalogQuery>;
  readonly loadedProjectSessions?: () => ReadonlyArray<ObservedProjectSessionTarget>;
  readonly loadedCakeChatIds?: () => ReadonlyArray<string>;
  readonly automationSessionTargets?: () => ReadonlyArray<{ sessionId: string }>;
  readonly projectSessionTargets: () => ReadonlyArray<ObservedProjectSessionTarget>;
  /**
   * Staged Project Sessions have no Pi session to observe yet, but their
   * Discussion catalog is observed so an assistant thread can exist first.
   */
  readonly stagedProjectSessionTargets?: () => ReadonlyArray<ObservedProjectSessionTarget>;
  readonly cakeChatTargets: () => ReadonlyArray<CakeChatTarget>;
}

type StreamFactory<Update> = (client: CakeIpcClientService) => Stream.Stream<Update, unknown>;

interface ModelObservation {
  readonly model: Model;
  readonly stop: () => void;
  readonly replacementGroup?: string;
  readonly clear?: () => void;
  readonly failed?: (error: unknown) => void;
}

type ModelObservationOptions = Omit<ModelObservation, "model" | "stop">;

type ModelInput = {
  readonly tutor?: TutorLearning;
  readonly selectedConversationId?: string;
  readonly workerTranscripts?: readonly {
    target: SubagentWorkerTarget;
    catalog: SubagentCatalog;
  }[];
  readonly focusedDiscussionCatalogs?: readonly {
    target: ConversationNavigationMetadataTarget;
    discussions: DiscussionCatalog;
    subagents: SubagentCatalog;
  }[];
  readonly navigationCatalogs?: readonly {
    target: ConversationNavigationMetadataTarget;
    discussions: DiscussionCatalog;
    subagents: SubagentCatalog;
  }[];
  readonly projects: ProjectCatalog;
  readonly automations?: AutomationCatalog;
  readonly automationSessions?: ReadonlyArray<{
    target: { sessionId: string };
    conversation: Conversation;
  }>;
  readonly sessionCatalog: SessionCatalog;
  readonly observeSessionSignals?: boolean;
  readonly worktrees?: WorktreeCatalog;
  readonly worktreeOperations?: WorktreeOperationCatalog;
  readonly projectSessionCatalogQueries?: ReadonlyArray<ProjectSessionCatalogQuery>;
  readonly onProjectSessionTitleChanged?: (sessionId: string, title: string) => void;
  readonly cakeChatCatalog: CakeChatCatalog;
  readonly cakeChatCatalogQueries?: ReadonlyArray<CakeChatCatalogQuery>;
  readonly projectSessions: ReadonlyArray<{
    target: ObservedProjectSessionTarget;
    conversation: Conversation;
    discussions: DiscussionCatalog;
    subagents: SubagentCatalog;
    schedules: ScheduledMessageCatalog;
  }>;
  /** Staged parents observed for their Discussion catalog only. */
  readonly discussionCatalogs?: ReadonlyArray<{
    target: ProjectSessionTarget;
    model: DiscussionCatalog;
  }>;
  readonly cakeChats: ReadonlyArray<{
    target: CakeChatTarget;
    conversation: Conversation;
    controls: CakeChatControls;
    subagents: SubagentCatalog;
    schedules: ScheduledMessageCatalog;
    /** Side chats branched from this Cake Chat's messages. */
    sideChats: DiscussionCatalog;
  }>;
  readonly discussionSessions?: ReadonlyArray<{
    thread: ReviewThread;
    model: Conversation;
  }>;
};

/** Creates the window's dynamic observer for passive projection Models. */
export const createModelObserver = (
  runtime: Runtime,
  onStopped?: (key: string, error: unknown, retry: () => void) => void,
) => {
  const observations = new Map<string, ModelObservation>();
  // Materialized parents preserve worker Store identities/drafts across eviction.
  // Cold Sessions-only catalogs can drop their summaries when the navigator closes.
  const retainWorkerSummaries = new WeakSet<SubagentCatalog>();
  let stopObservingSource: (() => void) | undefined;
  let disposed = false;

  const unavailable = (key: string, error: unknown) =>
    key.startsWith("conversation:") &&
    Schema.is(SessionChatError)(error) &&
    error.operation === "observeProjectSession" &&
    error.message === "That session is no longer available";

  const unavailableDiscussion = (key: string, error: unknown) =>
    key.startsWith("discussion-session:") &&
    Schema.is(DiscussionSessionError)(error) &&
    error.message === "That session is no longer available";

  const stop = (key: string, clear = true) => {
    const observation = observations.get(key);
    observation?.stop();
    observations.delete(key);
    if (clear) observation?.clear?.();
  };

  const observeModelStream = <Update>(
    key: string,
    model: Model,
    stream: StreamFactory<Update>,
    apply: (update: Update) => void,
    options: ModelObservationOptions,
  ) => {
    const current = observations.get(key);
    if (current?.model === model) return;
    if (current) stop(key);
    const cancel = runtime.observe(stream, apply, {
      onStopped: (error) => {
        if (unavailable(key, error)) {
          // A later explicit open can retry a terminally unavailable observation.
          if (observations.get(key)?.stop === cancel) observations.delete(key);
          return;
        }
        onStopped?.(key, error, () => {
          if (disposed || observations.get(key)?.stop !== cancel) return;
          stop(key, false);
          observeModelStream(key, model, stream, apply, options);
        });
      },
      classifyFailure: (error): StreamFailureAction =>
        unavailable(key, error) || unavailableDiscussion(key, error) ? "stop" : "retry",
      reportFailure: (error) => {
        options.failed?.(error);
        if (!unavailable(key, error))
          console.error(
            `[cake.renderer] ${key} observation failed\n${observationFailureDetails(key, error)}`,
          );
      },
    });
    observations.set(key, { model, stop: cancel, ...options });
  };

  const assertSessionIdentity = (model: Conversation, sessionId: string) => {
    if (model.sessionId !== sessionId)
      throw new Error(`Conversation Model identity collision: ${sessionId}`);
  };

  const sync = (input: ModelInput) => {
    const active = new Set<string>();
    const observe = <Update>(
      key: string,
      model: Model,
      stream: StreamFactory<Update>,
      apply: (update: Update) => void,
      options: ModelObservationOptions = {},
    ) => {
      active.add(key);
      observeModelStream(key, model, stream, apply, options);
    };

    const tutor = input.tutor;
    if (tutor)
      observe(
        "tutor-learning",
        tutor,
        (client) => client.cakeChats.observeTutor({}),
        (state) => {
          tutor.error = undefined;
          tutor.state = state;
        },
        {
          failed: (error) => {
            tutor.error = error instanceof Error ? error.message : String(error);
          },
        },
      );

    const observeDiscussionCatalog = (target: ProjectSessionTarget, model: DiscussionCatalog) =>
      observe(
        `discussion-catalog:${target.sessionId}`,
        model,
        (client) =>
          client.discussionSessions.observeCatalog({
            parentSessionId: target.sessionId,
            workingDirectory: target.workingDirectory ?? "",
          }),
        (update: DiscussionCatalogUpdate) => {
          model.observationError = undefined;
          applyDiscussionCatalogUpdate(model, target.sessionId, update);
        },
        {
          failed: (error) => {
            model.observationError = error instanceof Error ? error.message : String(error);
          },
        },
      );

    const observeSubagentMetadata = (model: SubagentCatalog, retain = true) => {
      if (retain) retainWorkerSummaries.add(model);
      observe(
        `subagent-metadata:${model.sessionId}`,
        model,
        (client) => client.subagents.observeMetadata({ parentSessionId: model.sessionId }),
        (metadata) => applySubagentMetadata(model, metadata),
        {
          clear: () =>
            untracked(() =>
              batch(() => {
                if (!retainWorkerSummaries.has(model))
                  model.metadata.splice(0, model.metadata.length);
                model.metadataLoaded = false;
                model.observationError = undefined;
              }),
            ),
          failed: (error) => {
            model.observationError = error instanceof Error ? error.message : String(error);
          },
        },
      );
    };

    // Start the selected projection before any ancillary catalog acquisition.
    // These remain independent scoped Streams: a slow catalog cannot hold chat startup.
    const conversations = [
      ...input.projectSessions.map(({ target, conversation }) => ({
        sessionId: target.sessionId,
        start: () => {
          assertSessionIdentity(conversation, target.sessionId);
          observe(
            `conversation:${target.sessionId}`,
            conversation,
            (client) => client.conversations.observe({ _tag: "ProjectSession", ...target }),
            (update) => applyConversationUpdate(conversation, update),
            {
              clear: () => unloadConversationProjection(conversation),
              failed: (error) => {
                conversation.historyOnly = true;
                conversation.observationError =
                  error instanceof Error ? error.message : String(error);
              },
            },
          );
        },
      })),
      ...input.cakeChats.map(({ target, conversation }) => ({
        sessionId: target.sessionId,
        start: () => {
          assertSessionIdentity(conversation, target.sessionId);
          observe(
            `conversation:${target.sessionId}`,
            conversation,
            (client) => {
              if (target.sessionId === CAKE_CHAT_SESSION_ID)
                rendererStartupTiming("cake-chat-projection-observe-start");
              return client.conversations.observe({ _tag: "CakeChatSession", ...target });
            },
            (update) => {
              const initial =
                target.sessionId === CAKE_CHAT_SESSION_ID && update._tag === "Snapshot";
              if (initial) rendererStartupTiming("cake-chat-projection-received");
              applyConversationUpdate(conversation, update);
              if (initial) rendererStartupTiming("cake-chat-projection-reduced");
            },
            {
              // Loaded chats retain their last history projection when hidden. The registry
              // owns its lifetime; closing an observation must not make a warm switch cold.
              failed: (error) => {
                conversation.observationError =
                  error instanceof Error ? error.message : String(error);
              },
            },
          );
        },
      })),
      ...(input.automationSessions ?? []).map(({ target, conversation }) => ({
        sessionId: target.sessionId,
        start: () => {
          assertSessionIdentity(conversation, target.sessionId);
          observe(
            `conversation:${target.sessionId}`,
            conversation,
            (client) =>
              client.conversations.observe({
                _tag: "AutomationSession",
                sessionId: target.sessionId,
              }),
            (update) => applyConversationUpdate(conversation, update),
            {
              clear: () => unloadConversationProjection(conversation),
              failed: (error) => {
                conversation.historyOnly = true;
                conversation.observationError =
                  error instanceof Error ? error.message : String(error);
              },
            },
          );
        },
      })),
    ];
    conversations.find(({ sessionId }) => sessionId === input.selectedConversationId)?.start();
    for (const conversation of conversations)
      if (conversation.sessionId !== input.selectedConversationId) conversation.start();

    const automations = input.automations;
    if (automations)
      observe(
        "automations",
        automations,
        (client) => client.automations.observe(),
        (update: AutomationCatalogUpdate) => applyAutomationCatalogUpdate(automations, update),
        {
          failed: (error) => {
            automations.observationError = error instanceof Error ? error.message : String(error);
          },
        },
      );

    const worktreeOperations = input.worktreeOperations;
    if (worktreeOperations)
      observe(
        "managed-worktree-operations",
        worktreeOperations,
        (client) => client.managedWorktrees.observeOperations(),
        (update: WorktreeOperationCatalogUpdate) =>
          applyWorktreeOperationCatalogUpdate(worktreeOperations, update),
      );
    const worktrees = input.worktrees;
    if (worktrees)
      observe(
        "managed-worktrees",
        worktrees,
        (client) => client.managedWorktrees.observeCatalog(),
        (update: ManagedWorktreeCatalogUpdate) =>
          applyManagedWorktreeCatalogUpdate(worktrees, update),
      );
    observe(
      "projects",
      input.projects,
      (client) => client.projects.observeCatalog(),
      (update: ProjectCatalogUpdate) => applyProjectCatalogUpdate(input.projects, update),
    );
    if (input.observeSessionSignals)
      observe(
        "project-session-signals",
        input.sessionCatalog.signals,
        (client) => client.projectSessions.observeSignals(),
        (update: ProjectSessionSignalsUpdate) => {
          applySessionSignalsUpdate(input.sessionCatalog, update);
          if (update._tag === "TitleChanged")
            input.onProjectSessionTitleChanged?.(update.sessionId, update.title);
        },
      );
    for (const query of input.projectSessionCatalogQueries ?? []) {
      const group = `project-session-catalog:${query.resolved ? "resolved" : "active"}:${query.projectPath}`;
      const key = query.resolved ? `${group}:${query.limit ?? 10}` : group;
      observe(
        key,
        input.sessionCatalog,
        (client) => client.projectSessions.observeCatalog(query),
        (update: SessionCatalogUpdate) => {
          applySessionCatalogGroupUpdate(input.sessionCatalog, query, update);
          if (update._tag === "Event" && update.event._tag === "TitleChanged" && !query.resolved)
            input.onProjectSessionTitleChanged?.(update.event.sessionId, update.event.title);
        },
        {
          replacementGroup: group,
          clear: query.resolved
            ? () =>
                applySessionCatalogGroupUpdate(input.sessionCatalog, query, {
                  _tag: "Snapshot",
                  revision: 0,
                  sessions: [],
                })
            : undefined,
        },
      );
    }

    for (const query of input.cakeChatCatalogQueries ?? [{ resolved: false }]) {
      const key = `cake-chat-catalog:${query.resolved ? `resolved:${query.limit}` : "active"}`;
      observe(
        key,
        input.cakeChatCatalog,
        (client) => client.cakeChats.observeCatalog(query),
        (update: CakeChatCatalogUpdate) => {
          applyCakeChatCatalogGroupUpdate(input.cakeChatCatalog, query, update);
          if (!query.resolved && update._tag === "Snapshot")
            rendererStartupTiming("cake-chat-catalog-initial-received");
        },
        {
          replacementGroup: `cake-chat-catalog:${query.resolved ? "resolved" : "active"}`,
          clear: () =>
            applyCakeChatCatalogGroupUpdate(input.cakeChatCatalog, query, {
              _tag: "Snapshot",
              revision: 0,
              sessions: [],
            }),
        },
      );
    }

    for (const { target, discussions, subagents, schedules } of input.projectSessions) {
      observe(
        `scheduled-messages:${target.sessionId}`,
        schedules,
        (client) => client.scheduledMessages.observe(target.sessionId),
        (update: ScheduledMessageUpdate) => applyScheduledMessageUpdate(schedules, update),
      );
      observeDiscussionCatalog(target, discussions);
      observeSubagentMetadata(subagents);
    }

    for (const { target, catalog } of input.workerTranscripts ?? []) {
      observeSubagentMetadata(catalog);
      observe(
        `subagent-transcript:${subagentTranscriptKey(target)}`,
        catalog,
        (client) => client.subagents.observeWorker(target),
        (activity) => applyWorkerTranscript(catalog, target, activity),
        {
          clear: () =>
            batch(() => {
              catalog.transcripts.delete(target.handleId);
              catalog.transcriptErrors.delete(target.handleId);
            }),
          failed: (error) => {
            catalog.transcriptErrors.set(
              target.handleId,
              error instanceof Error ? error.message : String(error),
            );
          },
        },
      );
    }

    for (const { target, discussions, subagents } of input.navigationCatalogs ?? []) {
      observe(
        `navigation-discussions:${target.sessionId}`,
        discussions,
        (client) =>
          target.kind === "cake-chat"
            ? client.cakeChats.observeSideChatMetadata({ sessionId: target.sessionId })
            : client.discussionSessions.observeMetadata({
                parentSessionId: target.sessionId,
                workingDirectory: target.workingDirectory,
              }),
        (metadata) =>
          batch(() => {
            discussions.metadata.splice(0, discussions.metadata.length, ...metadata);
            discussions.metadataLoaded = true;
          }),
        {
          clear: () =>
            batch(() => {
              discussions.metadata.splice(0, discussions.metadata.length);
              discussions.metadataLoaded = false;
            }),
        },
      );
      observeSubagentMetadata(subagents, false);
    }

    for (const { target, discussions, subagents } of input.focusedDiscussionCatalogs ?? []) {
      observeDiscussionCatalog(target, discussions);
      observeSubagentMetadata(subagents);
    }

    for (const { target, model } of input.discussionCatalogs ?? [])
      observeDiscussionCatalog(target, model);

    for (const { thread, model } of input.discussionSessions ?? []) {
      const sessionId = thread.sidecarSessionId!;
      assertSessionIdentity(model, sessionId);
      const target: DiscussionSessionTarget = {
        parentSessionId: thread.parentSessionId,
        workingDirectory: thread.workingDirectory,
        threadId: thread.id,
      };
      observe(
        `discussion-session:${sessionId}`,
        model,
        (client) => client.discussionSessions.observe(target),
        (update: DiscussionSessionUpdate) => applyDiscussionSessionUpdate(model, sessionId, update),
        {
          clear: () => unloadConversationProjection(model),
          failed: (error) => {
            model.observationError = error instanceof Error ? error.message : String(error);
          },
        },
      );
    }

    for (const {
      target,
      conversation,
      controls,
      subagents,
      schedules,
      sideChats,
    } of input.cakeChats) {
      assertSessionIdentity(conversation, target.sessionId);
      if (target.sessionId === TUTOR_SESSION_ID) continue;
      observe(
        `cake-chat-side-chats:${target.sessionId}`,
        sideChats,
        (client) => client.cakeChats.observeSideChats({ sessionId: target.sessionId }),
        (update: DiscussionCatalogUpdate) =>
          applyDiscussionCatalogUpdate(sideChats, target.sessionId, update),
      );
      observeSubagentMetadata(subagents);
      observe(
        `scheduled-messages:${target.sessionId}`,
        schedules,
        (client) => client.scheduledMessages.observe(target.sessionId),
        (update: ScheduledMessageUpdate) => applyScheduledMessageUpdate(schedules, update),
      );
      observe(
        `cake-chat-controls:${target.sessionId}`,
        controls,
        (client) => client.cakeChats.observeControls(target),
        (update: CakeChatControlUpdate) => applyCakeChatControlUpdate(controls, update),
        {
          clear: () => applyCakeChatControlUpdate(controls, { _tag: "Snapshot", requests: [] }),
        },
      );
    }

    // One demand change can evict several parents; their clears notify readers once.
    batch(() => {
      for (const [key, observation] of observations) {
        if (active.has(key)) continue;
        const hasReplacement =
          observation.replacementGroup !== undefined &&
          [...observations.entries()].some(
            ([candidateKey, candidate]) =>
              active.has(candidateKey) &&
              candidate.model === observation.model &&
              candidate.replacementGroup === observation.replacementGroup,
          );
        stop(key, !hasReplacement);
      }
    });
  };

  const observe = (source: ModelSource) => {
    if (stopObservingSource)
      throw new Error("Renderer Model observation already has a Model source");
    const loadedIdentities = () => ({
      loadedProjectSessions: source
        .loadedProjectSessions?.()
        .map(({ sessionId, workingDirectory }) => ({
          sessionId,
          workingDirectory,
        })),
      loadedCakeChatIds: source.loadedCakeChatIds?.().slice(),
      loadedAutomationIds: source.automationSessionTargets?.().map(({ sessionId }) => sessionId),
      navigationIds: new Set([
        ...(source.navigationTargets?.() ?? []).map(({ sessionId }) => sessionId),
        ...(source.subagentTranscriptTargets?.() ?? []).map(
          ({ parentSessionId }) => parentSessionId,
        ),
        ...(source.focusedDiscussionOwners?.() ?? []).map(({ sessionId }) => sessionId),
        ...(source.focusedDiscussionTargets?.() ?? []).flatMap((thread) =>
          thread.sidecarSessionId ? [thread.sidecarSessionId] : [],
        ),
      ]),
      stagedIds: new Set(
        (source.stagedProjectSessionTargets?.() ?? []).map(({ sessionId }) => sessionId),
      ),
    });
    // Identity lifetime follows the loaded registry, not selection or observation
    // demand. A reaction tracks only these inputs, not the collections reconciled
    // below, so switching warm sessions never re-ensures every loaded identity.
    const reconcileLoadedIdentities = ({
      loadedProjectSessions,
      loadedCakeChatIds,
      loadedAutomationIds,
      stagedIds,
      navigationIds,
    }: ReturnType<typeof loadedIdentities>) => {
      if (loadedProjectSessions) {
        const loadedIds = new Set(loadedProjectSessions.map(({ sessionId }) => sessionId));
        const projectionIds = new Set([
          ...source.projection.projectConversations.map(({ sessionId }) => sessionId),
          ...source.projection.discussionCatalogs.map(({ sessionId }) => sessionId),
          ...source.projection.subagentCatalogs.map(({ sessionId }) => sessionId),
          ...source.projection.scheduledMessageCatalogs.map(({ sessionId }) => sessionId),
        ]);
        // Cake Chat also owns subagent and side chat catalogs keyed by its ID.
        const cakeChatIds = new Set(loadedCakeChatIds ?? []);
        for (const sessionId of projectionIds)
          if (!loadedIds.has(sessionId) && !cakeChatIds.has(sessionId)) {
            if (navigationIds.has(sessionId)) {
              const conversation = source.projection.findProjectConversation(sessionId);
              if (conversation) unloadConversationProjection(conversation);
            } else
              source.projection.removeProjectSessionProjections(sessionId, {
                retainDiscussionCatalog: stagedIds.has(sessionId),
              });
          }
      }
      if (loadedAutomationIds) {
        const loadedIds = new Set(loadedAutomationIds);
        for (const sessionId of loadedAutomationIds)
          source.projection.automationConversation(sessionId);
        for (const { sessionId } of source.projection.automationConversations.slice())
          if (!loadedIds.has(sessionId)) source.projection.removeAutomationProjections(sessionId);
      }
      if (loadedCakeChatIds) {
        const loadedIds = new Set(loadedCakeChatIds);
        for (const sessionId of loadedCakeChatIds)
          source.projection.cakeChatConversation(sessionId);
        const projectionIds = new Set([
          ...source.projection.cakeChatConversations.map(({ sessionId }) => sessionId),
          ...source.projection.cakeChatControls.map(({ sessionId }) => sessionId),
        ]);
        for (const sessionId of projectionIds)
          if (!loadedIds.has(sessionId)) source.projection.removeCakeChatProjections(sessionId);
      }
    };
    reconcileLoadedIdentities(loadedIdentities());
    const stopReconciling = reaction(loadedIdentities, reconcileLoadedIdentities);
    const stopDemand = reactiveEffect(() => {
      const stagedProjectSessionTargets = source.stagedProjectSessionTargets?.() ?? [];
      const projectSessions = source.projectSessionTargets().map((target) => ({
        target,
        conversation: source.projection.projectConversation(
          target.sessionId,
          target.workingDirectory,
        ),
        discussions: source.projection.discussionCatalog(target.sessionId),
        subagents: source.projection.subagentCatalog(target.sessionId),
        schedules: source.projection.scheduledMessageCatalog(target.sessionId),
      }));
      const observedIds = new Set(projectSessions.map(({ target }) => target.sessionId));
      const discussionCatalogs = stagedProjectSessionTargets
        .filter((target) => !observedIds.has(target.sessionId))
        .map((target) => ({
          target,
          model: source.projection.discussionCatalog(target.sessionId),
        }));
      const cakeChats = source.cakeChatTargets().map((target) => ({
        target,
        conversation: source.projection.cakeChatConversation(target.sessionId),
        controls: source.projection.controlsForCakeChat(target.sessionId),
        subagents: source.projection.subagentCatalog(target.sessionId),
        schedules: source.projection.scheduledMessageCatalog(target.sessionId),
        sideChats: source.projection.discussionCatalog(target.sessionId),
      }));
      // Parent catalogs are metadata demand, never implicit transcript readers.
      const liveThreads: ReviewThread[] = [];
      for (const thread of [
        ...(source.discussionSessionTargets?.() ?? []),
        ...(source.focusedDiscussionTargets?.() ?? []),
      ]) {
        if (
          hasSidecarConversation(thread) &&
          !liveThreads.some((existing) => existing.sidecarSessionId === thread.sidecarSessionId)
        )
          liveThreads.push(thread);
      }
      sync({
        tutor: source.tutorVisible?.() ? source.projection.tutorLearning : undefined,
        selectedConversationId: source.selectedConversationId?.(),
        workerTranscripts: source.subagentTranscriptTargets?.().map((target) => ({
          target,
          catalog: source.projection.subagentCatalog(target.parentSessionId),
        })),
        focusedDiscussionCatalogs: (source.focusedDiscussionOwners?.() ?? []).map((target) => ({
          target,
          discussions: source.projection.discussionCatalog(target.sessionId),
          subagents: source.projection.subagentCatalog(target.sessionId),
        })),
        navigationCatalogs: [
          ...new Map(
            [
              ...(source.navigationTargets?.() ?? []),
              ...projectSessions.map(({ target }) => ({
                ...target,
                kind: "project-session" as const,
              })),
              ...cakeChats
                .filter(({ target }) => target.sessionId !== TUTOR_SESSION_ID)
                .map(({ target }) => ({
                  ...target,
                  workingDirectory: "",
                  kind: "cake-chat" as const,
                })),
              ...(source.focusedDiscussionOwners?.() ?? []),
            ].map((target) => [target.sessionId, target]),
          ).values(),
        ].map((target) => ({
          target,
          discussions: source.projection.discussionCatalog(target.sessionId),
          subagents: source.projection.subagentCatalog(target.sessionId),
        })),
        projects: source.projection.projects,
        automations: source.projection.automations,
        automationSessions: (source.automationSessionTargets?.() ?? []).map((target) => ({
          target,
          conversation: source.projection.automationConversation(target.sessionId),
        })),
        sessionCatalog: source.projection.sessionCatalog,
        observeSessionSignals: source.observeSessionSignals,
        worktrees: source.projection.worktrees,
        worktreeOperations: source.projection.worktreeOperations,
        projectSessionCatalogQueries: source.projectSessionCatalogQueries(),
        onProjectSessionTitleChanged: source.onProjectSessionTitleChanged,
        cakeChatCatalog: source.projection.cakeChatCatalog,
        cakeChatCatalogQueries: source.cakeChatCatalogQueries?.(),
        projectSessions,
        discussionCatalogs,
        cakeChats,
        discussionSessions: liveThreads.map((thread) => {
          const entry = {
            thread,
            model: source.projection.discussionConversation(
              thread.sidecarSessionId!,
              thread.workingDirectory,
              thread.parentSessionId,
            ),
          };
          return entry;
        }),
      });
    });
    stopObservingSource = () => {
      stopReconciling();
      stopDemand();
    };
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopObservingSource?.();
    stopObservingSource = undefined;
    for (const observation of observations.values()) observation.stop();
    observations.clear();
  };

  return { observe, sync, stop: dispose };
};

const observationFailureDetails = (key: string, error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  const collisionIds =
    error instanceof CatalogIdentityCollisionError
      ? error.values
      : (message
          .match(/Session ID collision: ([^(\n]+)/)?.[1]
          ?.split(",")
          .map((value) => value.trim())
          .filter(Boolean) ?? []);
  const context =
    error instanceof CatalogIdentityCollisionError && error.context
      ? [`Context: ${error.context}`]
      : [];
  const stack = error instanceof Error && error.stack ? error.stack : undefined;
  return [
    `Observer: ${key}`,
    `Error: ${message}`,
    ...(collisionIds.length > 0 ? [`Session IDs: ${collisionIds.join(", ")}`] : []),
    ...context,
    ...(stack && stack !== message ? ["", "Stack / cause:", stack] : []),
  ].join("\n");
};

/** Observes the Models demanded by one renderer window's Store tree. */
export const observeModels = (runtime: Runtime, projection: RootProjection, root: RootStore) => {
  const observer = createModelObserver(runtime, (key, error, retry) => {
    root.toastStore.show({
      tone: "error",
      title: "Updates stopped",
      message: error instanceof Error ? error.message : String(error),
      details: observationFailureDetails(key, error),
      coalesceKey: `observation:${key}`,
      action: { label: "Retry", run: retry },
    });
  });
  observer.observe({
    projection,
    tutorVisible: () => root.appShellStore.surface === "tutor",
    observeSessionSignals: true,
    navigationTargets: () =>
      root.workspaceNavigatorStore.visible &&
      !root.workspaceNavigatorStore.showingWidget &&
      root.workspaceNavigatorStore.mode === "sessions"
        ? root.conversationNavigatorStore.metadataTargets()
        : [],
    focusedDiscussionOwners: () => root.discussionNavigationStore.ownerTargets,
    focusedDiscussionTargets: () => root.discussionNavigationStore.discussionTargets,
    selectedConversationId: () => root.appShellStore.activeConversation?.sessionId,
    subagentTranscriptTargets: () => {
      const readers = root.subagentTranscriptDemand.targets;
      const selected =
        root.workspaceSession?.conversationSessionStore.sideChatStore.target?.navigationTarget;
      if (
        selected?.kind !== "subagent" ||
        readers.some(
          (reader) =>
            reader.parentSessionId === selected.sessionId && reader.handleId === selected.handleId,
        )
      )
        return readers;
      // A focused panel is demand before React mounts it. Independent drawers
      // can still retain their readers after this focused selection changes.
      return [
        ...readers,
        {
          parentSessionId: selected.sessionId,
          handleId: SubagentHandleId.make(selected.handleId),
        },
      ];
    },
    discussionSessionTargets: () => {
      const projectSessions = root.sessionRegistry.discussionSessionDemand;
      const cakeChats = root.cakeChatCollectionStore.registry.sessions;
      return [
        ...projectSessions.flatMap((session) => session.openingDiscussionThread ?? []),
        ...[
          ...root.reviewsStore.discussionSessions,
          ...cakeChats.flatMap((session) => session.sideChats.discussionSessions),
          ...root.discussionNavigationStore.sessions,
        ]
          .filter((session) => session.transcriptDemanded)
          .map((session) => session.thread),
      ];
    },
    projectSessionCatalogQueries: () =>
      root.sidebarStore.sessionListStore.projectSessionCatalogQueries,
    onProjectSessionTitleChanged: (sessionId, title) =>
      root.sessionRegistry.pendingSessions.applyLiveTitle(sessionId, title),
    loadedProjectSessions: () =>
      root.sessionRegistry.targets.map(({ sessionId, workspacePath }) => ({
        sessionId,
        workingDirectory: workspacePath,
      })),
    loadedCakeChatIds: () => root.cakeChatCollectionStore.registry.targets,
    automationSessionTargets: () => root.automationSessionsStore.observationTargets,
    projectSessionTargets: () => root.projectSessionObservationTargets,
    stagedProjectSessionTargets: () => root.stagedProjectSessionTargets,
    cakeChatTargets: () => root.cakeChatCollectionStore.registry.observationTargets,
  });
  return observer.stop;
};
