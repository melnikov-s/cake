import { Store, computed, observable } from "r-state-tree";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { sessionNotificationEntries } from "../../contracts/cake-chats/session-digest-reminder";
import { taskDiscussionPartId } from "../../contracts/cake-chats/cake-chat-identity";
import { isIncomingRequest, partKey, type BackgroundWork } from "../../utils/agent-activity";

export interface UserMessagePresentationCapabilities {
  setMarkdown(entryId: string, renderAsMarkdown: boolean): Promise<void>;
}

export interface TranscriptInteractionStoreProps {
  parts(): UiPart[];
  loading(): boolean;
  userMessagePresentation?: UserMessagePresentationCapabilities;
  /** Only a row of background work shows this part. */
  inBackground?(partId: string): boolean;
  /** Opens the background work that has this part, if it is only there. */
  openBackgroundWork?(partId: string): void;
}

/**
 * The message a transcript pane has selected. Navigation selects a linked message
 * of any kind; keyboard selection walks replies and incoming messages, skipping what
 * the user sent. Each new selection gets a fresh revision so the transcript reveals it
 * exactly once.
 */
export interface MessageSelection {
  messageId: string;
  /** Kind-qualified presentation identity that survives a streamed part settling under a new id. */
  renderKey?: string;
  origin: "navigation" | "keyboard";
  revision: number;
}

/** Incoming messages also carry the user role; only these fields tell them from the user's own. */
function isIncomingMessage(part: Extract<UiPart, { kind: "text" }>) {
  return Boolean(
    part.crossSession ||
    part.subagentReport ||
    part.agentSource ||
    part.sender?.isCurrentUser === false,
  );
}

/**
 * Keyboard stops: assistant replies, worker reports, messages from other sessions, agents
 * or people, and session result notifications. Everything the user sent is skipped (text,
 * attachment-only messages, skills), as are nested source previews and activity.
 */
function isSelectableMessage(part: UiPart) {
  if (part.kind === "text")
    return isIncomingMessage(part) || (part.role === "assistant" && Boolean(part.text));
  // Session result notifications are conversational; ordinary injected context is not.
  return part.kind === "context" && sessionNotificationEntries(part.text).length > 0;
}

function messageRenderKey(part: UiPart | undefined) {
  // A skill and its accompanying user text share an input renderKey but are distinct rows.
  return (part?.kind === "text" || part?.kind === "skill") && part.renderKey
    ? `${part.kind}:${part.renderKey}`
    : undefined;
}

export type TranscriptScrollPosition =
  | { kind: "top" }
  | { kind: "bottom" }
  | { kind: "message"; messageId: string; offset: number };

/** Owns transcript restoration, message selection, disclosure, and message presentation edits. */
export class TranscriptInteractionStore extends Store<TranscriptInteractionStoreProps> {
  readonly updatingUserMessagePresentation = observable(new Set<string>());
  private readonly requestedUserMessagePresentation = observable(
    new Map<string, { requested: boolean; projectedAtRequest: boolean }>(),
  );
  loadingStartedAt: number | undefined;
  transcriptScrollPosition: TranscriptScrollPosition | undefined;
  messageSelection: MessageSelection | undefined;
  private readonly collapsedImages = observable(new Set<string>());
  /** Incoming messages the reader opened or closed. Kept here because virtualized rows unmount. */
  private readonly toggledIncoming = observable(new Set<string>());

  /** Everything in the background work that the reader opened. Its row can grow at both ends. */
  private readonly openedWork = observable(new Set<string>());
  /** To-do focus shows every matching message in the transcript itself. */
  private fullTranscripts = 0;
  private placingLists = 0;

  get placingMessages() {
    return this.placingLists > 0;
  }

  beginPlacement() {
    this.placingLists++;
    return () => {
      this.placingLists--;
    };
  }

  /** Reports start collapsed. What this chat was asked to do starts open. */
  incomingDisclosure(part: Extract<UiPart, { kind: "text" }>) {
    return this.disclosure(
      partKey(part),
      !this.props.inBackground?.(part.id) && isIncomingRequest(part),
    );
  }

  disclosure(key: string, startsOpen = false) {
    return {
      open: this.toggledIncoming.has(key) !== startsOpen,
      onToggle: () => {
        if (!this.toggledIncoming.delete(key)) this.toggledIncoming.add(key);
      },
    };
  }

  workOpen({ parts }: BackgroundWork) {
    return this.openedWork.size > 0 && parts.some((part) => this.openedWork.has(partKey(part)));
  }

  openWork({ parts }: BackgroundWork, message?: Extract<UiPart, { kind: "text" }>) {
    for (const part of parts) this.openedWork.add(partKey(part));
    if (message) this.toggledIncoming.add(partKey(message));
  }

  toggleWork(work: BackgroundWork) {
    if (this.workOpen(work)) for (const part of work.parts) this.openedWork.delete(partKey(part));
    else this.openWork(work);
  }

