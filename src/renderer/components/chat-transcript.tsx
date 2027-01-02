import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { untracked } from "r-state-tree";
import { observer } from "r-state-tree/react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { Conversation } from "@/components/ai-elements/conversation";
import { AnnotationDraftPopover } from "@/components/annotation-draft-popover";
import {
  ChatTranscriptFooter,
  footerNoticeKey,
  type ChatTranscriptFooterError,
} from "./chat-transcript-footer";
import { ConversationMarkdownProvider } from "./conversation-markdown-provider";
import { TranscriptSelectionActions } from "./transcript-selection-actions";
import { TranscriptVisibilityContext } from "./transcript-visibility-context";
import { FullscreenTranscriptContext } from "./fullscreen-transcript-context";
import { MarginRail } from "./ui/margin-rail";
import { ChatIcon, PlusIcon, TodoIcon } from "./ui/icons";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { SectionIndexNotice } from "./section-index-notice";
import { LoadingState } from "@/components/ui/loading-state";
import { SideChatContext } from "@/components/side-chat-context";
import type { ChatStore, TranscriptScrollPosition } from "../stores/ChatStore";
import {
  ErrorNotice,
  chatWorkIsActive,
  errorNoticeFollowsUser,
  groupTranscriptParts,
  type CanonicalTranscriptBehavior,
  type ChatTranscriptBehavior,
  type TranscriptItem,
  type TranscriptSelectionCapture,
} from "./chat-transcript-parts";
import {
  isTranscriptHumanTurn,
  entryIds,
  messageAnchorId,
  messageEntryIds,
  transcriptAnchorId,
  transcriptItemIndex,
  transcriptItemParts,
  sameTranscriptItem,
  transcriptItemKeys,
} from "../../utils/chat-transcript-items";
import { ChatTranscriptItem } from "./chat-transcript-item";
import {
  createProjectChatScrollNavigator,
  firstIndexedRow,
  historicalPassages,
  indexedPrefix,
} from "../lib/project-chat-scroll-navigator";
import {
  chatSections,
  subjectParts,
  transcriptTaskSections,
  transcriptTopicSections,
} from "../lib/transcript-task-sections";
import { SeenMessagesContext } from "./seen-messages";
import { ScrollNavigator, type ScrollNavigatorMark } from "./scroll-navigator";
import { copyMessageReferences } from "../lib/selected-text";
import {
  revealInBackgroundWork,
  revealTranscriptSelection,
} from "../lib/transcript-selection-reveal";
import {
  transcriptPresentationRows,
  transcriptRowsEqual,
  type TranscriptPresentationRow,
} from "../lib/transcript-presentation-rows";
import { cn } from "../lib/utils";
import { chatHeaderSpaceClassName, chatHeaderSurfaceClassName } from "./chat-header";
import { UpdateScopeContext } from "./update-scope-context";
import { TaskSectionRail } from "./task-section-rail";
import { isTopicPlaceholder } from "../../utils/topic-title";
import { HistoryEdge } from "./history-edge";
import { TodoFocusSources } from "./todo-focus-sources";
import { SharedTodoFocus } from "./shared-todo-focus";
import { useFocusHistory } from "./use-focus-history";
import { focusEntryId, todoMessageMatches } from "../lib/todo-message-matches";
import { resultTodoOrigin, referenceTodoOrigin } from "../../utils/result-todo-origin";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
  isPermanentChatId,
  isProjectChatSessionId,
  cakeChatSideChatParentId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { useArrivals } from "../hooks/use-arrivals";
import { useHeadingDock } from "../hooks/use-heading-dock";
import { useTranscriptScrollbar } from "../hooks/use-transcript-scrollbar";
import { useTranscriptFollow } from "../lib/transcript-follow";

export { captureMessageSelection, type ChatTranscriptBehavior } from "./chat-transcript-parts";

export interface TranscriptBottomNavigation {
  conversationId: string;
  jumpToBottom(): void;
}

const defaultTranscriptBehavior: ChatTranscriptBehavior = {};
const selectionRevealMargin = 16;

/** The chat header overlays the transcript's top, as the composer dock does its bottom. */
function headerRevealMargin(scroller: HTMLElement | null) {
  const header = scroller
    ?.closest('[data-slot="chat"]')
    ?.querySelector<HTMLElement>(':scope > [data-slot="chat-header"]');
  return selectionRevealMargin + (header?.offsetHeight ?? 0);
}

function revealMargin(list: LegendListRef, key: string) {
  const state = list.getState();
  const index = state.indexByKey(key);
  const unpinned = headerRevealMargin(list.getScrollableNode());
  if (index === undefined) return unpinned;
  // Only explicit navigation needs this scan; scrolling itself stays list-owned.
  for (let i = index - 1; i >= 0; i--) {
    // SAFETY: this ref belongs exclusively to LegendList<TranscriptRow> below.
    const row = state.data[i] as TranscriptRow;
    if (row.kind === "section-end") break;
    if (row.kind === "task-heading")
      return row.section?.title && !row.section.sticky
        ? unpinned
        : selectionRevealMargin + state.sizeAtIndex(i);
  }
  return unpinned;
}
// LegendList paint containment would clip the heading’s existing narrow-pane
// outdent and keyboard rings. Relax it only for header containers; isolate their z-order.
const scrollerClassName =
  "transcript isolate @container/transcript outline-none h-full w-full max-w-full min-h-0 min-w-0 overflow-x-hidden overflow-y-auto [overflow-anchor:none] [&_:has(>[data-transcript-section-anchor-id])]:[contain:layout_style]!";

type TranscriptRow = TranscriptPresentationRow<TranscriptItem>;
const transcriptRowsMatch = transcriptRowsEqual(sameTranscriptItem);

/** Records where the reader is, for reopening this conversation; never moves anything. */
function captureScrollPosition(
  list: LegendListRef,
  anchorIds: ReadonlyMap<string, { messageId: string | undefined; key: string }>,
): TranscriptScrollPosition | undefined {
  // Undefined until the list finished its initial placement: that is not a reading position.
  const anchor = list.anchorVisibleContent({ hold: false });
  const state = list.getState();
  if (!anchor || state.scrollLength <= 0) return undefined;
  if (state.distanceFromEnd <= 1) return { kind: "bottom" };
  if (state.scroll <= 1) return { kind: "top" };
  const target = anchorIds.get(anchor.key);
  const position = target && list.anchorVisibleContent({ key: target.key, hold: false });
  return target?.messageId && position
    ? { kind: "message", messageId: target.messageId, offset: -position.offset }
    : undefined;
}

