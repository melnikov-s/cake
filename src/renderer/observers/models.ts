import { createIdleTranscripts } from "./idle-transcripts";
import { Schema, type Stream } from "effect";
import {
  CAKE_CHAT_SESSION_ID,
  isPermanentChatId,
  isRetiredSideChat,
} from "../../contracts/cake-chats/cake-chat-identity";
import { reportConversationProblem } from "../diagnostics/conversation-problems";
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
import type { SubagentWorkerTarget } from "../../contracts/subagents/subagent-data";
import type { ConversationLifecycleUpdate } from "../../contracts/conversations/conversation-data";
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
import type { MergeBatchCatalog } from "../models/MergeBatchCatalog";
import type { MergeCheckLog } from "../models/MergeCheckLog";
import { applyMergeCheckOutput, clearMergeCheckLog } from "../reducers/MergeCheckLogReducer";
import type {
  MergeHistory,
  MergeCheckLogTarget,
  MergeCheckOutput,
} from "../../contracts/worktrees/merge-queue-history";
import type { WaitingMessages } from "../models/WaitingMessages";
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
  applyConversationLifecycle,
  applyConversationUpdate,
  applyDiscussionSessionUpdate,
  unloadConversationProjection,
} from "../reducers/ConversationReducer";
import { applyDiscussionCatalogUpdate } from "../reducers/DiscussionReducer";
import { applyCakeChatControlUpdate } from "../reducers/CakeChatControlReducer";
import { applySubagentMetadata, applyWorkerTranscript } from "../reducers/SubagentReducer";
import {
  applyScheduledMessageUpdate,
  applyWaitingMessagesUpdate,
} from "../reducers/ScheduledMessageReducer";
import { applyManagedWorktreeCatalogUpdate } from "../reducers/WorktreeCatalogReducer";
import { applyWorktreeOperationCatalogUpdate } from "../reducers/WorktreeOperationReducer";
import type { StreamFailureAction, StreamOptions } from "./observe-stream";
import type { ChatConfiguration } from "../../contracts/conversations/session-contract";
import type { ConversationNavigationMetadataTarget } from "../lib/conversation-navigation-tree";

type ObservedProjectSessionTarget = ProjectSessionTarget & {
  readonly workingDirectory: string;
  readonly allowCreate?: boolean;
  readonly configuration?: ChatConfiguration;
};

interface ModelSource {
  readonly navigationTargets?: () => readonly ConversationNavigationMetadataTarget[];
  readonly focusedDiscussionOwners?: () => readonly ConversationNavigationMetadataTarget[];
  readonly focusedDiscussionTargets?: () => readonly ReviewThread[];
  readonly discussionSessionTargets?: () => readonly ReviewThread[];
  readonly subagentTranscriptTargets?: () => readonly SubagentWorkerTarget[];
  readonly projection: RootProjection;
  readonly observeSessionSignals?: boolean;
  readonly projectSessionCatalogQueries: () => ReadonlyArray<ProjectSessionCatalogQuery>;
  readonly onProjectSessionTitleChanged?: (sessionId: string, title: string) => void;
  readonly cakeChatCatalogQueries?: () => ReadonlyArray<CakeChatCatalogQuery>;
  readonly loadedProjectSessions?: () => ReadonlyArray<ObservedProjectSessionTarget>;
  readonly loadedCakeChatIds?: () => ReadonlyArray<string>;
  /** Whether to follow what waits in chats that are not loaded. */
  readonly waitingMessagesVisible?: () => boolean;
  /** The project whose merge queue is open. */
  readonly mergeQueueProject?: () => string | undefined;
  /** The check whose output is open. */
  readonly mergeCheckLogTarget?: () => MergeCheckLogTarget | undefined;
  readonly automationSessionTargets?: () => ReadonlyArray<{ sessionId: string }>;
  readonly projectSessionTargets: () => ReadonlyArray<ObservedProjectSessionTarget>;
  /**
   * Staged Project Sessions have no Pi session to observe yet, but their
   * Discussion catalog is observed so an assistant thread can exist first.
   */
  readonly stagedProjectSessionTargets?: () => ReadonlyArray<ObservedProjectSessionTarget>;
  readonly cakeChatTargets: () => ReadonlyArray<CakeChatTarget>;
}

const optional = <T, R>(value: T | undefined, map: (value: T) => R) =>
  value === undefined ? undefined : map(value);

type StreamFactory<Update> = (client: CakeIpcClientService) => Stream.Stream<Update, unknown>;

