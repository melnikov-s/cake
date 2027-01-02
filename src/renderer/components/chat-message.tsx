import {
  Component,
  createContext,
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type MouseEventHandler,
  type ReactNode,
  type RefObject,
} from "react";
import { Block, type BlockProps } from "streamdown";
import { observer } from "r-state-tree/react";
import { MessageReferenceText } from "./message-reference-text";
import { splitComposerReferences } from "../../contracts/conversations/composer-references";
import { isStandaloneDiagram, Markdown } from "@/components/ai-elements/markdown";
import { cakeHotkeyEventName } from "@/lib/hotkeys";
import { cn } from "@/lib/utils";
import { rangeAtOffsets, useMessageHighlights } from "@/lib/message-highlights";
import { Message, MessageContent, MessageLabel } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { FullscreenMessage } from "@/components/fullscreen-message";
import { SessionMessage } from "@/components/session-message";
import { MessageAnswerButtons } from "./message-answer-buttons";
import { ReportMessageBody } from "./report-message-body";
import { IconButton } from "@/components/ui/icon-button";
import {
  ChatIcon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  ForkIcon,
  ReplyIcon,
  TreeIcon,
} from "@/components/ui/icons";
import { AnnotationItemPopover } from "./annotation-item-popover";
import type { ArtifactRecord } from "../../contracts/artifacts/artifact-contract";
import type { SourceLocation } from "../../contracts/editor/source-location";
import type { UiPart } from "../../contracts/conversations/session-contract";
import type { LinkedFileOrigin } from "./inline-artifact-context";
import type { ChatStore } from "../stores/ChatStore";
import type { InlineWidgetStore } from "../stores/InlineWidgetStore";
import type { InterviewStore } from "../stores/InterviewStore";
import type { InlineArtifactPreviewStore } from "../stores/InlineArtifactPreviewStore";
import type { MessageCommentsStore, MessageSelectionAnchor } from "../stores/MessageCommentsStore";
import type { SubagentActivityStore } from "../stores/SubagentActivityStore";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";
import type { SideChatTarget } from "../stores/SideChatStore";
import type { MessageCommentAnchorRect } from "./message-comment-anchor";
import { describeScheduledOrigin } from "../../utils/scheduled-message-time";
import { SubagentReportAssignment } from "./subagent-report-assignment";
import { subagentTaskTitle } from "../../contracts/subagents/subagent-presentation";
import { parseSubagentLink } from "../../contracts/subagents/subagent-reference";
import {
  subagentBlockedBadge,
  subagentReportBadge,
  subagentReportFindings,
  subagentReportHeading,
} from "../lib/subagent-report-presentation";
import { senderLabels } from "../../contracts/conversations/message-sender";
import { crossSessionPresentation } from "../lib/cross-session-presentation";
import type { MessageReferencePreviewStore } from "../stores/MessageReferencePreviewStore";
import type { ResultTodoLink } from "./result-todo-done";
import { readAnswerTags } from "../../utils/message-answers";
import { resultTodoOrigin } from "../../utils/result-todo-origin";
import { canFullscreenText } from "../lib/text-fullscreen";
import { describedTooltip } from "./ui/tooltip";

export function chatWorkIsActive(
  parts: readonly UiPart[],
  streaming: boolean,
  submitting: boolean,
  waitingForUser = false,
) {
  if (waitingForUser) return false;
  if (streaming) return true;
  if (!submitting) return false;
  // Direct !/!! commands stream their own result surface and never start a
  // model turn, so do not add the generic assistant loading indicator.
  if (parts.at(-1)?.kind === "command") return false;
  // Injected context pills follow the input but are not evidence of assistant work.
  const dialogueAndActivity = parts.filter((part) => part.kind !== "context");
  const latestUserIndex = dialogueAndActivity.findLastIndex(
    (part) =>
      (part.kind === "text" && part.role === "user") ||
      part.kind === "skill" ||
      part.kind === "annotation" ||
      (part.kind === "attachment" && part.attachmentKind === "image"),
  );
  return latestUserIndex < 0 || latestUserIndex === dialogueAndActivity.length - 1;
}