export const ChatTranscript = observer(function ChatTranscript(
  props: Parameters<typeof LocalChatTranscript>[0],
) {
  const visible = useContext(TranscriptVisibilityContext);
  const todos = props.behavior?.todos;
  const scope = todos?.sharedFocusScope;
  const subject = todos?.openSubject;
  if (todos?.ownsConversation(props.store.id) && scope && subject)
    return (
      <SharedTodoFocus
        key={JSON.stringify([props.store.id, scope, subject.id])}
        store={props.store}
        todos={todos}
        scope={scope}
        subject={subject}
        behavior={props.behavior}
        footer={props.footer}
        errorOverride={props.error}
        onBottomNavigationChange={props.onBottomNavigationChange}
        visible={visible}
      />
    );
  return <LocalChatTranscript {...props} />;
});

const LocalChatTranscript = observer(function LocalChatTranscript({
  store,
  behavior = defaultTranscriptBehavior,
  empty,
  subjectHistory,
  footer,
  error: errorOverride,
  onBottomNavigationChange,
  belowHeader = false,
}: {
  store: ChatStore;
  /** The chat shows its header over the top of this transcript. */
  belowHeader?: boolean;
  behavior?: ChatTranscriptBehavior;
  empty?: ReactNode;
  subjectHistory?: (scroller: HTMLElement | null) => ReactNode;
  footer?: ReactNode;
  error?: { message: string; details?: string; title?: string };
  onBottomNavigationChange?(navigation: TranscriptBottomNavigation | undefined): void;
}) {
  const transcriptVisible = useContext(TranscriptVisibilityContext);
  useLayoutEffect(
    () => (transcriptVisible ? store.retainTranscript() : undefined),
    [store, transcriptVisible],
  );
  useEffect(
    () => (transcriptVisible ? store.history?.retain?.() : undefined),
    [store, transcriptVisible],
  );
  useEffect(
    () => () => {
      // Retirement may dispose the Store before React runs passive unmount cleanup.
      if (!store.signal.aborted) store.transcriptInteraction.cancelResultReveal();
    },
    [store],
  );
  useEffect(
    () => behavior.inlineArtifactPreviews?.observeConversation(store.id, () => store.parts),
    [behavior.inlineArtifactPreviews, store],
  );
  const sideChat = useContext(SideChatContext);
  const selectionOwnerId = useId();
  const selectionOwner = useMemo(() => ({ store, active: false }), [store]);
  const [presentedFullscreens, setPresentedFullscreens] = useState(0);
  const fullscreenTranscript = useMemo(
    () => ({
      selectionOwnerId,
      retain() {
        setPresentedFullscreens((count) => count + 1);
        return () => setPresentedFullscreens((count) => count - 1);
      },
    }),
    [selectionOwnerId],
  );
  const uncoveredExpansion = useRef(new Map<string, boolean>());
  const listRef = useRef<LegendListRef | null>(null);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const attachList = useCallback((list: LegendListRef | null) => {
    listRef.current = list;
    setScroller(list?.getScrollableNode() ?? null);
  }, []);
  useLayoutEffect(() => {
    selectionOwner.active = true;
    return () => {
      selectionOwner.active = false;
    };
  }, [selectionOwner]);
  const restoredScrollPosition = useMemo(
    () => untracked(() => store.transcriptInteraction.transcriptScrollPosition),
    [store],
  );
  const [annotationDraft, setAnnotationDraft] = useState<{
    owner: typeof selectionOwner;
    capture: TranscriptSelectionCapture;
    isCurrent(): boolean;
  }>();
  const supportsTodoFocus = Boolean(
    (isCakeChatSessionId(store.id) || cakeChatSideChatParentId(store.id)) && behavior.todos,
  );
  const focusedTodos = supportsTodoFocus ? (behavior.todos?.focusedItems ?? []) : [];
  const focused = focusedTodos.length > 0;
  const projectChat = isProjectChatSessionId(store.id);
  const history = store.history;
  const focusHistory = useFocusHistory(
    history,
    focused && transcriptVisible ? focusedTodos : undefined,
  );
  const initialFocusPending = projectChat && history?.awaitingInitialPage && !history.hasMore;
  const initialFocusError =
    projectChat && !history?.hasMore ? history?.initialPageError : undefined;
  const focusPending =
    initialFocusPending || (history?.hasMore && focusHistory.page?.kind !== "exhausted");
  const discussed = new Set(
    focused
      ? subjectParts(
          store.parts,
          focusedTodos.map(({ id }) => id),
        )
      : [],
  );
  const matchingParts = focused
    ? store.parts.filter(
        (part) =>
          discussed.has(part) ||
          focusedTodos.some((todo) => todoMessageMatches(part, store.id, todo)),
      )
    : store.parts;
  // Keep the message owning an open fullscreen reader mounted until it closes.
  const uncoveredParts = useRef(matchingParts);
  const matchedPartIds = new Set(
    (presentedFullscreens ? uncoveredParts.current : matchingParts).map((part) => part.id),
  );
  useLayoutEffect(() => {
    if (!presentedFullscreens) uncoveredParts.current = matchingParts;
  });
  const navigatorStore = store.projectChatScrollNavigator;
  useEffect(
    () => (transcriptVisible && !focused ? navigatorStore?.retain() : undefined),
    [navigatorStore, transcriptVisible, focused],
  );
  // The section rail marks unread conversation. Background work is not that.
  const backgroundIds = focused ? [] : entryIds(store.backgroundParts);
  useEffect(() => navigatorStore?.see(backgroundIds));
  const historical = !focused ? navigatorStore?.window : undefined;
  // To-do focus gathers everything about its to-dos, including routine reports.
  const parts = focused ? store.parts : store.conversationParts;
  const rowsShown = focused ? store.parts : store.conversationRows;
  useLayoutEffect(
    () => (focused ? store.transcriptInteraction.retainFullTranscript() : undefined),
    [focused, store],
  );
  const loadingStartedAt = store.transcriptInteraction.loadingStartedAt;
  const showAssistantLoading =
    !historical &&
    (!focused || matchingParts.at(-1) === store.parts.at(-1)) &&
    // A row of background work shows the same loading state itself.
    (focused || !store.runningBackgroundWork) &&
    chatWorkIsActive(
      parts,
      store.streaming,
      store.submitting,
      Boolean(
        behavior.waitingForUser || behavior.interviews?.some((interview) => interview.requested),
      ),
    );
  const groupedParts = groupTranscriptParts(rowsShown);
  const visibleGroupedParts = store.hideThinking
    ? groupedParts.flatMap((item): TranscriptItem[] => {
        if (item.kind === "reasoning") return [];
        if (item.kind !== "activity-group") return [item];
        const visibleGroupParts = item.parts.filter((part) => part.kind !== "reasoning");
        return visibleGroupParts.length > 0 ? [{ ...item, parts: visibleGroupParts }] : [];
      })
    : groupedParts;
  const allItems: TranscriptItem[] = [
    ...visibleGroupedParts,
    ...(showAssistantLoading ? [{ kind: "loading-state" as const, id: "loading-state" }] : []),
  ];
  const allItemKeys = transcriptItemKeys(allItems);
  const matchesFocus = (item: TranscriptItem) => {
    if (!focused || item.kind === "loading-state") return true;
    if (item.kind === "activity-group")
      return transcriptItemParts(item).some((part) => matchedPartIds.has(part.id));
    return matchedPartIds.has(item.id);
  };
  const resultReveal = store.transcriptInteraction.resultReveal;
  const resultMessage = store.transcriptInteraction.resultMessage;
  const resultPartId = resultMessage?.id;
  useLayoutEffect(() => {
    if (resultReveal && resultReveal.position !== "bottom" && resultMessage)
      store.transcriptInteraction.bindResultMessage(resultReveal.revision, resultMessage);
  }, [resultReveal, resultMessage, store]);
  const selectedMessageId = store.transcriptInteraction.selectedMessageId;
  const messageSelection = store.transcriptInteraction.messageSelection;
  // Each selection revision is revealed once. A keyboard selection that survives a
  // remount keeps the restored scroll position; linked navigation reveals again.
  const revealedSelectionRevision = useRef(
    untracked(() =>
      store.transcriptInteraction.messageSelection?.origin === "keyboard"
        ? store.transcriptInteraction.messageSelection.revision
        : undefined,
    ),
  );
  const taskSections =
    supportsTodoFocus && behavior.todos
      ? transcriptTaskSections(allItems, (item) => {
          const origin =
            item.kind === "tool" && item.messageReference
              ? referenceTodoOrigin(item.messageReference)
              : item.kind === "text"
                ? resultTodoOrigin(item, store.id)
                : undefined;
          const linked = origin ? behavior.todos?.itemsForResult(origin) : undefined;
          return linked?.length === 1 ? linked[0]?.id : undefined;
        })
      : undefined;
  // Resolve explicit task focus only among exact matches,
  // after the focus change has committed. Message navigation owns expansion and
  // offscreen/virtualized reveals; background updates never create a request.
  useLayoutEffect(() => {
    const todos = behavior.todos;
    const request = todos?.transcriptFocusRequest;
    if (!request || !taskSections || (!focused && todos.focusedItemIds.includes(request.todoId)))
      return;
    const target = allItems.findLast(
      (item, index) =>
        item.kind !== "loading-state" &&
        matchesFocus(item) &&
        (focused || taskSections.sections[index]?.todoId === request.todoId),
    );
    if (!target && (focused ? focusPending : history?.hasMore || history?.loading)) return;
    todos.completeTranscriptFocusRequest();
    if (!target) return;
    const messageId =
      "parts" in target
        ? transcriptItemParts(target).findLast((part) => !focused || matchedPartIds.has(part.id))
            ?.id
        : target.id;
    if (messageId) store.transcriptInteraction.navigateToMessage(messageId);
  });
  // Normal mode retains contiguous sections and their manual folding choices.
  // Filtering the view avoids zero-height rows in the virtualizer.
  const availableTodos = supportsTodoFocus ? behavior.todos?.transcriptTodos : undefined;
  // Leave historical identities in the virtual rows. Only mounted rails and the
  // visible Scroll Navigator stops demand the referenced records.
  const hasArchive = supportsTodoFocus && Boolean(behavior.todos?.value?.archiveRevision);
  const canResolve = (id: string) => hasArchive || availableTodos?.has(id);
  const hasEarlier = historical
    ? Boolean(historical.cursor)
    : Boolean(history?.hasMore || history?.loading);
  const indexedMessages = navigatorStore?.messages;
  const navigatorIndex = useMemo(
    () => (indexedMessages?.length ? createProjectChatScrollNavigator(indexedMessages) : undefined),
    [indexedMessages],
  );
  const historicalSections =
    historical && navigatorIndex ? historicalPassages(navigatorIndex, allItems) : undefined;
  const sections = isPermanentChatId(store.id)
    ? (historicalSections?.sections ?? chatSections(allItems)).map((section) =>
        // Without a real title there is no heading. The message is right there to read.
        projectChat || section?.todoId || section?.topic ? section : undefined,
      )
    : transcriptTopicSections(
        allItems,
        taskSections?.sections.map((section) =>
          section.todoId && canResolve(section.todoId) ? section : undefined,
        ),
      );
  const sectionViews = sections.map((section, index) => {
    if (!section) return undefined;
    const todoId =
      projectChat || (section.todoId && canResolve(section.todoId)) ? section.todoId : undefined;
    if (!todoId && !section.title) return undefined;
    const key = JSON.stringify([store.id, allItemKeys[section.startIndex], todoId]);
    return {
      ...section,
      sticky: projectChat,
      todoId,
      key,
      // Defer covered folding changes, including newly attributed sections.
      // Expanding previously hidden rows can also virtualize away the owner.
      expanded:
        (!projectChat && !todoId) ||
        ((presentedFullscreens ? uncoveredExpansion.current.get(allItemKeys[index]!) : undefined) ??
          behavior.todos?.transcriptSectionExpanded(key, todoId) ??
          true),
    };
  });
  useLayoutEffect(() => {
    if (presentedFullscreens || !taskSections) return;
    uncoveredExpansion.current = new Map(
      allItemKeys.map((key, index) => [key, sectionViews?.[index]?.expanded ?? true]),
    );
  });
  const rowOwnsTodo = (index: number) => {
    const section = sectionViews[index];
    return (
      (!projectChat && !section?.title) ||
      !section?.todoId ||
      taskSections?.sections[index]?.todoId === section.todoId
    );
  };
  const revealMessageId = resultPartId ?? selectedMessageId;
  const revealIndex = revealMessageId ? transcriptItemIndex(allItems, revealMessageId) : -1;
  const selectedHiddenSection = rowOwnsTodo(revealIndex) ? sectionViews[revealIndex] : undefined;
  const revealSectionKey =
    !focused &&
    selectedHiddenSection &&
    !selectedHiddenSection.expanded &&
    (resultPartId !== undefined || revealedSelectionRevision.current !== messageSelection?.revision)
      ? selectedHiddenSection.key
      : undefined;
  // Message links and keyboard navigation must still reveal folded messages.
  useLayoutEffect(() => {
    if (revealSectionKey) behavior.todos?.expandTranscriptSection(revealSectionKey);
  }, [behavior.todos, revealSectionKey]);
  const visibleIndices = allItems.flatMap((item, index) => {
    if (!matchesFocus(item)) return [];
    const section = sectionViews?.[index];
    return focused || !section || section.start || section.expanded || !rowOwnsTodo(index)
      ? [index]
      : [];
  });
  const items = visibleIndices.map((index) => {
    const item = allItems[index]!;
    // Grouping is shared with All messages, but no group can pull in an
    // unowned sibling from another turn (even when no prose separates them).
    if (focused && item.kind === "activity-group")
      return { ...item, parts: item.parts.filter((part) => matchedPartIds.has(part.id)) };
    if (focused && "userContent" in item)
      return {
        ...item,
        userContent: item.userContent?.filter((part) => matchedPartIds.has(part.id)),
      };
    return item;
  });
  // Both chats open older-only Focus directly. Only Project Chat also finishes
  // a range that spans a page boundary; separate ranges remain a reader action.
  const firstFocusPage =
    !presentedFullscreens &&
    focusHistory.page?.kind === "match" &&
    (projectChat
      ? !items.length || focusHistory.page.continuesFocus
      : store.id === CAKE_CHAT_SESSION_ID && !items.length)
      ? focusHistory.page
      : undefined;
  useEffect(() => {
    if (firstFocusPage) void firstFocusPage.apply();
  }, [firstFocusPage]);
  const itemKeys = visibleIndices.map((index) => allItemKeys[index]!);
  // Focus is one conversation for a stable to-do, titled by the selection bar,
  // so it has no task headings or rails of its own.
  const visibleSectionViews = visibleIndices.map((index) =>
    focused ? undefined : sectionViews?.[index],
  );
  const { rows, stickyIndices, messageIndices } = transcriptPresentationRows(
    items,
    itemKeys,
    visibleSectionViews,
  );
  const updateHeadingDock = useHeadingDock(listRef, scroller, rows, stickyIndices, belowHeader);
  const localMarks: ScrollNavigatorMark[] = [];
  const activeNavigatorRows: { rowIndex: number; index: number }[] = [];
  const headingByAnchor = new Map<string, number>();
  let indexedCount = 0;
  if (projectChat && !focused && !presentedFullscreens) {
    const first = navigatorIndex && firstIndexedRow(navigatorIndex, allItems);
    // The recent page may contain only replies or tools for a turn whose
    // retained fact is off-page. In that case none of the older stops overlap.
    const prefix = navigatorIndex
      ? first
        ? indexedPrefix(navigatorIndex, first.position)
        : navigatorIndex.marks.length
      : 0;
    indexedCount = historicalSections ? navigatorIndex!.marks.length : prefix;
    const newestBySection = new Map<number, string>();
    allItems.forEach((item, index) => {
      const newest = messageEntryIds(item).at(-1);
      const section = sections[index];
      if (newest && section) newestBySection.set(section.startIndex, newest);
    });
    for (const rowIndex of stickyIndices) {
      const { kind, section, item, index } = rows[rowIndex]!;
      if (kind !== "task-heading" || !section) continue;
      const anchor = messageAnchorId(item);
      const title = section.title ?? section.fallbackTitle;
      if (!anchor || !title) continue;
      const newest = newestBySection.get(visibleIndices[index]!);
      const historicalOwner = historicalSections?.owners.get(visibleIndices[index]!);
      if (historicalOwner !== undefined) {
        if (navigatorIndex?.marks[historicalOwner]?.anchor === anchor)
          headingByAnchor.set(anchor, rowIndex);
        activeNavigatorRows.push({ rowIndex, index: historicalOwner });
        continue;
      }
      // The first loaded heading can be a continuation, not another occurrence.
      const prior = navigatorIndex?.marks[prefix - 1];
      // A real boundary at the first visible original remains a separate stop.
      if (
        rowIndex === stickyIndices[0] &&
        prior &&
        navigatorIndex?.stopIndex.get(anchor) === undefined &&
        (first
          ? prior.todoId === section.todoId
          : !isTranscriptHumanTurn(item) &&
            (item.kind !== "context" || (!item.taskTodoId && !item.topic)))
      ) {
        activeNavigatorRows.push({ rowIndex, index: prefix - 1 });
        // The loaded rows know its newest message before the index does.
        indexedCount = prefix - 1;
        localMarks.push({ ...prior, newest: newest ?? prior.newest });
        continue;
      }
      headingByAnchor.set(anchor, rowIndex);
      activeNavigatorRows.push({ rowIndex, index: indexedCount + localMarks.length });
      localMarks.push({ anchor, newest, title, todoId: section.todoId });
    }
  }
  useLayoutEffect(() => {
    // Follow an explicit result request in the live/paged transcript, not a detached window.
    if (resultReveal && historical && !presentedFullscreens) navigatorStore?.returnToRecent();
  }, [resultReveal, historical, presentedFullscreens, navigatorStore]);
  const resultItemIndex = resultPartId ? transcriptItemIndex(items, resultPartId) : -1;
  const resultItemKey = resultItemIndex < 0 ? undefined : itemKeys[resultItemIndex];
  // Explicit message navigation may need an older original. Focus uses the same
  // owned pager but probes for exact matches before publishing pages.
  const historyLoading = history?.loading;
  const historyHasMore = history?.hasMore;
  const historyError = history?.error;
  useEffect(() => {
    if (
      resultReveal?.source !== "history" ||
      !(resultReveal.partIds?.length || resultReveal.messageId) ||
      resultPartId ||
      !historyHasMore ||
      historyLoading ||
      historyError
    )
      return;
    void history?.load();
  }, [resultReveal, resultPartId, history, historyLoading, historyHasMore, historyError]);
  const isArriving = useArrivals(itemKeys, store.id);
  const transcriptBehavior = useMemo<CanonicalTranscriptBehavior>(
    () => ({
      store,
      ...behavior,
      // Gate by the displayed conversation, not its shared to-do owner or link target.
      hideTodoAssociations: !isProjectChatSessionId(store.id),
      openSideChat: sideChat ? (target) => sideChat.open(target) : undefined,
    }),
    [behavior, sideChat, store],
  );
  // The composer already responds to the newest conversational text. Find it
  // before utility/loading rows and regardless of entry id or streaming status.
  const latestMessageId = visibleGroupedParts.findLast(
    (item) =>
      item.kind === "text" &&
      (item.role === "user" || Boolean(item.text) || Boolean(item.subagentReport)),
  )?.id;
  const latestMessageBehavior = useMemo<CanonicalTranscriptBehavior>(
    () => ({ ...transcriptBehavior, onReplyToMessage: undefined }),
    [transcriptBehavior],
  );
  const selectedItemIndex = selectedMessageId ? transcriptItemIndex(items, selectedMessageId) : -1;
  const navigationItemIndex = messageSelection?.origin === "navigation" ? selectedItemIndex : -1;
  const selecting = selectedMessageId !== undefined;
  const covered = presentedFullscreens > 0;
  useTranscriptScrollbar(covered ? null : scroller);
  const [selectingText, setSelectingText] = useState(false);
  const streaming = store.streaming;
  useEffect(() => {
    if (!scroller || !streaming) return;
    const selectionChanged = () => {
      const selection = window.getSelection();
      setSelectingText(
        Boolean(selection && !selection.isCollapsed && scroller.contains(selection.anchorNode)),
      );
    };
    selectionChanged();
    document.addEventListener("selectionchange", selectionChanged);
    return () => document.removeEventListener("selectionchange", selectionChanged);
  }, [scroller, streaming]);
  // The only place that decides when new output moves the viewport.
  const follow = useTranscriptFollow({
    list: listRef,
    scroller,
    paused:
      selecting ||
      covered ||
      Boolean(historical) ||
      (streaming && (selectingText || annotationDraft?.owner === selectionOwner)),
    initiallyFollowing: !restoredScrollPosition || restoredScrollPosition.kind === "bottom",
  });
  const { followEnd, stopFollowing } = follow;
  const navigatorTarget = useRef<string | undefined>(undefined);
  const resetNavigatorBrowsing = useRef<(() => void) | undefined>(undefined);
  const [requestedStop, setRequestedStop] = useState<{ anchor: string }>();
  const jumpFromNavigator = (mark: ScrollNavigatorMark) => {
    store.transcriptInteraction.clearMessageSelection();
    store.transcriptInteraction.cancelResultReveal();
    stopFollowing();
    navigatorTarget.current = undefined;
    const stop = { anchor: mark.anchor };
    setRequestedStop(stop);
    if (headingByAnchor.has(mark.anchor)) {
      navigatorStore?.cancelRead();
      return;
    }
    if (
      historical &&
      store.parts.some((part) => part.kind === "text" && part.entryId === mark.anchor)
    )
      navigatorStore?.returnToRecent();
    else if (mark.cursor) {
      void navigatorStore?.jump(mark.cursor, mark.anchor).then((loaded) => {
        if (!loaded) setRequestedStop((request) => (request === stop ? undefined : request));
      });
    }
  };
  const targetRowIndex = requestedStop && headingByAnchor.get(requestedStop.anchor);
  const targetHeading = targetRowIndex === undefined ? undefined : rows[targetRowIndex];
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!targetHeading?.section || !list) return;
    setRequestedStop(undefined);
    const { key, section } = targetHeading;
    navigatorTarget.current = key;
    if (!section.expanded) behavior.todos?.expandTranscriptSection(section.key);
    void list.scrollToKey({ key, animated: false, viewPosition: 0 }).then(() => {
      // Preserve the destination while the newly mounted rows finish measuring.
      if (navigatorTarget.current === key && list === listRef.current)
        list.anchorVisibleContent({ key });
    });
  }, [behavior.todos, targetHeading]);
  // The opening position belongs to this list's mount; later movement is the reader's or an
  // explicit navigation below.
  const opening = useRef<
    { atEnd: true } | { atEnd: false; index: number; viewOffset: number } | undefined
  >(undefined);
  if (!opening.current && items.length > 0) {
    const restoredIndex =
      restoredScrollPosition?.kind === "message"
        ? items.findIndex((item) => transcriptAnchorId(item) === restoredScrollPosition.messageId)
        : -1;
    opening.current =
      navigationItemIndex >= 0
        ? {
            atEnd: false,
            index: messageIndices[navigationItemIndex]!,
            viewOffset: selectionRevealMargin,
          }
        : restoredScrollPosition?.kind === "top"
          ? { atEnd: false, index: 0, viewOffset: 0 }
          : restoredScrollPosition?.kind === "message" && restoredIndex >= 0
            ? {
                atEnd: false,
                index: messageIndices[restoredIndex]!,
                viewOffset: restoredScrollPosition.offset,
              }
            : { atEnd: true };
  }
  // Manual navigation and accepted composer Enter are separate explicit intents.
  // Neither transcript arrivals nor generic sends can request this movement.
  const bottomRequest = store.transcriptInteraction.bottomRequestRevision;
  const enterRequest = store.transcriptInteraction.composerEnterRequestRevision;
  const handledBottomRequest = useRef(bottomRequest);
  const handledEnterRequest = useRef(enterRequest);
  useLayoutEffect(() => {
    if (
      handledBottomRequest.current === bottomRequest &&
      handledEnterRequest.current === enterRequest
    )
      return;
    handledBottomRequest.current = bottomRequest;
    handledEnterRequest.current = enterRequest;
    // A covered transcript must keep the row that owns the fullscreen reader mounted.
    if (!covered) {
      setRequestedStop(undefined);
      navigatorStore?.returnToRecent();
      followEnd();
    }
  }, [bottomRequest, enterRequest, covered, followEnd, navigatorStore]);
  const jumpVisible = (follow.jumpVisible || historical) && !covered;
  useEffect(() => {
    if (!jumpVisible || !scroller) return;
    onBottomNavigationChange?.({
      conversationId: store.id,
      jumpToBottom() {
        store.transcriptInteraction.returnToBottom();
        // The control disappears at its destination; keep keyboard scrolling
        // available instead of leaving focus on an unmounted button/the body.
        scroller.focus({ preventScroll: true });
      },
    });
    return () => onBottomNavigationChange?.(undefined);
  }, [jumpVisible, onBottomNavigationChange, scroller, store]);
  // Project task clicks rejoin the live end once their handoff is present.
  // This uses the same one-shot bottom intent as the reader's jump control.
  useLayoutEffect(() => {
    if (resultReveal?.position !== "bottom" || resultItemKey === undefined || !scroller || covered)
      return;
    store.transcriptInteraction.returnToBottom();
  }, [resultReveal, resultItemKey, scroller, covered, store]);
  // Other explicit reveals (such as global Cake Chat attention) still show the result's start.
  const revealedResult = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!resultReveal || resultReveal.position === "bottom") return;
    const revision = resultReveal.revision;
    const target = `${revision}:${resultItemKey}`;
    if (revealedResult.current === target) return;
    revealedResult.current = target;
    stopFollowing();
    if (resultItemKey === undefined) return;
    // Reader input ends the reveal (`onUserScroll`); until then a re-keyed result is shown again.
    const list = listRef.current;
    if (list)
      void list.scrollToKey({
        key: resultItemKey,
        animated: false,
        // Legend List otherwise bottom-aligns the last row, behind the composer dock.
        viewPosition: 0,
        viewOffset: revealMargin(list, resultItemKey),
      });
  }, [resultReveal, resultItemKey, stopFollowing]);
  const showsList =
    rowsShown.some((row) => !store.hideThinking || row.kind !== "reasoning") &&
    !(focused && items.length === 0);
  // Until the list has placed its content, its position says nothing about the reader.
  const [placed, setPlaced] = useState(false);
  // LegendList mounts the rows at zero opacity until it has measured and placed them.
  const placing = showsList && transcriptVisible && !covered && !placed;
  useLayoutEffect(
    () => (placing ? store.transcriptInteraction.beginPlacement() : undefined),
    [store, placing],
  );
  useEffect(() => {
    const list = listRef.current;
    if (!showsList || !list) return;
    const update = () => setPlaced(list.anchorVisibleContent({ hold: false }) !== undefined);
    update();
    const stop = list.getState().listen("readyToRender", update);
    return () => {
      stop();
      setPlaced(false);
    };
  }, [scroller, showsList]);
  // Each selection is revealed once, by its stable key. Arriving or streaming
  // messages cannot retarget it, and the selection pauses following.
  const selectedItemKey = selectedItemIndex >= 0 ? itemKeys[selectedItemIndex] : undefined;
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !scroller || !messageSelection || selectedItemKey === undefined) return;
    if (revealedSelectionRevision.current === messageSelection.revision) return;
    revealedSelectionRevision.current = messageSelection.revision;
    stopFollowing();
    const index = list.getState().indexByKey(selectedItemKey);
    if (index === undefined) return;
    // A followed link's row can virtualize away with the jump, dropping focus to the
    // document and out of this pane's keyboard selection. Keep it on the transcript.
    const focused = document.activeElement;
    if (
      messageSelection.origin === "navigation" &&
      focused !== scroller &&
      scroller.contains(focused)
    )
      scroller.focus({ preventScroll: true });
    // The composer dock overlays the bottom of the transcript.
    const dock =
      Number.parseFloat(getComputedStyle(scroller).getPropertyValue("--composer-dock-height")) || 0;
    const start = revealMargin(list, selectedItemKey);
    const end = dock + selectionRevealMargin;
    void revealTranscriptSelection(list, {
      index,
      key: selectedItemKey,
      start,
      end,
      toTop: messageSelection.origin === "keyboard",
    }).then(() => {
      if (list === listRef.current) revealInBackgroundWork(scroller, start, end);
    });
  }, [messageSelection, scroller, selectedItemKey, stopFollowing]);
  // Clicking anywhere outside the selected message ends the selection; clicks
  // inside it are left for actions on that message.
  useEffect(() => {
    if (selectedMessageId === undefined || !scroller) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Element &&
        scroller.contains(target) &&
        target.closest('[data-slot="transcript-item"][aria-current="true"]')
      )
        return;
      store.transcriptInteraction.clearMessageSelection();
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [scroller, selectedMessageId, store]);
  // Persist the reading position for session switches. This only records.
  const anchorIds = new Map(
    rows.map((row) => [
      row.key,
      { messageId: transcriptAnchorId(row.item), key: itemKeys[row.index]! },
    ]),
  );
  const currentAnchorIds = useRef(anchorIds);
  currentAnchorIds.current = anchorIds;
  const inWindow = Boolean(historical);
  // The list reports scrolling at most once per frame.
  const recordPosition = useCallback(() => {
    const list = listRef.current;
    const position = list && captureScrollPosition(list, currentAnchorIds.current);
    if (position && !inWindow) store.transcriptInteraction.setTranscriptScrollPosition(position);
  }, [store, inWindow]);
  // Rejoining the live chat moves nothing, so the list reports no scroll to record.
  const wasInWindow = useRef(inWindow);
  useEffect(() => {
    if (wasInWindow.current && !inWindow) recordPosition();
    wasInWindow.current = inWindow;
  }, [inWindow, recordPosition]);
  const reportedError = errorOverride ?? store.error;
  const errorKey = reportedError?.message ? footerNoticeKey(reportedError) : undefined;
  // A different notice, or none, forgets an earlier dismissal.
  useEffect(() => store.observeFooterNotice(errorKey), [store, errorKey]);
  const error: ChatTranscriptFooterError | undefined =
    errorKey && store.dismissedFooterNotice !== errorKey
      ? { ...reportedError, onDismiss: () => store.dismissFooterNotice(errorKey) }
      : undefined;
  const messageComments = behavior.messageComments;
  const openSelectionDraft = useCallback(
    (capture: TranscriptSelectionCapture) => {
      if (!messageComments || !sideChat) return;
      messageComments.prepareDraft(capture.selection);
      const draft = messageComments.draftChatStore;
      sideChat.open({
        key: `selection-draft:${store.id}`,
        title: "Side chat",
        eyebrow: () => "Selection",
        chatStore: draft,
        owned: () => messageComments.draftChatStore === draft,
      });
    },
    [messageComments, sideChat, store.id],
  );
  // An outgoing transcript can remain mounted but inert while navigation loads.
  const isCurrent = useCallback(
    () =>
      selectionOwner.active &&
      !store.signal.aborted &&
      Boolean(scroller?.isConnected && !scroller.closest("[inert]")),
    [scroller, selectionOwner, store],
  );
  const openAnnotation = useCallback(
    (capture: TranscriptSelectionCapture) =>
      setAnnotationDraft({ owner: selectionOwner, capture, isCurrent }),
    [selectionOwner, isCurrent],
  );
  const selectionOverlays = annotationDraft?.owner === selectionOwner && (
    <AnnotationDraftPopover
      anchor={annotationDraft.capture.rect}
      selection={annotationDraft.capture.selection}
      content={annotationDraft.capture.content}
      onAdd={(annotation) => {
        if (!annotationDraft.isCurrent()) return false;
        return annotationDraft.owner.store.addAnnotation(annotation);
      }}
      onClose={() =>
        setAnnotationDraft((current) => (current === annotationDraft ? undefined : current))
      }
    />
  );
  const renderItem = ({ item: row }: { item: TranscriptRow }) => {
    const { key, item, index, section } = row;
    if (row.kind === "section-space")
      return (
        <div
          aria-hidden
          className={
            section?.title && !section.sticky
              ? index === 0
                ? "h-px"
                : "h-4"
              : section?.expanded
                ? "h-8"
                : "h-1"
          }
          data-slot="task-section-space"
        />
      );
    if (row.kind === "section-end")
      return <div aria-hidden className="h-px" data-slot="task-section-end" />;
    if (row.kind === "task-heading" && !projectChat && section?.title && !section.todoId)
      return (
        <div data-slot="topic-section-header" className="mx-auto w-full max-w-3xl min-w-0 pb-3">
          <div className="group/task-heading flex items-center gap-1.5 border-b border-hairline-subtle/75 pb-2">
            <h3 className="min-w-0 text-sm leading-snug font-semibold wrap-anywhere">
              {section.title}
            </h3>
          </div>
        </div>
      );
    if (row.kind === "task-heading" && section) {
      const todos = behavior.todos;
      const title = section.title ?? section.fallbackTitle;
      const toggle = todos && (() => todos.toggleTranscriptSection(section.key, section.todoId));
      // A folded passage can have no mounted message rails. The heading itself
      // retains its task, with the saved passage title while lookup is pending.
      const topicId = section.todoId ? undefined : section.topic?.id;
      const convert =
        // A to-do needs a real name, which the agent gives the topic with its reply.
        title && topicId && !isTopicPlaceholder(title) && todos?.ownsConversation(store.id) ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={todos.busy || (store.streaming && section.key === sectionViews.at(-1)?.key)}
            onClick={() => void todos.convertTopic(topicId, title)}
            className="ml-auto h-6 shrink-0 gap-1 px-1.5 text-xs phone:min-w-11 text-muted-foreground hover:text-foreground"
          >
            <PlusIcon size={12} />
            <span data-slot="heading-action-label">Make to-do</span>
          </Button>
        ) : undefined;
      const fallback = title && (
        <MarginRail
          title={title}
          start
          showRail={false}
          label={
            <span
              className="grid size-6 shrink-0 place-items-center text-muted-foreground"
              role="img"
              aria-label={section.todoId ? "To-do" : "Topic"}
              data-tooltip={section.todoId ? "To-do" : "Topic"}
            >
              {section.todoId ? <TodoIcon /> : <ChatIcon />}
            </span>
          }
          completion={convert}
          expanded={section.expanded}
          onToggle={toggle}
        />
      );
      return (
        <div
          data-slot={section.todoId ? "task-section-header" : "topic-section-header"}
          data-transcript-item-index={index}
          data-transcript-section-anchor-id={messageAnchorId(item) ?? item.id}
          // Only a collapsed section disclosure removes the gap; the heading's label picker
          // popover trigger also carries aria-expanded (81947630).
          className={cn(
            "bg-background pb-3 has-[[data-slot=task-section-disclosure][aria-expanded=false]]:pb-0",
            // Headings share the header's row height, and join that row after the identity. There
            // they reach the header's buttons, also past the reading column; the rule does not.
            belowHeader &&
              "transcript-heading [&_[data-slot$=section-label]]:min-h-[calc(2.25rem+1px)] [&_[data-slot$=section-label]]:ps-(--heading-inset) [&_[data-slot$=section-label]]:pe-(--heading-end-inset) [&_[data-slot$=section-label]]:me-(--heading-end-outset)",
          )}
        >
          <div className="mx-auto w-full max-w-3xl min-w-0 [&_[data-slot=task-section-label]]:mb-0 [&_[data-slot=conversation-section-label]]:mb-0">
            {section.todoId && todos ? (
              <TaskSectionRail
                todoId={section.todoId}
                start
                headingOnly
                fallback={fallback}
                topicTitle={section.title}
                editable={todos.ownsConversation(store.id)}
                onFocusTodo={
                  projectChat && todos.ownsConversation(store.id)
                    ? (id) => {
                        // The sticky button unmounts when Focus removes the headings.
                        scroller?.focus({ preventScroll: true });
                        todos.selectConversation(id);
                      }
                    : undefined
                }
                todos={todos}
                expanded={section.expanded}
                onToggle={toggle}
              />
            ) : (
              fallback
            )}
          </div>
        </div>
      );
    }
    return (
      <FullscreenTranscriptContext value={fullscreenTranscript}>
        <SeenMessagesContext value={transcriptVisible && !covered ? navigatorStore : undefined}>
          <ChatTranscriptItem
            itemKey={key}
            item={item}
            index={index}
            arriving={isArriving(key)}
            errorFollowsUser={errorNoticeFollowsUser(items, index)}
            last={index === items.length - 1}
            selected={index === selectedItemIndex}
            // In All messages even the newest attributed answer needs an explicit
            // reply action: an ordinary send there has no selected task.
            behavior={
              item.id === latestMessageId && (focused || item.kind !== "text" || !item.taskTodoId)
                ? latestMessageBehavior
                : transcriptBehavior
            }
            loadingStartedAt={loadingStartedAt}
            taskSection={rowOwnsTodo(visibleIndices[index]!) ? section : undefined}
          />
        </SeenMessagesContext>
      </FullscreenTranscriptContext>
    );
  };
  // A covered transcript must keep the row that owns the fullscreen reader mounted.
  const edgesPaused = !transcriptVisible || covered || (showsList && items.length > 0 && !placed);
  const focusPage =
    focusHistory.page?.kind === "match" && !firstFocusPage ? focusHistory.page : undefined;
  const earlier = focused
    ? {
        page: focusPage,
        // An empty Focus says what it is checking.
        loading: focusHistory.loading && items.length > 0,
        error: focusHistory.error,
        onLoad: () => void focusPage?.apply(),
        onRetry: focusHistory.retry,
      }
    : historical
      ? {
          page: historical.cursor,
          loading: navigatorStore?.loading === "earlier",
          error: navigatorStore?.edgeErrors.earlier,
          onLoad: () => navigatorStore?.loadEarlier(),
        }
      : {
          page: history?.nextCursor,
          loading: history?.loading,
          error: history?.error,
          onLoad: () => void history?.load(),
        };
  const pagingError = earlier.error;
  const earlierEdge = (
    <HistoryEdge
      side="earlier"
      scroller={scroller}
      paused={
        edgesPaused ||
        (historical ? navigatorStore?.loading !== undefined : history?.awaitingInitialPage)
      }
      {...earlier}
    />
  );
  const hasLinkedSources = projectChat && focused && Boolean(behavior.todos?.focusedSources.length);
  const focusSources = hasLinkedSources && transcriptVisible && (
    <TodoFocusSources
      todos={behavior.todos!}
      sessionId={store.id}
      localEntries={
        new Set(
          items.flatMap((item) =>
            transcriptItemParts(item).flatMap((part) => {
              const id = focusEntryId(part);
              return id ? [id] : [];
            }),
          ),
        )
      }
      checkingEarlier={!items.length && Boolean(focusPending && !pagingError)}
      onOpenSourceLocation={behavior.openSourceLocation}
    />
  );
  const headerSpace = belowHeader && (
    <div aria-hidden className={chatHeaderSpaceClassName} data-slot="chat-header-space" />
  );
  return (
    <ConversationMarkdownProvider
      workspacePath={behavior.workspacePath}
      projectPath={behavior.projectPath}
      stateSessionId={behavior.messageReferenceSessionId}
    >
      <UpdateScopeContext value={focused ? "all" : "conversation"}>
        {behavior.showSelectionContextMenu && scroller && (
          <TranscriptSelectionActions
            key={store.id}
            store={store}
            ownerId={selectionOwnerId}
            isCurrent={isCurrent}
            annotating={Boolean(selectionOverlays)}
            showContextMenu={behavior.showSelectionContextMenu}
            onChat={messageComments && sideChat ? openSelectionDraft : undefined}
            onAnnotate={store.canAnnotate ? openAnnotation : undefined}
          />
        )}
        {selectionOverlays}
        {showsList ? (
          <div className="relative h-full min-h-0 min-w-0" onCopy={copyMessageReferences}>
            {!focused && navigatorStore && (
              <div
                className={cn(
                  "absolute start-10 z-20 max-w-sm",
                  belowHeader ? "top-12 touch:top-16" : "top-2",
                )}
              >
                <SectionIndexNotice navigator={navigatorStore} />
              </div>
            )}
            {indexedCount + localMarks.length > 0 && behavior.todos && navigatorStore && (
              <ScrollNavigator
                indexed={navigatorIndex?.marks ?? []}
                indexedCount={indexedCount}
                local={localMarks}
                activeRows={activeNavigatorRows}
                todos={behavior.todos}
                navigator={navigatorStore}
                listRef={listRef}
                scroller={scroller}
                lastItemKey={itemKeys.at(-1)!}
                lastStickyIndex={stickyIndices.at(-1)!}
                hasEarlier={hasEarlier}
                hasNewer={Boolean(historical)}
                onReaderScroll={resetNavigatorBrowsing}
                onJump={jumpFromNavigator}
              />
            )}
            <LegendList<TranscriptRow>
              ref={attachList}
              // Clicking the transcript focuses it (not the body) so its pane keeps
              // keyboard message selection and keyboard scrolling. Not a tab stop.
              tabIndex={-1}
              role="region"
              aria-label="Conversation"
              data-transcript-selection-owner={selectionOwnerId}
              data-transcript-loaded-parts={parts.length}
              className={cn(scrollerClassName, belowHeader && chatHeaderSurfaceClassName)}
              contentContainerClassName="transcript-content mx-auto w-full max-w-[75rem] min-w-0 px-12 in-[.chat-layout-compact]:px-4 phone:px-3"
              data={rows}
              // The list retains the actual header node, not a second overlay. Its
              // sticky origin is the transcript scrollport, below the workspace chrome.
              stickyHeaderIndices={stickyIndices}
              // Row inputs beyond the item (selection, behaviors, sections) change per render.
              extraData={renderItem}
              keyExtractor={(row) => row.key}
              itemsAreEqual={transcriptRowsMatch}
              getItemType={(row) =>
                row.kind === "message"
                  ? row.item.kind === "text"
                    ? row.item.role
                    : row.item.kind
                  : row.kind
              }
              renderItem={renderItem}
              recycleItems={false}
              estimatedItemSize={120}
              drawDistance={480}
              {...(opening.current?.atEnd === false
                ? {
                    initialScrollIndex: {
                      index: opening.current.index,
                      viewOffset: opening.current.viewOffset,
                    },
                  }
                : { initialScrollAtEnd: true })}
              maintainScrollAtEnd={follow.maintainScrollAtEnd}
              maintainScrollAtEndThreshold={0}
              maintainVisibleContentPosition={{ data: true, size: true }}
              onUserScroll={() => {
                navigatorTarget.current = undefined;
                resetNavigatorBrowsing.current?.();
                store.transcriptInteraction.cancelResultReveal();
              }}
              onScroll={() => {
                updateHeadingDock();
                recordPosition();
              }}
              onItemSizeChanged={follow.update}
              ListHeaderComponent={
                <>
                  {headerSpace}
                  {subjectHistory?.(scroller)}
                  {focusSources}
                  {earlierEdge}
                  <div
                    aria-hidden
                    className={
                      belowHeader ? "h-3" : "h-[42px] in-[.chat-layout-compact]:h-5 phone:h-5"
                    }
                    data-slot="transcript-top-space"
                  />
                </>
              }
              ListFooterComponent={
                <ChatTranscriptFooter
                  footer={
                    historical ? (
                      <HistoryEdge
                        side="newer"
                        scroller={scroller}
                        page={historical.newerCursor}
                        loading={navigatorStore?.loading === "newer"}
                        paused={edgesPaused || navigatorStore?.loading !== undefined}
                        error={navigatorStore?.edgeErrors.newer}
                        onLoad={() => navigatorStore?.loadNewer()}
                      />
                    ) : (
                      footer
                    )
                  }
                  error={historical ? undefined : error}
                />
              }
            />
          </div>
        ) : (
          <div
            ref={setScroller}
            tabIndex={-1}
            data-transcript-selection-owner={selectionOwnerId}
            className={cn(scrollerClassName, belowHeader && chatHeaderSurfaceClassName)}
          >
            {headerSpace}
            {earlierEdge}
            <Conversation
              className={cn(
                "px-6 pb-[210px] max-[620px]:px-4 phone:px-3",
                belowHeader ? "pt-3" : "pt-[42px] phone:pt-5",
              )}
            >
              {focused ? (
                <>
                  {focusSources}
                  {initialFocusError ? (
                    <Callout variant="error" role="alert">
                      {initialFocusError}
                    </Callout>
                  ) : !pagingError && focusPending && (firstFocusPage || !focusHistory.page) ? (
                    <p role="status" className="text-sm text-muted-foreground">
                      {initialFocusPending ? "Loading messages…" : "Checking earlier messages…"}
                    </p>
                  ) : !pagingError && !focusPending && !hasLinkedSources ? (
                    <p role="status" className="text-sm text-muted-foreground">
                      No messages tagged to this to-do.
                    </p>
                  ) : null}
                </>
              ) : subjectHistory ? (
                subjectHistory(scroller)
              ) : (
                empty
              )}
              {showAssistantLoading && <LoadingState startedAt={loadingStartedAt} />}
              {footer}
              {error?.message && (
                <ErrorNotice
                  title={error.title ?? "Operation failed"}
                  message={error.message}
                  details={error.details}
                  onDismiss={error.onDismiss}
                  onRetry={store.openingFailed ? () => store.retryOpening() : undefined}
                />
              )}
            </Conversation>
          </div>
        )}
      </UpdateScopeContext>
    </ConversationMarkdownProvider>
  );
});
