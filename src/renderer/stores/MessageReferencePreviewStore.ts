import { child, createStore, Store } from "r-state-tree";
import { parseSubagentLink } from "../../contracts/subagents/subagent-reference";
import {
  decodeMessageReadResult,
  messageNavigationTarget,
  messageReference,
  parseSessionLink,
  type MessageReadResult,
} from "../../contracts/conversations/message-reference";
import {
  cakeChatSideChatParentId,
  isCakeChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { isShortLink } from "../../contracts/agent/agent-ids";
import { isWidgetMessageText } from "../../contracts/widgets/widget-message";
import { ClientContext } from "./context/ClientContext";

/** A transient exact-source preview, never added to the Conversation or a window snapshot. */
export class MessageReferencePreviewStore extends Store<{
  reference?: string;
  partId?: string;
  complete?: boolean;
  presentation?: "transcript";
  sharedTodo?: { sessionId: string; scope: string; id: string };
}> {
  expanded = false;

  /** Fullscreen reads independently, preserving inline disclosure and pagination. */
  @child
  get fullscreenReader(): MessageReferencePreviewStore {
    return createStore(MessageReferencePreviewStore, {
      reference: this.props.reference,
      complete: true,
      presentation: this.props.presentation,
      sharedTodo: this.props.sharedTodo,
    });
  }

  /** Fullscreen is an explicit read intent, independent of the inline reader. */
  openFullscreen() {
    void this.fullscreenReader.load();
  }

  toggle() {
    this.expanded = !this.expanded;
    if (this.expanded && !this.page && !this.loading) void this.load();
  }

  async load() {
    const revision = ++this.revision;
    this.loading = true;
    this.error = undefined;
    try {
      const reference = await this.fullLink(this.props.reference!, this.signal);
      if (revision !== this.revision || this.signal.aborted) return false;
      this.reference = reference;
    } catch (error) {
      if (revision === this.revision && !this.signal.aborted) {
        this.error = error instanceof Error ? error.message : String(error);
        this.loading = false;
      }
      return false;
    }
    const target = messageNavigationTarget(this.reference);
    return this.open(target.sessionId, target.messageId);
  }

  /** What the link names, with full IDs. The reader answers with those. */
  private reference: string | undefined;

  private async fullLink(href: string, signal: AbortSignal) {
    return isShortLink(href)
      ? ClientContext.consume(this)!.sessionChats.fullLink({ href }, { signal })
      : href;
  }

  page: MessageReadResult | undefined;
  /** A widget wrote the message, so its Markdown is shown as text here. */
  fromWidget = false;
  loading = false;
  error: string | undefined;
  copyError: string | undefined;
  private revision = 0;

  private async readPage(sessionId: string, entryId: string, offset: number) {
    const reference = this.reference ?? this.props.reference;
    const publicRef = parseSubagentLink(reference ?? "")?.messageId ? reference : undefined;
    const client = ClientContext.consume(this)!;
    const value = this.props.sharedTodo
      ? await client.projectTodos.focusSource(
          {
            ...this.props.sharedTodo,
            ref: reference ?? messageReference(sessionId, entryId),
            offset,
          },
          { signal: this.signal },
        )
      : await client.sessionChats.inspect(
          {
            sessionId,
            kind: "messages-read",
            entryId,
            offset,
            maxChars: 20_000,
            ...(this.props.presentation ? { presentation: this.props.presentation } : null),
            ...(publicRef ? { ref: publicRef } : null),
          },
          { signal: this.signal },
        );
    const page = decodeMessageReadResult(value);
    if (
      page.message.ref !== (publicRef ?? messageReference(sessionId, entryId)) ||
      page.message.sessionId !== sessionId ||
      page.message.entryId !== entryId ||
      page.offset !== offset
    )
      throw new Error("The source reader returned a different message or page");
    return page;
  }

  /** Resolve against the producer, including sources absent from the viewer's catalog. */
  loadWorkspaceImage = async (path: string, signal: AbortSignal) => {
    if (this.props.sharedTodo) throw new Error("Open the original to view its files");
    const sessionId = this.page?.message.sessionId;
    if (!sessionId) throw new Error("No original message is loaded");
    const client = ClientContext.consume(this)!;
    // A Cake Chat (or its side chat) is no Project Session; the backend derives its scratch directory.
    if (isCakeChatSessionId(sessionId) || cakeChatSideChatParentId(sessionId))
      return client.filesystem.readImage({ sessionId }, path, { signal });
    const source = await client.projectSessions.lookup({ sessionId }, { signal });
    signal.throwIfAborted();
    return client.filesystem.readImage(
      { sessionId, workspacePath: source.workingDirectory, projectPath: source.projectPath },
      path,
      { signal },
    );
  };

  loadAttachmentImage = async (reference: string, signal: AbortSignal) => {
    if (this.props.sharedTodo) throw new Error("Open the original to view its attachments");
    const target = parseSessionLink(await this.fullLink(reference, signal));
    const sessionId = this.page?.message.sessionId;
    if (!sessionId || target?.sessionId !== sessionId || !target.attachmentId)
      throw new Error("Image attachment must belong to the original session");
    const content = await ClientContext.consume(this)!.sessionChats.readAttachment(
      { sessionId, reference: target.attachmentId },
      { signal },
    );
    if (content.kind !== "image") throw new Error("Attachment is not a supported image");
    return content;
  };

  /** Read the complete original without moving the reader's current page. */
  async textForCopy() {
    this.copyError = undefined;
    const current = this.page;
    if (!current) throw new Error("No original message is loaded");
    return this.readCompleteText(current);
  }

  private async readCompleteText(current: MessageReadResult) {
    const { sessionId, entryId } = current.message;
    let page =
      current.offset === 0 && !this.props.sharedTodo
        ? current
        : await this.readPage(sessionId, entryId, 0);
    const chunks = [page.text];
    while (page.nextOffset !== null) {
      if (page.nextOffset <= page.offset)
        throw new Error("The source reader returned an invalid next page");
      page = await this.readPage(sessionId, entryId, page.nextOffset);
      chunks.push(page.text);
    }
    this.signal.throwIfAborted();
    return chunks.join("");
  }

  showCopyError(error: unknown) {
    this.copyError = `Could not copy original message: ${error instanceof Error ? error.message : String(error)}`;
  }

  async open(sessionId: string, entryId: string, offset = 0) {
    const revision = ++this.revision;
    this.loading = true;
    this.error = undefined;
    this.copyError = undefined;
    try {
      const page = await this.readPage(sessionId, entryId, offset);
      if (revision !== this.revision || this.signal.aborted) return false;
      const completePage = this.props.complete
        ? { ...page, text: await this.readCompleteText(page), nextOffset: null }
        : page;
      if (revision !== this.revision || this.signal.aborted) return false;
      this.page = completePage;
      // A later page has no beginning. The reader always starts with the first.
      if (page.offset === 0)
        this.fromWidget = page.message.role === "user" && isWidgetMessageText(page.text);
      return true;
    } catch (error) {
      if (revision === this.revision && !this.signal.aborted)
        this.error = error instanceof Error ? error.message : String(error);
      return false;
    } finally {
      if (revision === this.revision && !this.signal.aborted) this.loading = false;
    }
  }

  next() {
    const page = this.page;
    if (!page || page.nextOffset === null || this.loading) return;
    void this.open(page.message.sessionId, page.message.entryId, page.nextOffset);
  }

  previous() {
    const page = this.page;
    if (!page || page.offset === 0 || this.loading) return;
    void this.open(page.message.sessionId, page.message.entryId, Math.max(0, page.offset - 20_000));
  }

  close() {
    this.revision++;
    this.page = undefined;
    this.loading = false;
    this.error = undefined;
    this.copyError = undefined;
  }
}