export const ChatTextMessage = forwardRef<
  HTMLElement,
  {
    part: Extract<UiPart, { kind: "text" }>;
    contentRef?: RefObject<HTMLDivElement | null>;
    children?: ReactNode;
    messageActions?: ReactNode;
    /** Takes the place of the rendered text in the message's bubble. */
    body?: ReactNode;
    /** Submitted attachments and annotations, between the human header and body. */
    beforeContent?: ReactNode;
    onReply?(entryId: string): void;
    fullscreen?: ComponentProps<typeof Message>["fullscreen"];
    onMouseEnter?: MouseEventHandler<HTMLElement>;
    onMouseLeave?: MouseEventHandler<HTMLElement>;
    onOpenSourceLocation?(location: SourceLocation): void;
    plainText?: boolean;
    omitArtifactEmbeds?: readonly string[];
    /** What to call the sender, when it is someone other than the user. */
    senderLabel?: string;
    /** Returns a message that is still on this device to the composer. */
    onTakeBack?(): void;
    /** Exact originals that carry the content of an incoming receipt. */
    sources?: readonly MessageReferencePreviewStore[];
    reportSource?: { href?: string };
    /** Reader-owned disclosure of an incoming message, kept outside its virtualized row. */
    disclosure?: { open: boolean; onToggle(): void };
    /** Retained assignment for a worker progress message. */
    workerTask?: string;
    /** To-dos tracking an incoming message, with navigation to explicit human actions. */
    todo?: ResultTodoLink;
  }