  /** The transcript shows all parts by themselves, until the returned function is called. */
  retainFullTranscript() {
    this.fullTranscripts++;
    return () => {
      this.fullTranscripts--;
    };
  }

  private isSelectable(part: UiPart) {
    return (
      isSelectableMessage(part) && (this.fullTranscripts > 0 || !this.props.inBackground?.(part.id))
    );
  }

  imageExpanded(partId: string) {
    return !this.collapsedImages.has(partId);
  }

  toggleImage(partId: string) {
    if (this.collapsedImages.has(partId)) this.collapsedImages.delete(partId);
    else this.collapsedImages.add(partId);
  }

  userMessagePresentationError: string | undefined;
  /** Counts the reader's own sends. */
  sentMessageRevision = 0;
  /**
   * Counts the reader's requests for the newest content: the jump-to-bottom
   * control or arrowing past the newest message. Composer Enter is separate.
   */
  bottomRequestRevision = 0;
  /** Counts accepted submissions carrying keyboard provenance, never generic sends. */
  composerEnterRequestRevision = 0;
  private messageSelectionRevision = 0;
  /** Explicit chat handoff navigation; late receipts cannot revive a superseded request. */
  resultReveal:
    | {
        revision: number;
        position?: "bottom";
        source?: "incoming" | "history";
        partIds?: readonly string[];
        responseTurnId?: string;
        messageId?: string;
        renderKey?: string;
      }
    | undefined;
  private resultRevealRevision = 0;

  beginResultReveal(position?: "bottom") {
    this.clearMessageSelection();
    const revision = ++this.resultRevealRevision;
    this.resultReveal = { revision, ...(position ? { position } : null) };
    return revision;
  }

  completeResultReveal(
    revision: number,
    partIds: readonly string[],
    responseTurnId?: string,
    source: "incoming" | "history" = "incoming",
  ) {
    if (this.resultReveal?.revision !== revision) return;
    this.resultReveal =
      partIds.length || responseTurnId
        ? { ...this.resultReveal, source, partIds, responseTurnId }
        : undefined;
  }

  @computed
  get resultMessage() {
    const reveal = this.resultReveal;
    if (!reveal) return undefined;
    const parts = this.props.parts();
    if (reveal.position === "bottom" && reveal.responseTurnId) {
      const id = taskDiscussionPartId(reveal.responseTurnId);
      const discussion = parts.find((part) => part.id === id);
      if (discussion) return discussion;
    }
    if (reveal.partIds?.length) return parts.find((part) => part.id === reveal.partIds?.[0]);
    if (reveal.messageId)
      return parts.find(
        (part) =>
          part.id === reveal.messageId ||
          (part.kind === "text" &&
            part.renderKey === reveal.renderKey &&
            reveal.renderKey !== undefined),
      );
    const turnId = reveal.responseTurnId;
    return turnId
      ? parts.find(
          (part) =>
            part.kind === "text" &&
            part.role === "assistant" &&
            Boolean(part.text.trim()) &&
            part.responseToTurnIds?.includes(turnId),
        )
      : undefined;
  }

  bindResultMessage(revision: number, part: UiPart) {
    const reveal = this.resultReveal;
    if (!reveal || reveal.revision !== revision || reveal.messageId) return;
    // Once seen, this exact result may legitimately move into persisted history.
    this.resultReveal = {
      ...reveal,
      source: "history",
      messageId: part.id,
      renderKey: part.kind === "text" ? part.renderKey : undefined,
    };
  }

  cancelResultReveal(revision = this.resultReveal?.revision) {
    if (this.resultReveal?.revision === revision) this.resultReveal = undefined;
  }

  constructor(props: TranscriptInteractionStore["props"]) {
    super(props);
    this.loadingStartedAt = this.props.loading() ? Date.now() : undefined;
    this.reaction(
      () => this.props.loading(),
      (loading) => {
        this.loadingStartedAt = loading ? Date.now() : undefined;
      },
    );
    this.reaction(
      () => {
        const requested = [...this.requestedUserMessagePresentation];
        return {
          requested,
          actual:
            requested.length === 0
              ? []
              : this.props
                  .parts()
                  .flatMap((part) =>
                    part.kind === "text" && part.role === "user" && part.entryId
                      ? [[part.entryId, part.renderAs === "markdown"] as const]
                      : [],
                  ),
        };
      },
      ({ requested, actual }) => {
        const actualByEntryId = new Map(actual);
        for (const [entryId, presentation] of requested) {
          const projected = actualByEntryId.get(entryId);
          if (projected === presentation.requested && projected !== presentation.projectedAtRequest)
            this.requestedUserMessagePresentation.delete(entryId);
        }
      },
    );
  }

  get canToggleUserMessageMarkdown() {
    return Boolean(this.props.userMessagePresentation);
  }

