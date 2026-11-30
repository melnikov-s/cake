import { Store } from "r-state-tree";
import { describeError } from "../lib/error-details";
import { ToastContext } from "./context/ToastContext";
import type { ArtifactMenuStore } from "./ArtifactMenuStore";
import type { ThinkingLevel } from "../../contracts/conversations/session-contract";
import type { SideChatMergeStore } from "./SideChatMergeStore";
import type { ChatStore } from "./ChatStore";
import type { ConversationNavigationTarget } from "../lib/conversation-navigation-tree";
import type { SessionChangesStore } from "./SessionChangesStore";

/** The fixed configuration a side chat's agent runs on; the panel cannot change it. */
export interface SideChatModel {
  readonly provider: string;
  readonly modelId: string;
  readonly thinkingLevel: ThinkingLevel;
  readonly fastMode: boolean;
}

interface SidePanelTarget {
  readonly key: string;
  readonly title: string;
  readonly currentTitle?: () => string;
  /** Public identity of the actual focused conversation; never a worker's private Pi ID. */
  readonly navigationTarget?: ConversationNavigationTarget;
  readonly eyebrow?: () => string;
  readonly model?: () => SideChatModel | undefined;
  readonly merge?: SideChatMergeStore;
  readonly resolve?: () => Promise<boolean>;
}

export type SideChatTarget = SidePanelTarget &
  (
    | {
        readonly chatStore: ChatStore;
        /** Nested discussions show their immediate origin instead of the workspace's primary chat. */
        readonly parentChatStore?: ChatStore;
        /**
         * Whether the Stores that own these chats still hold them. The panel only references
         * them; their owners dispose them when a worker or thread leaves their collection.
         * Read through the owner's live collection so the panel hides a retired chat before
         * any of its readers render again.
         */
        readonly owned: () => boolean;
        readonly artifact?: never;
        readonly changes?: never;
        readonly pending?: never;
      }
    | {
        readonly chatStore?: never;
        readonly artifact: ArtifactMenuStore;
        readonly changes?: never;
        readonly pending?: never;
      }
    | {
        readonly chatStore?: never;
        readonly artifact?: never;
        readonly changes: SessionChangesStore;
        readonly pending?: never;
      }
    | {
        readonly chatStore?: never;
        readonly artifact?: never;
        readonly changes?: never;
        readonly pending: { message(): string; retry?(): void };
      }
  );

export interface SideChatTab {
  readonly id: string;
  readonly title: string;
}

export interface SideChatTabNavigation {
  entries(): readonly SideChatTab[];
  select(threadId: string): void;
}

export interface SideChatStoreProps {
  sessionId?: string;
  tabs?: SideChatTabNavigation;
  onClose?(): void;
}

/** Owns one session’s transient accessory selection and shared secondary-pane width. */
export class SideChatStore extends Store<SideChatStoreProps> {
  private opened: SideChatTarget | undefined;

  /** The open target, or nothing once its chat's owner has retired (disposed) that chat. */
  get target(): SideChatTarget | undefined {
    const target = this.opened;
    return target?.chatStore && !target.owned() ? undefined : target;
  }
  private primaryChatVisibility: (() => boolean) | undefined;

  /** Query the mounted layout, not stale geometry from before a hidden companion was revealed. */
  get primaryChatVisible() {
    return this.primaryChatVisibility?.() ?? false;
  }

  registerPrimaryChatVisibility(isVisible: () => boolean) {
    this.primaryChatVisibility = isVisible;
    return () => {
      this.primaryChatVisibility = undefined;
    };
  }
  width = 416;
  resolving = false;
  private releaseTranscript: (() => void) | undefined;

  constructor(props: SideChatStore["props"]) {
    super(props);
    this.effect(() => () => this.releaseTranscript?.());
    // Forget a retired chat, so it cannot reappear or keep its transcript demand.
    this.effect(() => {
      if (this.opened && !this.target) this.forget();
    });
  }

  /** Direct siblings of the selected chat; artifacts, drafts and private workers are not tabs. */
  get tabs(): readonly SideChatTab[] {
    const target = this.target;
    const navigation = target?.navigationTarget;
    if (
      !target ||
      navigation?.kind !== "side-chat" ||
      navigation.parentSessionId !== this.props.sessionId
    )
      return [];
    const entries = this.props.tabs?.entries() ?? [];
    // An explicitly merged/archived chat can remain open for inspection.
    return entries.some((entry) => entry.id === navigation.threadId)
      ? entries
      : [...entries, { id: navigation.threadId, title: target.currentTitle?.() ?? target.title }];
  }

  selectTab(threadId: string) {
    const navigation = this.target?.navigationTarget;
    if (navigation?.kind !== "side-chat" || navigation.threadId === threadId) return;
    if (this.tabs.some((entry) => entry.id === threadId)) this.props.tabs?.select(threadId);
  }

  open(target: SideChatTarget) {
    // Acquire the replacement first: changing tabs/hosts must not drop a shared reader.
    const release = target.chatStore?.retainTranscript();
    const releaseParent = target.chatStore ? target.parentChatStore?.retainTranscript() : undefined;
    this.releaseTranscript?.();
    this.releaseTranscript = () => {
      release?.();
      releaseParent?.();
    };
    this.opened = target;
  }

  async closeAndResolve() {
    const target = this.target;
    if (!target?.resolve || this.resolving || target.merge?.pending) return;
    this.resolving = true;
    try {
      const resolved = await target.resolve();
      if (this.signal.aborted || this.target !== target) return;
      if (resolved) this.closeRemovedTab();
      else this.reportResolutionFailure("Try again.");
    } catch (error) {
      if (!this.signal.aborted && this.target === target)
        this.reportResolutionFailure(describeError(error).message);
    } finally {
      this.resolving = false;
    }
  }

  /** A one-off action failure: the side chat stays open for a retry. */
  private reportResolutionFailure(message: string) {
    ToastContext.consume(this)?.show({
      tone: "error",
      title: "Could not resolve side chat",
      message,
      coalesceKey: "side-chat-resolution",
    });
  }

  /** A successful merge/resolve removes this tab, not the whole accessory pane. */
  closeRemovedTab() {
    const navigation = this.target?.navigationTarget;
    if (navigation?.kind === "side-chat") {
      const next = this.tabs.find((tab) => tab.id !== navigation.threadId);
      if (next) {
        this.props.tabs?.select(next.id);
        return;
      }
    }
    this.close();
  }

  close() {
    this.forget();
    this.props.onClose?.();
  }

  private forget() {
    this.opened = undefined;
    this.releaseTranscript?.();
    this.releaseTranscript = undefined;
  }

  setWidth(width: number) {
    this.width = Math.max(320, width);
  }
}