>(function ChatTextMessage(
  {
    part,
    contentRef,
    children,
    messageActions,
    body,
    beforeContent,
    onReply,
    fullscreen,
    onMouseEnter,
    onMouseLeave,
    onOpenSourceLocation,
    omitArtifactEmbeds,
    plainText,
    senderLabel,
    onTakeBack,
    sources = [],
    reportSource,
    disclosure,
    workerTask,
    todo,
  },
  ref,
) {
  // Incoming agent messages can carry the user transport role, but ordinary
  // user-authored prompts must never offer a reply action.
  const agentMessage =
    part.role === "assistant" || part.crossSession || part.subagentReport || part.agentSource;
  const replyAction =
    agentMessage && onReply && part.entryId && part.status !== "streaming" ? (
      <IconButton
        tooltip="Reply to message"
        ariaLabel="Reply to message"
        onClick={() => onReply(part.entryId!)}
      >
        <ReplyIcon />
      </IconButton>
    ) : undefined;
  const actions =
    messageActions || replyAction ? (
      <>
        {messageActions}
        {replyAction}
      </>
    ) : undefined;
  const report = part.subagentReport;
  const crossSession = useMemo(
    () => (part.crossSession ? crossSessionPresentation(part.text, part.crossSession) : undefined),
    [part.text, part.crossSession],
  );
  const text = report
    ? subagentReportFindings(part.text, report)
    : (crossSession?.body ?? part.text);
  const agentSource = part.agentSource;
  const worker = agentSource && parseSubagentLink(agentSource.href);
  // Older progress messages recorded only a generated ID label, not an assignment.
  const recordedTask =
    worker && agentSource?.title !== `Worker ${worker.handleId.slice(0, 8)}`
      ? agentSource?.title
      : undefined;
  const workerTitle = worker ? subagentTaskTitle(workerTask ?? recordedTask) : undefined;
  const assistant = part.role === "assistant";
  /** The name of a user message's writer, if the integration says it is not the user. */
  const colleague =
    part.sender && !part.sender.isCurrentUser
      ? (senderLabel ?? senderLabels([part.sender])(part.sender))
      : undefined;
  const scheduled = part.scheduled ? describeScheduledOrigin(part.scheduled) : undefined;
  const processing = part.deliveryState === "processing";
  const userLabel = scheduled
    ? `You, ${scheduled.summary}`
    : processing
      ? "You, processing"
      : part.deliveryState === "sending"
        ? "You, sending"
        : part.deliveryState === "waiting"
          ? "Waiting to send"
          : part.deliveryState === "taking-back"
            ? "Cancelling, unless it already arrived"
            : "You";
  if (!agentMessage && !text.trim() && !beforeContent) return null;
  const BodyMarkdown = report || part.crossSession || agentSource ? ReportMessageBody : Markdown;
  const content = (agentMessage ? text : text.trim()) ? (
    <MessageContent
      ref={contentRef}
      className={cn(
        report || part.crossSession || agentSource
          ? "rounded-none border-0 bg-transparent p-0 shadow-none"
          : assistant
            ? "rounded-none border-0 bg-transparent px-0.5 py-0.5 text-foreground shadow-none"
            : cn(
                "rounded-[16px] border-0 px-4 py-2.5 text-[0.9375rem] leading-[1.55] phone:text-sm phone:leading-normal shadow-[inset_0_1px_0_var(--surface-rim)]",
                colleague
                  ? "rounded-bl-[5px] bg-muted text-foreground"
                  : "rounded-br-[5px] bg-user-message text-user-message-foreground",
              ),
        !body &&
          (plainText ||
            (!assistant &&
              !report &&
              !part.crossSession &&
              !agentSource &&
              part.renderAs !== "markdown")) &&
          "whitespace-pre-wrap break-words",
      )}
    >
      {body ? (
        body
      ) : plainText ? (
        text
      ) : !assistant &&
        !report &&
        !part.crossSession &&
        !agentSource &&
        part.renderAs !== "markdown" &&
        splitComposerReferences(text).some((part) => part.model || part.sessionId) ? (
        <MessageReferenceText text={text} />
      ) : assistant ||
        report ||
        part.crossSession ||
        agentSource ||
        part.renderAs === "markdown" ? (
        <SelectionRoot value={contentRef}>
          <BodyMarkdown
            BlockComponent={MessageBlock}
            renderModelReferences={!assistant}
            streaming={part.status === "streaming"}
            normalizeLatexDelimiters={part.status !== "streaming"}
            onOpenSourceLocation={onOpenSourceLocation}
            omitArtifactEmbeds={omitArtifactEmbeds}
            className="has-[[data-slot=artifact-disclosure]]:[&>:not([data-slot=artifact-disclosure])]:mx-auto has-[[data-slot=artifact-disclosure]]:[&>:not([data-slot=artifact-disclosure])]:max-w-[45.375rem]"
          >
            {text}
          </BodyMarkdown>
        </SelectionRoot>
      ) : (
        text
      )}
    </MessageContent>
  ) : null;
  return (
    <Message
      ref={ref}
      data-slot={report ? "subagent-report" : "message"}
      aria-label={report ? subagentReportHeading(report) : undefined}
      aria-busy={processing || undefined}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      // A session message owns its action bar, including its own fullscreen reader.
      actions={!part.crossSession && !report && !agentSource ? actions : undefined}
      actionsAlign={agentMessage || colleague ? "start" : "end"}
      fullscreen={!part.crossSession && !report && !agentSource ? fullscreen : undefined}
      className={cn(
        assistant || report || part.crossSession || agentSource
          ? "mr-auto w-full"
          : cn(colleague ? "mr-auto" : "ml-auto", "w-fit max-w-[min(85%,40rem)]"),
        processing && "opacity-50",
      )}
    >
      {colleague && (
        <MessageLabel className="truncate" data-tooltip={colleague}>
          {colleague}
        </MessageLabel>
      )}
      {!assistant &&
        !colleague &&
        !report &&
        !part.crossSession &&
        !agentSource &&
        (scheduled ? (
          <MessageLabel
            className="flex items-center justify-end gap-1"
            {...describedTooltip(scheduled.detail)}
          >
            <ClockIcon />
            <span>{userLabel}</span>
          </MessageLabel>
        ) : (
          <MessageLabel
            className={cn(
              userLabel === "You" ? "sr-only" : "flex items-center justify-end gap-1 text-right",
            )}
          >
            {part.deliveryState === "waiting" && <ClockIcon />}
            <span>{userLabel}</span>
            {part.deliveryState === "waiting" && onTakeBack && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-1.5 font-normal"
                onClick={onTakeBack}
              >
                Take back
              </Button>
            )}
          </MessageLabel>
        ))}
      {beforeContent}
      {part.crossSession || report || agentSource ? (
        <SessionMessage
          source={agentSource ?? part.crossSession?.sender ?? reportSource}
          title={report ? subagentTaskTitle(report.task) : workerTitle}
          relation={crossSession?.relation}
          badges={
            report
              ? [subagentReportBadge(report)]
              : agentSource?.blocked
                ? [subagentBlockedBadge]
                : crossSession?.badges
          }
          preview={text}
          open={disclosure?.open}
          onToggle={disclosure?.onToggle}
          sources={content ? undefined : sources}
          originals={content ? sources : undefined}
          todo={todo}
          messageActions={messageActions}
          replyAction={replyAction}
        >
          {report && <SubagentReportAssignment key={part.id} report={report} />}
          {content}
          {crossSession?.sourceResponse && !sources.length && (
            <p className="text-sm text-muted-foreground">
              Original response unavailable: no exact source reference was recorded. Use the session
              link to inspect its history; no original has been recovered.
            </p>
          )}
        </SessionMessage>
      ) : (
        content
      )}
      {children}
    </Message>
  );
});