  userMessageRendersAsMarkdown(entryId: string, projectedRenderAsMarkdown: boolean) {
    return (
      this.requestedUserMessagePresentation.get(entryId)?.requested ?? projectedRenderAsMarkdown
    );
  }

  async setUserMessageMarkdown(entryId: string, renderAsMarkdown: boolean) {
    const capability = this.props.userMessagePresentation;
    if (!capability || this.updatingUserMessagePresentation.has(entryId)) return;
    const projectedRenderAsMarkdown = this.props
      .parts()
      .some(
        (part) =>
          part.kind === "text" &&
          part.role === "user" &&
          part.entryId === entryId &&
          part.renderAs === "markdown",
      );
    this.requestedUserMessagePresentation.set(entryId, {
      requested: renderAsMarkdown,
      projectedAtRequest: projectedRenderAsMarkdown,
    });
    this.updatingUserMessagePresentation.add(entryId);
    this.userMessagePresentationError = undefined;
    try {
      await capability.setMarkdown(entryId, renderAsMarkdown);
    } catch (error) {
      this.requestedUserMessagePresentation.delete(entryId);
      if (!this.signal.aborted)
        this.userMessagePresentationError = error instanceof Error ? error.message : String(error);
    } finally {
      this.updatingUserMessagePresentation.delete(entryId);
    }
  }

  setTranscriptScrollPosition(position: TranscriptScrollPosition | undefined) {
    this.transcriptScrollPosition = position;
  }

  /** The reader sent a message from the composer (typed or voice conversation mode). */
  noteSentMessage() {
    this.sentMessageRevision++;
    // A send supersedes pending attention navigation, not the reader's position or selection.
    this.cancelResultReveal();
  }

  /** Accepted user input carrying the actual composer's keyboard Enter provenance. */
  acceptComposerEnterSubmission() {
    this.cancelResultReveal();
    this.clearMessageSelection();
    this.composerEnterRequestRevision++;
    this.transcriptScrollPosition = { kind: "bottom" };
  }

  /** The reader asked for the newest content; the transcript follows it again. */
  returnToBottom() {
    this.cancelResultReveal();
    this.clearMessageSelection();
    this.bottomRequestRevision++;
    // A transcript mounted later opens at the bottom too.
    this.transcriptScrollPosition = { kind: "bottom" };
  }

  /** Selects and reveals a linked message, superseding any saved scroll anchor. */
  navigateToMessage(messageId: string) {
    if (!this.fullTranscripts) this.props.openBackgroundWork?.(messageId);
    this.cancelResultReveal();
    this.transcriptScrollPosition = undefined;
    this.selectMessage(messageId, "navigation");
  }

  /** The selected message's current part id, or undefined when it left the transcript. */
  @computed
  get selectedMessageId() {
    return this.selectedMessageIndex === undefined
      ? undefined
      : this.props.parts()[this.selectedMessageIndex]?.id;
  }

  /**
   * Selects the nearest stop before the current selection, or the newest one when
   * nothing is selected. Returns false when there is no message to select; with no
   * stop before it, the selection stays and is revealed again.
   */
  selectPreviousMessage() {
    const parts = this.props.parts();
    const before = this.selectedMessageIndex ?? parts.length;
    const target =
      parts.findLast((part, index) => index < before && this.isSelectable(part)) ??
      (this.selectedMessageIndex === undefined ? undefined : parts[this.selectedMessageIndex]);
    if (!target) return false;
    this.selectMessage(target.id, "keyboard");
    return true;
  }

  /**
   * Moves to the nearest stop after the current selection. Moving past the newest one
   * clears the selection. Returns false when nothing was selected.
   */
  selectNextMessage() {
    const selected = this.selectedMessageIndex;
    if (selected === undefined) return false;
    const target = this.props
      .parts()
      .find((part, index) => index > selected && this.isSelectable(part));
    if (target) this.selectMessage(target.id, "keyboard");
    else this.clearMessageSelection();
    return true;
  }

  clearMessageSelection() {
    this.messageSelection = undefined;
  }

  @computed
  private get selectedMessageIndex() {
    const selection = this.messageSelection;
    if (!selection) return undefined;
    const parts = this.props.parts();
    let index = parts.findIndex((part) => part.id === selection.messageId);
    if (index < 0 && selection.renderKey)
      index = parts.findIndex((part) => messageRenderKey(part) === selection.renderKey);
    return index < 0 ? undefined : index;
  }

  private selectMessage(messageId: string, origin: MessageSelection["origin"]) {
    this.cancelResultReveal();
    const part = this.props.parts().find((candidate) => candidate.id === messageId);
    this.messageSelection = {
      messageId,
      renderKey: messageRenderKey(part),
      origin,
      revision: ++this.messageSelectionRevision,
    };
  }

  @computed
  get error() {
    return this.userMessagePresentationError
      ? {
          message: this.userMessagePresentationError,
          title: "Could not change message formatting",
        }
      : undefined;
  }
}