interface ModelObservation {
  readonly model: Model;
  readonly stop: () => void;
  readonly replacementGroup?: string;
  readonly clear?: () => void;
  readonly failed?: (error: unknown) => void;
  /**
   * Receives an update that could not be applied, and the stream goes on. Only for a stream in
   * which each update stands by itself and a later snapshot corrects whatever was missed.
   */
  readonly rejected?: (error: unknown) => void;
  /** A new number replaces the subscription, because the user asked again. */
  readonly request?: number;
  /** An expected, final answer that the conversation itself shows: no retry, log or toast. */
  readonly refused?: (error: unknown) => boolean;
}

type ModelObservationOptions<Update = unknown> = Omit<ModelObservation, "model" | "stop"> &
  Pick<StreamOptions<Update>, "recovered">;

type ModelInput = {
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
  readonly waitingMessages?: WaitingMessages | undefined;
  readonly mergeBatches?: { projectPath: string; model: MergeBatchCatalog } | undefined;
  readonly mergeCheckLog?: { target: MergeCheckLogTarget; model: MergeCheckLog } | undefined;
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
  connectionLost?: () => boolean,
) => {
  /** Losing the connection says nothing about the model. It is observed again on reconnect. */
  const failureMessage = (error: unknown) => {
    if (connectionLost?.()) return undefined;
    return error instanceof Error ? error.message : String(error);
  };
  const observations = new Map<string, ModelObservation>();
  // Materialized parents preserve worker Store identities/drafts across eviction.
  // Cold Sessions-only catalogs can drop their summaries when the navigator closes.
  const retainWorkerSummaries = new WeakSet<SubagentCatalog>();
  const idleTranscripts = createIdleTranscripts();
  let stopObservingSource: (() => void) | undefined;
  let disposed = false;

  const unavailable = (key: string, error: unknown) =>
    (key.startsWith("conversation:") || key.startsWith("conversation-lifecycle:")) &&
    Schema.is(SessionChatError)(error) &&
    (error.operation === "observeProjectSession" || error.operation === "observeLifecycle") &&
    error.message === "That session is no longer available";

  const unavailableDiscussion = (key: string, error: unknown) =>
    (key.startsWith("discussion-session:") || key.startsWith("conversation-lifecycle:")) &&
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
    options: ModelObservationOptions<Update>,
  ) => {
    const current = observations.get(key);
    if (current?.model === model) {
      if (current.request === options.request) return;
      stop(key, false);
    } else if (current) stop(key);
    let stopped = false;
    const stopObservation = () => {
      stopped = true;
      cancel();
    };
    const cancel = runtime.observe(
      stream,
      (value) => {
        if (stopped) return;
        try {
          apply(value);
        } catch (error) {
          if (!options.rejected) throw error;
          options.rejected(error);
        }
      },
      {
        recovered: options.recovered,
        onStopped: (error) => {
          // Stays registered, so nothing asks again until the reader closes and reopens it.
          if (options.refused?.(error)) return;
          if (unavailable(key, error)) {
            // A later explicit open can retry a terminally unavailable observation.
            if (observations.get(key)?.stop === stopObservation) stop(key, false);
            return;
          }
          onStopped?.(key, error, () => {
            if (disposed || observations.get(key)?.stop !== stopObservation) return;
            stop(key, false);
            observeModelStream(key, model, stream, apply, options);
          });
        },
        classifyFailure: (error): StreamFailureAction =>
          options.refused?.(error) || unavailable(key, error) || unavailableDiscussion(key, error)
            ? "stop"
            : "retry",
        reportFailure: (error) => {
          if (stopped) return;
          options.failed?.(error);
          if (!options.refused?.(error) && !unavailable(key, error))
            console.error(
              `[cake.renderer] ${key} observation failed\n${observationFailureDetails(key, error)}`,
            );
        },
      },
    );
    observations.set(key, { model, stop: stopObservation, ...options });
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
      options: ModelObservationOptions<Update> = {},
    ) => {
      active.add(key);
      observeModelStream(key, model, stream, apply, options);
    };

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
            model.observationError = failureMessage(error);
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
            model.observationError = failureMessage(error);
          },
        },
      );
    };

    const observeLifecycle = (
      model: Conversation,
      stream: StreamFactory<ConversationLifecycleUpdate>,
    ) => {
      const clear = () => {
        model.runtimeReady = false;
        model.streaming = false;
        model.activeTurnIds.splice(0);
      };
      observe(
        `conversation-lifecycle:${model.sessionId}`,
        model,
        stream,
        (update) => applyConversationLifecycle(model, update),
        {
          clear,
          failed: (error) =>
            batch(() => {
              clear();
              model.lifecycleError = failureMessage(error);
            }),
        },
      );
    };
    /** A chat with a transcript open shows them above its message box. */
    const observeEphemeralInstructions = (model: Conversation) => {
      const { sessionId } = model;
      if (!isPermanentChatId(sessionId)) return;
      observe(
        `ephemeral-instructions:${sessionId}`,
        model,
        (client) => client.cakeChats.observeEphemeralInstructions({ sessionId }),
        (items) => {
          model.ephemeralInstructions = items;
        },
        {
          clear: () => {
            model.ephemeralInstructions = [];
          },
        },
      );
    };
    const transcriptOptions = (
      model: Conversation,
      permanent = false,
    ): ModelObservationOptions => ({
      request: model.transcriptRequest,
      clear: () => {
        if (!permanent) untracked(() => idleTranscripts.add(model));
        // Keep the reader's last transcript, paged history and scroll anchor. A new
        // subscription starts with an authoritative snapshot, not deltas for this cache.
        model.transcriptCurrent = false;
        model.observationError = undefined;
      },
      failed: (error) => {
        model.observationError = failureMessage(error);
      },
      rejected: (cause) => {
        const error = cause instanceof Error ? cause : new Error(String(cause));
        // It stays until a snapshot applies, so the same failure is reported once until then.
        if (model.observationError === error.message) return;
        model.observationError = error.message;
        reportConversationProblem(error, { sessionId: model.sessionId });
      },
    });

    const conversations = [
      ...input.projectSessions.map(({ target, conversation }) => ({
        target: { _tag: "ProjectSession" as const, ...target },
        conversation,
      })),
      ...input.cakeChats.map(({ target, conversation }) => ({
        target: { _tag: "CakeChatSession" as const, ...target },
        conversation,
      })),
      ...(input.automationSessions ?? []).map(({ target, conversation }) => ({
        target: { _tag: "AutomationSession" as const, ...target },
        conversation,
      })),
    ];
    for (const { target, conversation } of conversations) {
      assertSessionIdentity(conversation, target.sessionId);
      untracked(() => {
        conversation.lifecycleObserved = true;
      });
      if (conversation.transcriptReaders > 0) {
        idleTranscripts.delete(conversation);
        observe(
          `conversation:${target.sessionId}`,
          conversation,
          (client) => {
            if (target.sessionId === CAKE_CHAT_SESSION_ID)
              rendererStartupTiming("cake-chat-projection-observe-start");
            return client.conversations.observe(target);
          },
          (update) => {
            const initial = target.sessionId === CAKE_CHAT_SESSION_ID && update._tag === "Snapshot";
            if (initial) rendererStartupTiming("cake-chat-projection-received");
            applyConversationUpdate(conversation, update);
            if (initial) rendererStartupTiming("cake-chat-projection-reduced");
          },
          {
            ...transcriptOptions(conversation, target._tag === "CakeChatSession"),
            // Saved history can be read although the session cannot start.
            recovered: (update) => update._tag === "Snapshot" || update._tag === "Event",
          },
        );
        observeEphemeralInstructions(conversation);
      }
      observeLifecycle(conversation, (client) => client.conversations.observeLifecycle(target));
    }

    const automations = input.automations;
    if (automations)
      observe(
        "automations",
        automations,
        (client) => client.automations.observe(),
        (update: AutomationCatalogUpdate) => applyAutomationCatalogUpdate(automations, update),
        {
          failed: (error) => {
            automations.observationError = failureMessage(error);
          },
        },
      );

    const waitingMessages = input.waitingMessages;
    if (waitingMessages)
      observe(
        "waiting-messages",
        waitingMessages,
        (client) => client.scheduledMessages.observe(),
        (update: ScheduledMessageUpdate) => applyWaitingMessagesUpdate(waitingMessages, update),
        {
          clear: () =>
            applyWaitingMessagesUpdate(waitingMessages, {
              _tag: "Snapshot",
              revision: 0,
              messages: [],
            }),
        },
      );

    const mergeBatches = input.mergeBatches;
    if (mergeBatches) {
      const { projectPath, model } = mergeBatches;
      observe(
        `merge-batches:${projectPath}`,
        model,
        (client) => client.managedWorktrees.observeMergeBatches({ projectPath }),
        ({ batches, outside }: MergeHistory) =>
          batch(() => {
            model.projectPath = projectPath;
            model.batches.splice(0, model.batches.length, ...batches);
            model.outside.splice(0, model.outside.length, ...outside);
          }),
      );
    }
    const mergeCheckLog = input.mergeCheckLog;
    if (mergeCheckLog) {
      const { target, model } = mergeCheckLog;
      observe(
        `merge-check-output:${target.checkId}:${target.step}`,
        model,
        (client) => client.managedWorktrees.observeMergeCheckOutput(target),
        (part: MergeCheckOutput) => applyMergeCheckOutput(model, target, part),
        {
          // Nobody reads it any more.
          clear: () => clearMergeCheckLog(model),
          failed: (error) =>
            batch(() => {
              clearMergeCheckLog(model);
              Object.assign(model, { ...target, observationError: failureMessage(error) });
            }),
        },
      );
    }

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
                // Dropping list demand clears its page, not a conversation being read.
                applySessionCatalogGroupUpdate(
                  input.sessionCatalog,
                  { ...query, limit: 0 },
                  {
                    _tag: "Snapshot",
                    revision: 0,
                    sessions: [],
                  },
                )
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
      const retired = isRetiredSideChat(thread);
      if (!retired) {
        untracked(() => {
          model.lifecycleObserved = true;
        });
        observeLifecycle(model, (client) => client.discussionSessions.observeLifecycle(target));
      }
      if (model.transcriptReaders > 0) {
        idleTranscripts.delete(model);
        observe(
          `discussion-session:${sessionId}`,
          model,
          (client) => client.discussionSessions.observe(target),
          (update: DiscussionSessionUpdate) =>
            applyDiscussionSessionUpdate(model, sessionId, update),
          {
            ...transcriptOptions(model),
            ...(retired ? { refused: Schema.is(DiscussionSessionError) } : null),
          },
        );
        if (!retired) observeEphemeralInstructions(model);
      }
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
    // Observed Project Sessions include the visible and running ones.
    const observed = new Set(input.projectSessions.map(({ conversation }) => conversation));
    untracked(() => idleTranscripts.trim((model) => observed.has(model)));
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
              ...cakeChats.map(({ target }) => ({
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
        waitingMessages: source.waitingMessagesVisible?.()
          ? source.projection.waitingMessages
          : undefined,
        mergeBatches: optional(source.mergeQueueProject?.(), (projectPath) => ({
          projectPath,
          model: source.projection.mergeBatches,
        })),
        mergeCheckLog: optional(source.mergeCheckLogTarget?.(), (target) => ({
          target,
          model: source.projection.mergeCheckLog,
        })),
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
  const observer = createModelObserver(
    runtime,
    (key, error, retry) => {
      root.toastStore.show({
        tone: "error",
        title: "Updates stopped",
        message: error instanceof Error ? error.message : String(error),
        details: observationFailureDetails(key, error),
        coalesceKey: `observation:${key}`,
        action: { label: "Retry", run: retry },
      });
    },
    () => root.connection?.connected === false,
  );
  observer.observe({
    projection,
    observeSessionSignals: true,
    navigationTargets: () => {
      const navigator = root.workspaceNavigatorStore;
      const mode = navigator.sessionListMode;
      return mode
        ? root.conversationNavigatorStore.metadataTargets(
            navigator.projectPath,
            mode === "my-sessions",
          )
        : [];
    },
    focusedDiscussionOwners: () => root.discussionNavigationStore.ownerTargets,
    focusedDiscussionTargets: () => root.discussionNavigationStore.discussionTargets,
    subagentTranscriptTargets: () => root.subagentTranscriptDemand.targets,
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
          // A resolved side chat is listed nowhere, and a new turn reopens it. Until then only
          // a reader or its own unfinished work needs its runtime.
          .filter(
            ({ thread, model, chatStore }) =>
              thread.status === "open" || model.transcriptReaders > 0 || chatStore.loading,
          )
          .map((session) => session.thread),
      ];
    },
    projectSessionCatalogQueries: () =>
      root.sidebarStore.sessionListStore.projectSessionCatalogQueries,
    onProjectSessionTitleChanged: (sessionId, title) => {
      root.sessionRegistry.pendingSessions.applyLiveTitle(sessionId, title);
      root.appShellStore.updateRecentTitle(sessionId, title);
    },
    loadedProjectSessions: () =>
      root.sessionRegistry.targets.map(({ sessionId, workspacePath }) => ({
        sessionId,
        workingDirectory: workspacePath,
      })),
    loadedCakeChatIds: () => root.cakeChatCollectionStore.registry.targets,
    mergeQueueProject: () => root.mergeQueueStore.shownProject,
    mergeCheckLogTarget: () => root.mergeQueueStore.openLog,
    waitingMessagesVisible: () => root.appShellStore.workspace === "automations",
    automationSessionTargets: () => root.automationSessionsStore.observationTargets,
    projectSessionTargets: () => root.projectSessionObservationTargets,
    stagedProjectSessionTargets: () => root.stagedProjectSessionTargets,
    cakeChatTargets: () => root.cakeChatCollectionStore.registry.observationTargets,
  });
  return observer.stop;
};