const SelectionRoot = createContext<RefObject<HTMLElement | null> | undefined>(undefined);

// Streamdown commits blocks in its own transition, after the message render. Read the
// actual range immediately before that DOM mutation, even mid-drag. A selectionchange
// cache could instead resurrect a selection the user just cleared or replaced.
class MessageBlock extends Component<BlockProps, Record<string, never>> {
  static contextType = SelectionRoot;
  declare context: React.ContextType<typeof SelectionRoot>;

  getSnapshotBeforeUpdate() {
    // All blocks commit together. Read once per message, not once per paragraph.
    if (this.props.index !== 0) return null;
    const root = this.context?.current;
    if (!root) return null;
    const selection = window.getSelection();
    if (!selection?.rangeCount || (selection.isCollapsed && !root.matches(":active"))) return null;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
    const start = textOffset(root, range.startContainer, range.startOffset);
    const quote = range.toString();
    const backwards =
      selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
    return { root, start, quote, backwards, range };
  }

  componentDidUpdate(
    _previous: BlockProps,
    _state: Readonly<Record<string, never>>,
    snapshot: ReturnType<MessageBlock["getSnapshotBeforeUpdate"]>,
  ) {
    if (!snapshot) return;
    const { root, start, quote, backwards, range } = snapshot;
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.getRangeAt(0) !== range) return;
    // Between pointerdown and the first movement only the starting caret exists.
    if (
      quote
        ? range.toString() === quote
        : textOffset(root, range.startContainer, range.startOffset) === start
    )
      return;
    const restored = rangeAtOffsets(root, start, start + quote.length);
    if (!restored || restored.toString() !== quote) return;
    const { startContainer, startOffset, endContainer, endOffset } = restored;
    if (backwards) selection.setBaseAndExtent(endContainer, endOffset, startContainer, startOffset);
    else selection.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset);
  }

  render() {
    return <Block {...this.props} />;
  }
}

function textOffset(container: Node, node: Node, offset: number) {
  const range = document.createRange();
  range.selectNodeContents(container);
  range.setEnd(node, offset);
  return range.toString().length;
}

