import {
  isPermanentChatId,
  isRetiredSideChat,
} from "../../contracts/cake-chats/cake-chat-identity";
import { Store, child, createStore } from "r-state-tree";
import type { ModelPreset, UiPart } from "../../contracts/conversations/session-contract";
import type { ReviewThread } from "../models/ReviewThread";
import type { ReviewChatContext } from "../../contracts/reviews/review-chat-context";
import type { Conversation } from "../models/Conversation";
import { ConversationSessionStore } from "./ConversationSessionStore";
import { ConversationHistoryStore } from "./ConversationHistoryStore";
import { SideChatMergeStore } from "./SideChatMergeStore";
import type { SessionOperationCoordinatorStore } from "./SessionOperationCoordinatorStore";

export interface DiscussionSessionStoreProps {
  /** Cake-owned thread metadata from the parent's Discussion catalog. */
  thread: ReviewThread;
  /** The sidecar's live conversation, observed like any other Cake Session. */
  model: Conversation;
  operations: SessionOperationCoordinatorStore;
  modelPresets(): readonly ModelPreset[];
  openModelPresetSettings(): void;
  setResolved(resolved: boolean): Promise<boolean>;
  /** Present only for user-created Project Chat / Cake Chat side chats. */
  parentBusy?(): boolean;
  sendQueuedToSideChat?(sessionId: string, partId: string): Promise<void>;
}

/**
 * One Discussion Session: thread metadata wrapped around the same shared
 * conversation workflow that Project Sessions and Cake Chat use, so a side
 * chat prompts, queues, steers, stops, edits, and configures identically.
 */
export class DiscussionSessionStore extends Store<DiscussionSessionStoreProps> {
  /** Bound only while this thread’s Review workspace is mounted. Read once at send. */
  captureReviewContext?: () => ReviewChatContext;

  get thread() {
    return this.props.thread;
  }

  get threadId() {
    return this.thread.id;
  }

  /** The sidecar Pi Session ID every shared conversation operation addresses. */
  get sessionId() {
    return this.props.model.sessionId;
  }

  get model() {
    return this.props.model;
  }

  get streaming() {
    return this.model.streaming;
  }

  get chatStore() {
    return this.conversationSessionStore.chatStore;
  }

  get configurationStore() {
    return this.conversationSessionStore.configurationStore;
  }

  @child
  get mergeStore(): SideChatMergeStore | undefined {
    if (!this.props.parentBusy) return undefined;
    return createStore(SideChatMergeStore, {
      thread: this.thread,
      parentBusy: this.props.parentBusy,
      sideChat: () => this.chatStore,
    });
  }

  resolve() {
    return this.props.setResolved(true);
  }

  reopen() {
    return this.props.setResolved(false);
  }

  @child
  get history(): ConversationHistoryStore {
    return createStore(ConversationHistoryStore, {
      model: this.model,
    });
  }

  @child
  get conversationSessionStore(): ConversationSessionStore {
    return createStore(ConversationSessionStore, {
      sessionId: this.sessionId,
      model: this.model,
      operations: this.props.operations,
      ensureSessionActive: () => true,
      composer: {
        workingDirectory: () => this.thread.workingDirectory,
        renameSession: async () => {
          throw new Error("Side chats cannot be renamed");
        },
        toolPruneSession: async () => {
          throw new Error("Side chats do not support /toolprune");
        },
        editorText: (entryId) =>
          this.model.tree.find((entry) => entry.piId === entryId)?.editorText,
      },
      composerContext: () =>
        this.thread.anchor.view === "semantic-review" ? this.captureReviewContext?.() : undefined,
      configuration: {},
      chat: {
        sendQueuedToSideChat: this.props.sendQueuedToSideChat,
        ...(isPermanentChatId(this.sessionId)
          ? { contextUsage: true }
          : { estimatedContextUsage: true }),
        history: this.history,
        fallbackError: () => ({
          message: isRetiredSideChat(this.thread) ? this.model.observationError : undefined,
        }),
        commands: () => [],
        placeholder: () =>
          this.thread.anchor.view === "semantic-review"
            ? "Ask about the changes…"
            : "Ask a follow-up…",
        inputLabel: () =>
          this.thread.anchor.view === "semantic-review"
            ? "Ask Review Chat"
            : this.thread.anchor.view === "message" || this.thread.anchor.view === "artifact"
              ? "Reply to selection side chat"
              : this.thread.anchor.view === "session"
                ? "Reply to side chat"
                : "Reply to code chat",
        leadingParts: () => this.anchorParts,
        suggestFiles: (prefix) =>
          this.conversationSessionStore.composerStore.draftStore.suggestFiles(prefix),
      },
      modelPresets: this.props.modelPresets,
      openModelPresetSettings: this.props.openModelPresetSettings,
    });
  }

  /** The selected code or passage the thread discusses, shown as its opening context. */
  private get anchorParts(): UiPart[] {
    const selectedText = this.thread.anchor.selectedText;
    return selectedText
      ? [
          {
            id: `anchor:${this.threadId}`,
            kind: "text",
            role: "user",
            text: selectedText,
            status: "complete",
          },
        ]
      : [];
  }
}
