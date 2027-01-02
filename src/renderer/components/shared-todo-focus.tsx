import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import {
  CAKE_CHAT_SESSION_ID,
  isProjectChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { sessionLink } from "../../contracts/conversations/message-reference";
import { parseSubagentLink, subagentLink } from "../../contracts/subagents/subagent-reference";
import type { UiPart } from "../../contracts/conversations/session-contract";
import type { SharedTodoPage } from "../../contracts/projects/shared-todo-conversation";
import { runningSubjectParts, subjectKey } from "../lib/transcript-task-sections";
import { groupTranscriptParts, type TranscriptItem } from "../../utils/chat-transcript-items";
import type { ChatStore } from "../stores/ChatStore";
import type { OpenSubject } from "../stores/ConversationDeliveryStore";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";
import { describeError } from "../lib/error-details";
import { MarkdownLink } from "./ai-elements/markdown";
import { ChatTranscriptItem } from "./chat-transcript-item";
import { SeenMessagesContext } from "./seen-messages";
import { ChatTranscriptFooter, footerNoticeKey } from "./chat-transcript-footer";
import type { TranscriptBottomNavigation } from "./chat-transcript";
import { ConversationMarkdownProvider } from "./conversation-markdown-provider";
import {
  chatWorkIsActive,
  type ChatTranscriptBehavior,
  type CanonicalTranscriptBehavior,
} from "./chat-message";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { LoadingState } from "./ui/loading-state";
import { HistoryEdge } from "./history-edge";
import { TodoFocusSources } from "./todo-focus-sources";

export const SharedTodoFocus = observer(function SharedTodoFocus({
  store,
  todos,
  subject,
  scope,
  behavior,
  footer,
  errorOverride,
  onBottomNavigationChange,
  visible,
}: {
  store: ChatStore;
  todos: ProjectTodosStore;
  subject: OpenSubject;
  scope: string;
  behavior?: ChatTranscriptBehavior;
  footer?: ReactNode;
  errorOverride?: { message: string; details?: string; title?: string };
  onBottomNavigationChange?(navigation: TranscriptBottomNavigation | undefined): void;
  visible: boolean;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollArea, setScrollArea] = useState<HTMLElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [openingSelection, setOpeningSelection] = useState<string>();
  const [atEnd, setAtEnd] = useState(true);
  const [pages, setPages] = useState<SharedTodoPage[]>([]);
  const [depth, setDepth] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);
  const attachScroller = useCallback((node: HTMLDivElement | null) => {
    scroller.current = node;
    setScrollArea(node);
  }, []);
  const revision = todos.sharedFocusRevision;
  const itemRevision = todos.focusedItems[0]?.revision;
  const name = subject.kind === "todo" ? "to-do" : "topic";
  const streaming = store.streaming;
  // Follow a question we watched leave this subject while it was being answered.
  // Opening focus during an unrelated turn must not pull the user back out.
  const answering = useRef<string | undefined>(undefined);
  const question = store.parts.findLast(
    (part) =>
      part.kind === "text" && part.role === "user" && !part.queuedInput && !part.pendingIncoming,
  );
  const questionId = question?.id;
  const questionSubject =
    question?.kind === "text"
      ? (subjectKey({ todoId: question.taskTodoId ?? undefined, topic: question.topic }) ??
        question.taskTodoId)
      : undefined;
  // A topic can have become a to-do, which is then the one to follow. Only the next read knows.
  const leaving = useRef(false);
  useLayoutEffect(() => {
    if (
      visible &&
      answering.current === questionId &&
      questionId &&
      questionSubject !== undefined &&
      questionSubject !== subject.id
    ) {
      if (subject.kind === "todo") todos.clearFocus();
      else leaving.current = true;
    }
    if (questionSubject === subject.id) leaving.current = false;
    answering.current =
      visible && streaming && questionSubject === subject.id ? questionId : undefined;
  }, [questionId, questionSubject, streaming, subject.id, subject.kind, todos, visible]);
  const reportedError = errorOverride ?? store.error;
  const errorKey = reportedError?.message ? footerNoticeKey(reportedError) : undefined;
  useEffect(() => store.observeFooterNotice(errorKey), [store, errorKey]);
  const footerError =
    errorKey && store.dismissedFooterNotice !== errorKey && reportedError
      ? { ...reportedError, onDismiss: () => store.dismissFooterNotice(errorKey) }
      : undefined;
  useLayoutEffect(() => (visible ? store.retainTranscript() : undefined), [store, visible]);
  useLayoutEffect(() => store.transcriptInteraction.retainFullTranscript(), [store]);
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!visible || !node || !content.current) return;
    const resize = new ResizeObserver(() => {
      if (following.current) node.scrollTop = node.scrollHeight;
    });
    resize.observe(content.current);
    resize.observe(node);
    return () => resize.disconnect();
  }, [visible]);
  const enterRequest = store.transcriptInteraction.composerEnterRequestRevision;
  useLayoutEffect(() => {
    following.current = true;
    setAtEnd(true);
    setOpeningSelection(undefined);
  }, [enterRequest]);
  useEffect(() => {
    if (!visible || atEnd) return;
    onBottomNavigationChange?.({
      conversationId: store.id,
      jumpToBottom() {
        following.current = true;
        setAtEnd(true);
        const node = scroller.current;
        if (node) {
          node.scrollTop = node.scrollHeight;
          node.focus({ preventScroll: true });
        }
      },
    });
    return () => onBottomNavigationChange?.(undefined);
  }, [atEnd, onBottomNavigationChange, store.id, visible]);
  useEffect(() => {
    if (!visible) return;
    const request = new AbortController();
    setLoading(true);
    setError(undefined);
    const next: SharedTodoPage[] = [];
    void (async () => {
      let before;
      for (let index = 0; index < depth; index++) {
        const page = await todos.readSharedFocus(
          scope,
          subject.id,
          store.id,
          request.signal,
          before,
        );
        if (page.movedTo) {
          await todos.followTopic(subject.id, page.movedTo);
          return;
        }
        next.push(page);
        before = page.before ?? undefined;
        if (!before) break;
      }
      if (request.signal.aborted) return;
      if (leaving.current) todos.clearFocus();
      else setPages(next);
    })()
      .catch((cause: unknown) => {
        if (request.signal.aborted) return;
        // A topic whose last message moved away is gone.
        if (leaving.current) {
          todos.clearFocus();
          return;
        }
        // Keep only what this read authorized again, never a stale page.
        setPages(next);
        setError(describeError(cause).message);
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [
    depth,
    itemRevision,
    questionSubject,
    retry,
    revision,
    scope,
    store.id,
    streaming,
    subject.id,
    todos,
    visible,
  ]);
  const ranges = pages.toReversed().flatMap((page) => page.ranges);
  // Memory has the message being answered, but not yet its reply or its ID in the session.
  // When the reply is saved, both have it until the chat stops streaming.
  const saved = new Set(
    ranges.flatMap(({ parts }) =>
      parts.flatMap((part) => (part.kind === "text" && part.entryId ? [part.entryId] : [])),
    ),
  );
  const newestTurn = pages.length ? runningSubjectParts(store.parts, subject.id) : [];
  // A message on its way, or one that could not leave, is in no memory yet.
  const unsaved = newestTurn.some((part) => part.kind === "text" && part.deliveryState);
  const active =
    store.streaming || unsaved
      ? newestTurn.filter(
          (part) => !(part.kind === "text" && part.entryId && saved.has(part.entryId)),
        )
      : [];
  const working =
    newestTurn.length > 0 &&
    chatWorkIsActive(
      store.parts,
      store.streaming,
      store.submitting,
      Boolean(
        behavior?.waitingForUser || behavior?.interviews?.some((interview) => interview.requested),
      ),
    );
  const partOf = (sessionId: string) => (part: UiPart) =>
    sessionId === store.id ? part : { ...part, id: `${sessionId}:${part.id}` };
  const shownParts = [
    // The text of other conversations is plain here, so it shows no files.
    ...ranges.flatMap(({ sessionId, parts }) =>
      parts.filter((part) => sessionId === store.id || part.kind !== "text").map(partOf(sessionId)),
    ),
    ...active,
  ];
  const local: CanonicalTranscriptBehavior = {
    ...behavior,
    store,
    hideTodoAssociations: true,
    shownParts,
  };
  const visibleParts = <T extends { kind: string }>(parts: readonly T[]) =>
    store.hideThinking ? parts.filter((part) => part.kind !== "reasoning") : parts;
  const live = groupTranscriptParts(visibleParts(active));
  const request = todos.transcriptFocusRequest;
  useLayoutEffect(() => {
    if (!request || !pages.length) return;
    const newest = pages[0]?.ranges.at(-1);
    const original = newest?.parts.at(-1);
    if (newest && original) {
      const { id, sessionId } = newest;
      const part = sessionId === store.id ? original.id : `${sessionId}:${original.id}`;
      setOpeningSelection(`${id}:${part}`);
    }
    todos.completeTranscriptFocusRequest();
  }, [pages, request, store.id, todos]);
  let rowIndex = 0;
  const draw = (
    items: readonly TranscriptItem[],
    source: CanonicalTranscriptBehavior,
    origin: string,
  ) =>
    items.map((item) => (
      <ChatTranscriptItem
        key={item.id}
        itemKey={item.id}
        item={item}
        index={rowIndex++}
        arriving={false}
        errorFollowsUser={false}
        last={item.kind === "loading-state"}
        selected={openingSelection === `${origin}:${item.id}`}
        behavior={source}
        loadingStartedAt={store.transcriptInteraction.loadingStartedAt}
      />
    ));
  useLayoutEffect(() => {
    const node = scroller.current;
    if (node && following.current) node.scrollTop = node.scrollHeight;
  });
  return (
    <ConversationMarkdownProvider
      workspacePath={scope}
      projectPath={scope}
      stateSessionId={store.id}
    >
      <div
        ref={attachScroller}
        tabIndex={-1}
        role="region"
        aria-label="Conversation"
        data-slot="shared-todo-focus"
        className="transcript isolate @container/transcript h-full min-h-0 min-w-0 overflow-x-hidden overflow-y-auto outline-none"
        onScroll={() => {
          const node = scroller.current;
          if (!node) return;
          following.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
          setAtEnd(following.current);
        }}
      >
        <div
          ref={content}
          className="transcript-content mx-auto w-full max-w-[75rem] min-w-0 px-12 in-[.chat-layout-compact]:px-4 phone:px-3"
        >
          {error && !pages.length && (
            <div className="mx-auto max-w-3xl py-4">
              <Callout variant="error">{error}</Callout>
              <Button variant="ghost" size="sm" onClick={() => setRetry(retry + 1)}>
                Retry loading messages
              </Button>
            </div>
          )}
          {loading && !pages.length && (
            <div className="mx-auto max-w-3xl py-4">
              <LoadingState label={`Loading ${name} messages`} />
            </div>
          )}
          {Boolean(pages[0]?.linkedRefs.length) && (
            <div className="mx-auto w-full max-w-3xl py-4">
              <TodoFocusSources
                todos={todos}
                sessionId={store.id}
                authorizedRefs={new Set(pages[0]?.linkedRefs)}
                onOpenSourceLocation={behavior?.openSourceLocation}
              />
            </div>
          )}
          {pages.length > 0 && (
            <HistoryEdge
              side="earlier"
              scroller={scrollArea}
              page={pages.at(-1)?.before ?? undefined}
              loading={loading && pages.length < depth}
              paused={!visible || loading}
              error={error}
              anchor='[data-slot="shared-todo-range"]'
              onLoad={() => setDepth(pages.length + 1)}
              onRetry={() => setRetry(retry + 1)}
            />
          )}
          {!loading && !error && !ranges.length && !live.length && !pages[0]?.linkedRefs.length && (
            <p className="mx-auto max-w-3xl py-4 text-sm text-muted-foreground">
              No messages yet for this {name}.
            </p>
          )}
          {ranges.map(({ id, sessionId, sourceTitle, parts }) => {
            const source =
              sourceTitle ??
              (sessionId === CAKE_CHAT_SESSION_ID
                ? "Cake Chat"
                : isProjectChatSessionId(sessionId)
                  ? "Project Chat"
                  : "Session");
            const worker = sessionId.startsWith("cake://subagent/")
              ? parseSubagentLink(sessionId)
              : undefined;
            const remote = sessionId !== store.id;
            const linked = parts.find((part) => part.kind === "text" && part.entryId);
            const entryId = linked?.kind === "text" ? linked.entryId : undefined;
            const sourceBehavior: CanonicalTranscriptBehavior = remote
              ? {
                  store,
                  messageReferenceSessionId: sessionId,
                  workspacePath: scope,
                  plainText: true,
                  hideTodoAssociations: true,
                  shownParts,
                }
              : local;
            const rows = groupTranscriptParts(
              parts
                .filter(
                  (part) => remote || !active.length || (part.kind === "text" && part.entryId),
                )
                .map(partOf(sessionId)),
            );
            return (
              <section
                key={`${sessionId}:${id}`}
                aria-label={source}
                data-slot="shared-todo-range"
                className="min-w-0"
              >
                <header className="mx-auto mb-2 w-full max-w-3xl border-t border-hairline pt-2 text-xs text-muted-foreground">
                  {entryId || sourceTitle ? (
                    <MarkdownLink
                      href={
                        worker
                          ? subagentLink(worker.parentSessionId, worker.handleId, entryId)
                          : sessionLink(sessionId, entryId)
                      }
                      presentation="text"
                      showSessionPurpose={false}
                    >
                      {source}
                    </MarkdownLink>
                  ) : (
                    source
                  )}
                </header>
                <SeenMessagesContext
                  value={visible && !remote ? store.projectChatScrollNavigator : undefined}
                >
                  {draw(rows, sourceBehavior, id)}
                </SeenMessagesContext>
              </section>
            );
          })}
          {live.length > 0 && draw(live, local, "live")}
          {working && draw([{ kind: "loading-state", id: "loading-state" }], local, "live")}
          <ChatTranscriptFooter footer={footer} error={footerError} />
        </div>
      </div>
    </ConversationMarkdownProvider>
  );
});