export function captureMessageSelection(
  container: HTMLElement,
  messageId: string,
  entryId?: string,
): MessageSelectionAnchor | undefined {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return undefined;
  // Clamp the browser range into the container so selections that spill across
  // message boundaries still produce a well-formed anchor for the first part.
  const range = selection.getRangeAt(0).cloneRange();
  if (!container.contains(range.startContainer)) range.setStart(container, 0);
  if (!container.contains(range.endContainer)) range.setEnd(container, container.childNodes.length);
  const raw = range.toString();
  const selectedText = raw.trim();
  if (!selectedText) return undefined;
  const leading = raw.length - raw.trimStart().length;
  const trailing = raw.length - raw.trimEnd().length;
  const startOffset = textOffset(container, range.startContainer, range.startOffset) + leading;
  const endOffset = textOffset(container, range.endContainer, range.endOffset) - trailing;
  const text = container.textContent ?? "";
  return {
    messageId,
    entryId,
    selectedText,
    startOffset,
    endOffset,
    contextBefore: text.slice(Math.max(0, startOffset - 320), startOffset),
    contextAfter: text.slice(endOffset, endOffset + 320),
  };
}

function plainRect(rect: DOMRect): MessageCommentAnchorRect {
  return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left };
}

function selectionEndRect(range: Range) {
  return Array.from(range.getClientRects()).at(-1) ?? range.getBoundingClientRect();
}

export interface TranscriptSelectionCapture {
  selection: MessageSelectionAnchor;
  rect: MessageCommentAnchorRect;
  /** The element the selection's offsets count from. */
  content: HTMLElement;
}

function elementAt(node: Node) {
  return node instanceof Element ? node : node.parentElement;
}

const transcriptSurfaceSelector = "[data-transcript-selection-owner]";

export function transcriptSelectionSurface(node: Node) {
  return elementAt(node)?.closest<HTMLElement>(transcriptSurfaceSelector);
}

/** Resolve the DOM selection before looking up its part ID: IDs can repeat across panes. */
export function captureTranscriptSelection(
  parts: UiPart[],
  surface: HTMLElement,
): TranscriptSelectionCapture | undefined {
  const browser = window.getSelection();
  if (!browser || browser.rangeCount === 0 || browser.isCollapsed) return undefined;
  const range = browser.getRangeAt(0);
  if (
    transcriptSelectionSurface(range.startContainer) !== surface ||
    transcriptSelectionSurface(range.endContainer) !== surface
  )
    return undefined;
  // Even with both endpoints in the outer transcript, the range can span a nested pane.
  if (
    Array.from(
      elementAt(range.commonAncestorContainer)?.querySelectorAll(transcriptSurfaceSelector) ?? [],
    ).some((nested) => range.intersectsNode(nested))
  )
    return undefined;
  const partElement = elementAt(range.startContainer)?.closest<HTMLElement>("[data-part-id]");
  if (!partElement || !surface.contains(partElement)) return undefined;
  const partId = partElement.dataset.partId;
  const part = partId ? parts.find((candidate) => candidate.id === partId) : undefined;
  if (!partId || !part) return undefined;
  const container =
    partElement.querySelector<HTMLElement>('[data-slot="message-content"]') ?? partElement;
  const selection = captureMessageSelection(
    container,
    partId,
    part.kind === "text" ? part.entryId : undefined,
  );
  if (!selection) return undefined;
  return { selection, rect: plainRect(selectionEndRect(range)), content: container };
}

export interface ChatTranscriptBehavior {
  /** Presentation only; the source message and copy action keep the original text. */
  assistantDisplayText?(partId: string): string | undefined;
  /** Externally supplied reports do not activate Markdown, remote images or artifact links. */
  plainText?: boolean;
  /** Addressable session identity used for exact attachment-reference links. */
  messageReferenceSessionId?: string;
  /** Permanent chat surfaces opt in; Chat supplies the draft/focus callback. */
  canReplyToMessage?: boolean;
  onReplyToMessage?(entryId: string): void;
  /** Project root used to present workspace files without machine-specific prefixes. */
  workspacePath?: string;
  /** Registered project behind `workspacePath` (e.g. a worktree's root); a fallback for relative images. */
  projectPath?: string;
  onFork?(entryId: string): void;
  onTree?(entryId: string): void;
  onOpenReviewRun?(threadId?: string): void;
  /** False when files open in Cake's read-only viewer instead of VS Code. */
  editorAvailable?: boolean;
  /** Opens an existing user-created side chat through its parent conversation owner. */
  openSideChatThread?(threadId: string, sourceEntryId?: string): void;
  /** Opens a structured workspace source location in Cake's embedded VS Code IDE. */
  openSourceLocation?(location: SourceLocation, from?: LinkedFileOrigin): void;
  waitingForUser?: boolean;
  inlineWidgets?: InlineWidgetStore;
  inlineArtifactPreviews?: InlineArtifactPreviewStore;
  artifacts?: {
    records: ArtifactRecord[];
  };
  interviews?: readonly InterviewStore[];
  messageComments?: MessageCommentsStore;
  subagents?: SubagentActivityStore;
  /** Shared to-do data; only Project Chat transcripts show linked completion controls. */
  todos?: ProjectTodosStore;
  showSelectionContextMenu?(input: {
    canChat: boolean;
    canAnnotate: boolean;
  }): Promise<"chat-about-selection" | "add-annotation" | undefined>;
}

export interface CanonicalTranscriptBehavior extends ChatTranscriptBehavior {
  store: ChatStore;
  openSideChat?(target: SideChatTarget): void;
  hideTodoAssociations?: boolean;
  /** The messages on screen, if the view shows a selection of the chat. */
  shownParts?: readonly UiPart[];
}

export const AssistantTextMessage = observer(function AssistantTextMessage({
  part,
  behavior,
}: {
  part: Extract<UiPart, { kind: "text" }>;
  behavior: CanonicalTranscriptBehavior;
}) {
  const [copied, setCopied] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [openAnnotation, setOpenAnnotation] = useState<{
    id: string;
    store: ChatStore;
    anchor: HTMLElement | MessageCommentAnchorRect;
  }>();
  const [markerPositions, setMarkerPositions] = useState<
    Record<string, { left: number; top: number }>
  >({});
  const messageRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const commentThreads = behavior.messageComments?.threadsForMessage(part.id) ?? [];
  const draftAnnotations = behavior.store.annotations.filter(
    (annotation) => annotation.messageId === part.id,
  );
  const presentation = part.crossSession
    ? crossSessionPresentation(part.text, part.crossSession)
    : undefined;
  const ownMessage =
    part.role === "assistant" && !part.crossSession && !part.agentSource && !part.subagentReport;
  const ownText = useMemo(
    () => (ownMessage ? readAnswerTags(part.text, part.status === "streaming").text : part.text),
    [ownMessage, part.text, part.status],
  );
  const answers = behavior.store.answersFor(part);
  const copyText = presentation ? readAnswerTags(presentation.body).text : ownText;
  const displayText = behavior.assistantDisplayText?.(part.id) ?? ownText;
  const sources = part.crossSession
    ? behavior.store.messageSources.filter((source) => source.props.partId === part.id)
    : [];
  const disclosure = part.crossSession
    ? behavior.store.transcriptInteraction.incomingDisclosure(part)
    : undefined;
  const canOpenFullscreen =
    !part.crossSession && canFullscreenText(part.text.length) && !isStandaloneDiagram(part.text);
  const openFullscreen = useCallback(() => {
    if (canOpenFullscreen) setFullscreen(true);
  }, [canOpenFullscreen]);
  const closeFullscreen = useCallback(() => setFullscreen(false), []);
  useEffect(() => {
    const onHotkey = () => {
      if (messageRef.current?.matches(":hover")) openFullscreen();
    };
    window.addEventListener(cakeHotkeyEventName, onHotkey);
    return () => window.removeEventListener(cakeHotkeyEventName, onHotkey);
  }, [openFullscreen]);
  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(false), 1_500);
    return () => window.clearTimeout(timeout);
  }, [copied]);

  const highlightAnchors = [...commentThreads.map((thread) => thread.anchor), ...draftAnnotations];
  useMessageHighlights(contentRef, highlightAnchors, part.text);

  useLayoutEffect(() => {
    const message = messageRef.current;
    const contentNode = contentRef.current;
    if (!message || !contentNode) {
      // A collapsed incoming message has no text to mark.
      setMarkerPositions({});
      return;
    }
    const update = () => {
      const messageRect = message.getBoundingClientRect();
      const next: Record<string, { left: number; top: number }> = {};
      for (const thread of commentThreads) {
        const start = thread.anchor.startOffset;
        const end = thread.anchor.endOffset;
        if (start === undefined || end === undefined) continue;
        const range = rangeAtOffsets(contentNode, start, end);
        const rangeRects = range ? Array.from(range.getClientRects()) : [];
        const rect = rangeRects.at(-1) ?? range?.getBoundingClientRect();
        if (!rect) continue;
        next[thread.id] = {
          left: Math.min(
            Math.max(8, rect.right - messageRect.left + 7),
            Math.max(8, messageRect.width - 30),
          ),
          top: rect.top - messageRect.top + rect.height / 2,
        };
      }
      for (const annotation of draftAnnotations) {
        const start = annotation.startOffset;
        const end = annotation.endOffset;
        if (start === undefined || end === undefined) continue;
        const range = rangeAtOffsets(contentNode, start, end);
        const rangeRects = range ? Array.from(range.getClientRects()) : [];
        const rect = rangeRects.at(-1) ?? range?.getBoundingClientRect();
        if (!rect) continue;
        next[annotation.id] = {
          left: Math.min(
            Math.max(8, rect.right - messageRect.left + 7),
            Math.max(8, messageRect.width - 30),
          ),
          top: rect.top - messageRect.top + rect.height / 2,
        };
      }
      setMarkerPositions(next);
    };
    update();
    const resizeObserver =
      "ResizeObserver" in globalThis ? new globalThis.ResizeObserver(update) : undefined;
    resizeObserver?.observe(contentNode);
    window.addEventListener("resize", update);
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [
    part.text,
    disclosure?.open,
    commentThreads
      .map((thread) => `${thread.id}:${thread.anchor.startOffset}:${thread.anchor.endOffset}`)
      .join("|"),
    draftAnnotations.map((a) => `${a.id}:${a.startOffset}:${a.endOffset}`).join("|"),
  ]);

  // Publication owns the inline surface. A follow-up Markdown embed must not
  // mount a second iframe for the same exact revision; prose links are unaffected.
  const publishedArtifactReferences = behavior.inlineArtifactPreviews
    ? behavior.store.parts.flatMap((candidate) =>
        candidate.kind === "tool" && candidate.artifactId
          ? [`cake://artifact/${candidate.artifactId}`]
          : [],
      )
    : undefined;
  const activeAnnotation =
    openAnnotation?.store === behavior.store
      ? draftAnnotations.find((annotation) => annotation.id === openAnnotation.id)
      : undefined;

  return (
    <ChatTextMessage
      ref={messageRef}
      part={displayText === part.text ? part : { ...part, text: displayText }}
      contentRef={contentRef}
      senderLabel={part.sender && behavior.store.senderLabel(part.sender)}
      onReply={behavior.onReplyToMessage}
      onOpenSourceLocation={behavior.openSourceLocation}
      omitArtifactEmbeds={publishedArtifactReferences}
      disclosure={disclosure}
      todo={
        behavior.hideTodoAssociations
          ? undefined
          : {
              origin: resultTodoOrigin(
                part,
                behavior.messageReferenceSessionId ?? behavior.store.id,
              ),
              todos: behavior.todos,
            }
      }
      sources={sources}
      fullscreen={
        canOpenFullscreen
          ? { label: "View response fullscreen", onClick: openFullscreen }
          : undefined
      }
      messageActions={
        part.status !== "streaming" && !presentation?.sourceResponse ? (
          <>
            <IconButton
              tooltip={copied ? "Copied" : "Copy response"}
              ariaLabel={copied ? "Copied response" : "Copy response"}
              onClick={() =>
                void navigator.clipboard.writeText(copyText).then(() => setCopied(true))
              }
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
            </IconButton>
            {!part.crossSession && part.entryId && behavior.onFork && (
              <IconButton
                tooltip="Fork with full context"
                ariaLabel="Fork response with full context into new chat"
                onClick={() => behavior.onFork!(part.entryId!)}
              >
                <ForkIcon />
              </IconButton>
            )}
            {!part.crossSession && part.entryId && behavior.onTree && (
              <IconButton
                tooltip="Continue here in session tree"
                ariaLabel="Continue from response in session tree"
                onClick={() => behavior.onTree!(part.entryId!)}
              >
                <TreeIcon />
              </IconButton>
            )}
          </>
        ) : undefined
      }
    >
      {answers && (
        <MessageAnswerButtons
          {...answers}
          onAnswer={(label) => behavior.store.answer(part, label)}
        />
      )}
      {commentThreads.map(
        (thread, index) =>
          markerPositions[thread.id] && (
            <IconButton
              key={thread.id}
              className="absolute z-2 grid size-[27px] -translate-y-1/2 place-items-center rounded-full border border-accent/60 bg-card/90 text-foreground shadow-md hover:scale-105 hover:bg-accent/20 cursor-pointer"
              style={markerPositions[thread.id]}
              tooltip={thread.anchor.selectedText}
              ariaLabel={`Open selection chat ${index + 1}`}
              onClick={() => {
                if (behavior.openSideChatThread) {
                  behavior.openSideChatThread(thread.id);
                  return;
                }
                const chatStore = behavior.messageComments?.chatStore(thread.id);
                if (!chatStore) return;
                behavior.openSideChat?.({
                  key: `selection-thread:${thread.id}`,
                  title: "Side chat",
                  eyebrow: () => "Selection",
                  chatStore,
                  owned: () => behavior.messageComments?.chatStore(thread.id) === chatStore,
                });
              }}
            >
              <ChatIcon size={15} />
              <b className="absolute -top-1.5 -right-1.5 grid min-w-6 min-h-6 px-1 place-items-center rounded-full border-2 border-background bg-accent text-accent-foreground font-bold text-xs">
                {thread.messageCount}
              </b>
            </IconButton>
          ),
      )}
      {draftAnnotations.map(
        (annotation, index) =>
          markerPositions[annotation.id] && (
            <IconButton
              key={annotation.id}
              className="absolute z-2 grid size-[27px] -translate-y-1/2 place-items-center rounded-full border border-accent/60 bg-card/90 text-foreground shadow-md hover:scale-105 hover:bg-accent/20 cursor-pointer"
              style={markerPositions[annotation.id]}
              tooltip={annotation.comment || annotation.selectedText}
              ariaLabel={`View annotation ${index + 1}`}
              onClick={(event) =>
                setOpenAnnotation({
                  id: annotation.id,
                  store: behavior.store,
                  anchor: event.currentTarget,
                })
              }
            >
              <ChatIcon size={15} />
            </IconButton>
          ),
      )}
      {activeAnnotation && (
        <AnnotationItemPopover
          key={activeAnnotation.id}
          anchor={openAnnotation!.anchor}
          annotation={activeAnnotation}
          onSave={(comment) => {
            const store = openAnnotation!.store;
            if (!store.signal.aborted)
              store.updateAnnotation(activeAnnotation.id, { comment: comment || undefined });
          }}
          onRemove={() => {
            const store = openAnnotation!.store;
            if (!store.signal.aborted) store.removeAnnotation(activeAnnotation.id);
          }}
          onClose={() => setOpenAnnotation(undefined)}
        />
      )}
      {fullscreen && (
        <FullscreenMessage
          title="Cake"
          text={ownText}
          markdown
          streaming={part.status === "streaming"}
          partId={part.id}
          highlightAnchors={highlightAnchors}
          onOpenSourceLocation={behavior.openSourceLocation}
          onClose={closeFullscreen}
        />
      )}
    </ChatTextMessage>
  );
});

// Observer-wrapped: reads ChatStore.workLogItemOpen (per-item overrides plus the
// global expansion mode), so item clicks must re-render this component even when
// the rest of the transcript is idle.
