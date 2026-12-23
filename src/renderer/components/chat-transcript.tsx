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
  type RefObject,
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
  transcriptAnchorId,
  transcriptItemParts,
  type TranscriptContentPart,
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
  isTranscriptHumanTurn,
  projectChatPassages,
  transcriptTaskSections,
  transcriptTopicSections,
} from "../lib/transcript-task-sections";
import { ScrollNavigator, type ScrollNavigatorMark } from "./scroll-navigator";
import { copyModelReferences } from "../lib/selected-text";
import { revealTranscriptSelection } from "../lib/transcript-selection-reveal";
import {
  transcriptPresentationRows,
  transcriptRowsEqual,
  type TranscriptPresentationRow,
} from "../lib/transcript-presentation-rows";
import { cn } from "../lib/utils";
import { chatHeaderSpaceClassName } from "./chat-header";
import { TaskSectionRail } from "./task-section-rail";
import { TopicStateAction } from "./topic-state-action";
import { isTopicPlaceholder } from "../../utils/topic-title";
import { TodoFocusSources } from "./todo-focus-sources";
import { SharedTodoFocus } from "./shared-todo-focus";
import { useFocusHistory } from "./use-focus-history";
import { focusEntryId, todoMessageMatches } from "../lib/todo-message-matches";
import { resultTodoOrigin, referenceTodoOrigin } from "../../utils/result-todo-origin";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
  isProjectChatSessionId,
  cakeChatSideChatParentId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { useArrivals } from "../hooks/use-arrivals";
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
  const todo = todos?.focusedItems[0];
  if (todos?.ownsConversation(props.store.id) && scope && todo)
    return (
      <SharedTodoFocus
        key={JSON.stringify([props.store.id, scope, todo.id])}
        store={props.store}
        todos={todos}
        scope={scope}
        todo={todo}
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
  footer,
  error: errorOverride,
  annotationSubmitFocusRef,
  onBottomNavigationChange,
  belowHeader = false,
}: {
  store: ChatStore;
  /** The chat shows its header over the top of this transcript. */
  belowHeader?: boolean;
  behavior?: ChatTranscriptBehavior;
  empty?: ReactNode;
  footer?: ReactNode;
  error?: { message: string; details?: string; title?: string };
  annotationSubmitFocusRef?: RefObject<HTMLElement | null>;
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
  const matchingParts = focused
    ? store.parts.filter((part) =>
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
  const historical = !focused ? navigatorStore?.window : undefined;
  const parts = focused ? store.parts : store.transcriptParts;
  const loadingStartedAt = store.transcriptInteraction.loadingStartedAt;
  const visibleParts = store.hideThinking
    ? parts.filter((part) => part.kind !== "reasoning")
    : parts;
  const showAssistantLoading =
    !historical &&
    (!focused || matchingParts.some((part) => part.taskFocus?.active)) &&
    chatWorkIsActive(
      parts,
      store.streaming,
      store.submitting,
      Boolean(
        behavior.waitingForUser || behavior.interviews?.some((interview) => interview.requested),
      ),
    );
  const groupedParts = groupTranscriptParts(parts);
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
    if (item.kind === "activity-group" || item.kind === "side-chat-import")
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
  const facts = navigatorStore?.facts;
  const sourceFacts = useMemo(() => facts?.filter((fact) => fact.source), [facts]);
  // Read source ownership outside memo so only source-link changes rebuild the index.
  const sourceOwners = JSON.stringify(
    sourceFacts?.flatMap(({ anchor, source }) => {
      const owners = source && behavior.todos?.itemsForResult(source);
      return owners?.length === 1 ? [[anchor, owners[0]!.id]] : [];
    }) ?? [],
  );
  const navigatorIndex = useMemo(
    () =>
      facts?.length
        ? createProjectChatScrollNavigator(facts, new Map<string, string>(JSON.parse(sourceOwners)))
        : undefined,
    [facts, sourceOwners],
  );
  const historicalSections =
    historical && navigatorIndex ? historicalPassages(navigatorIndex, allItems) : undefined;
  const sections = projectChat
    ? (historicalSections?.sections ??
      projectChatPassages(allItems, hasEarlier, taskSections?.sections))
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
  const revealIndex = revealMessageId
    ? allItems.findIndex((item) =>
        transcriptItemParts(item).some((part) => part.id === revealMessageId),
      )
    : -1;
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
    if (!focused || item.kind !== "side-chat-import") return item;
    // Group containers must not leak their untagged siblings into focused chat.
    return {
      ...item,
      parts: item.parts
        .filter((part) => matchedPartIds.has(part.id))
        .map((part: TranscriptContentPart) =>
          "userContent" in part
            ? {
                ...part,
                userContent: part.userContent?.filter((content) => matchedPartIds.has(content.id)),
              }
            : part,
        ),
    };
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
  // The header yields its surface to a pinned heading. This follows the list's own
  // signal without rendering the transcript as headings pass.
  const rowCount = rows.length;
  useLayoutEffect(() => {
    const list = listRef.current;
    const chat = scroller?.closest('[data-slot="chat"]');
    if (!belowHeader || !list || !chat) return;
    const update = () => {
      const { activeStickyIndex, data } = list.getState();
      // SAFETY: this ref belongs exclusively to LegendList<TranscriptRow> below.
      const row = data[activeStickyIndex] as TranscriptRow | undefined;
      chat.toggleAttribute("data-heading-pinned", row?.kind === "task-heading");
    };
    update();
    const stop = list.getState().listen("activeStickyIndex", update);
    return () => {
      stop();
      chat.removeAttribute("data-heading-pinned");
    };
  }, [belowHeader, rowCount, scroller]);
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
    for (const rowIndex of stickyIndices) {
      const { kind, section, item, index } = rows[rowIndex]!;
      if (kind !== "task-heading" || !section) continue;
      const anchor = transcriptAnchorId(item);
      const title = section.title ?? section.fallbackTitle;
      if (!anchor || !title) continue;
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
          : !isTranscriptHumanTurn(item) && (item.kind !== "context" || !item.taskTodoId))
      ) {
        activeNavigatorRows.push({ rowIndex, index: prefix - 1 });
        continue;
      }
      headingByAnchor.set(anchor, rowIndex);
      activeNavigatorRows.push({ rowIndex, index: indexedCount + localMarks.length });
      localMarks.push({ anchor, title, todoId: section.todoId });
    }
  }
  useLayoutEffect(() => {
    // Follow an explicit result request in the live/paged transcript, not a detached window.
    if (resultReveal && historical && !presentedFullscreens) navigatorStore?.returnToRecent();
  }, [resultReveal, historical, presentedFullscreens, navigatorStore]);
  const resultItemIndex = resultPartId
    ? items.findIndex((item) => transcriptItemParts(item).some((part) => part.id === resultPartId))
    : -1;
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
  const selectedItemIndex = selectedMessageId
    ? items.findIndex((item) =>
        transcriptItemParts(item).some((part) => part.id === selectedMessageId),
      )
    : -1;
  const navigationItemIndex = messageSelection?.origin === "navigation" ? selectedItemIndex : -1;
  const selecting = selectedMessageId !== undefined;
  const covered = presentedFullscreens > 0;
  useTranscriptScrollbar(covered ? null : scroller);
  // The only place that decides when new output moves the viewport.
  const follow = useTranscriptFollow({
    list: listRef,
    scroller,
    paused: selecting || covered || Boolean(historical),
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
    if (historical && store.parts.some((part) => part.id === mark.anchor))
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
  // Earlier pages load only when the reader scrolls toward the start, one page
  // per approach; layout, streaming and short transcripts never page by themselves.
  const readerApproached = useRef(false);
  const loadEarlier = useCallback(() => {
    const history = store.history;
    if (!readerApproached.current) return;
    readerApproached.current = false;
    if (focused) {
      if (focusHistory.page?.kind === "match") focusHistory.page.apply();
    } else if (navigatorStore?.window) {
      if (!navigatorStore.error) navigatorStore.loadEarlier();
    } else if (history?.hasMore && !history.loading && !history.error) void history.load();
  }, [store, focused, focusHistory.page, navigatorStore]);
  useEffect(() => {
    if (!scroller) return;
    // Scrolling up at the very top moves nothing, so the list reports no reader scroll.
    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY >= 0 || scroller.scrollTop > 1) return;
      readerApproached.current = true;
      loadEarlier();
    };
    scroller.addEventListener("wheel", handleWheel, { passive: true });
    return () => scroller.removeEventListener("wheel", handleWheel);
  }, [loadEarlier, scroller]);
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
    void revealTranscriptSelection(list, {
      index,
      key: selectedItemKey,
      start: revealMargin(list, selectedItemKey),
      end: dock + selectionRevealMargin,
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
  // The list reports scrolling at most once per frame.
  const recordPosition = useCallback(() => {
    const list = listRef.current;
    const position = list && captureScrollPosition(list, currentAnchorIds.current);
    if (position && !historical) store.transcriptInteraction.setTranscriptScrollPosition(position);
  }, [store, historical]);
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
      submitFocusRef={annotationSubmitFocusRef}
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
            {section.topic && (
              <TopicStateAction
                topic={section.topic}
                title={section.title}
                store={store.transcriptInteraction}
              />
            )}
          </div>
        </div>
      );
    if (row.kind === "task-heading" && section) {
      const todos = behavior.todos;
      const title = section.title ?? section.fallbackTitle;
      const toggle = todos && (() => todos.toggleTranscriptSection(section.key, section.todoId));
      // A folded passage can have no mounted message rails. The heading itself
      // retains its task, with the saved passage title while lookup is pending.
      const state = title && !section.todoId && section.topic && (
        <TopicStateAction topic={section.topic} title={title} store={store.transcriptInteraction} />
      );
      const inputIds = section.todoId ? undefined : section.inputIds;
      const convert =
        title && todos && inputIds && todos.ownsConversation(store.id) ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={todos.busy || (store.streaming && section.key === sectionViews.at(-1)?.key)}
            onClick={() =>
              void todos.convertTopic(isTopicPlaceholder(title) ? undefined : title, inputIds)
            }
            className="ml-auto h-6 shrink-0 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground"
          >
            <PlusIcon size={12} />
            Make to-do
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
              title={section.todoId ? "To-do" : "Topic"}
            >
              {section.todoId ? <TodoIcon /> : <ChatIcon />}
            </span>
          }
          completion={
            (state || convert) && (
              <>
                {state}
                {convert ?? <span aria-hidden className="ml-auto" />}
              </>
            )
          }
          expanded={section.expanded}
          onToggle={toggle}
        />
      );
      return (
        <div
          data-slot={section.todoId ? "task-section-header" : "topic-section-header"}
          data-transcript-item-index={index}
          data-transcript-section-anchor-id={transcriptAnchorId(item) ?? item.id}
          // Only a collapsed section disclosure removes the gap; the heading's label picker
          // popover trigger also carries aria-expanded (81947630).
          className={cn(
            "bg-background/88 backdrop-blur-md pb-3 has-[[data-slot=task-section-disclosure][aria-expanded=false]]:pb-0",
            // Headings share the header's row height. The list makes only the pinned row's
            // container sticky; start that one after the identity.
            belowHeader &&
              "[&_[data-slot$=section-label]]:min-h-[calc(2.25rem+1px)] in-[[style*='position:_sticky']]:[&_[data-slot$=section-label]]:ps-(--chat-identity-width)",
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
        {projectChat &&
          section?.todoId &&
          section.expanded &&
          isTranscriptHumanTurn(item) &&
          item.topicTitle &&
          item.topicTitle !==
            (availableTodos?.get(section.todoId)?.title ?? section.fallbackTitle) && (
            <h3
              data-slot="topic-section-header"
              className="mx-auto w-full max-w-3xl min-w-0 pb-3 text-sm leading-snug font-semibold wrap-anywhere"
            >
              {item.topicTitle}
            </h3>
          )}
        <ChatTranscriptItem
          itemKey={key}
          item={item}
          index={index}
          arriving={isArriving(key)}
          errorFollowsUser={errorNoticeFollowsUser(items, index)}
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
      </FullscreenTranscriptContext>
    );
  };
  const pagingError = focused
    ? focusHistory.error
    : historical
      ? navigatorStore?.error
      : history?.error;
  const earlier = focused
    ? focusHistory.page?.kind === "match" && !firstFocusPage
    : historical
      ? historical.cursor
      : history?.hasMore;
  const historyHeader = (earlier || pagingError) && (
    <div className="grid min-h-10 justify-items-center gap-2 px-6 py-2">
      {earlier && (
        <span role="status" className="text-xs text-muted-foreground" aria-live="polite">
          {(historical ? navigatorStore?.loading : history?.loading)
            ? "Loading earlier messages…"
            : "Earlier messages"}
        </span>
      )}
      {focused && earlier && !pagingError && (
        <Button variant="ghost" size="sm" onClick={focusHistory.page?.apply}>
          Show more
        </Button>
      )}
      {pagingError && (
        <>
          <Callout variant="error">{pagingError}</Callout>
          <Button
            variant="ghost"
            size="sm"
            disabled={history?.loading}
            onClick={() =>
              focused
                ? focusHistory.retry()
                : historical
                  ? navigatorStore?.loadEarlier()
                  : void history?.load()
            }
          >
            Retry loading earlier messages
          </Button>
        </>
      )}
    </div>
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
  const showsList = visibleParts.length > 0 && !(focused && items.length === 0);
  return (
    <ConversationMarkdownProvider
      workspacePath={behavior.workspacePath}
      projectPath={behavior.projectPath}
      stateSessionId={behavior.messageReferenceSessionId}
    >
      {behavior.showSelectionContextMenu && scroller && (
        <TranscriptSelectionActions
          key={store.id}
          store={store}
          ownerId={selectionOwnerId}
          isCurrent={isCurrent}
          showContextMenu={behavior.showSelectionContextMenu}
          onChat={messageComments && sideChat ? openSelectionDraft : undefined}
          onAnnotate={store.canAnnotate ? openAnnotation : undefined}
        />
      )}
      {selectionOverlays}
      {showsList ? (
        <div className="relative h-full min-h-0 min-w-0" onCopy={copyModelReferences}>
          {!focused && (navigatorStore?.indexError || navigatorStore?.error) && (
            <div
              className={cn("absolute start-10 z-20 max-w-sm", belowHeader ? "top-12" : "top-2")}
            >
              <Callout variant="error" role="alert">
                {navigatorStore.error ?? navigatorStore.indexError}
                {navigatorStore.indexError && (
                  <Button size="sm" variant="ghost" onClick={() => navigatorStore.refreshIndex()}>
                    Retry section index
                  </Button>
                )}
              </Callout>
            </div>
          )}
          {indexedCount + localMarks.length > 0 && behavior.todos && (
            <ScrollNavigator
              indexed={navigatorIndex?.marks ?? []}
              indexedCount={indexedCount}
              local={localMarks}
              activeRows={activeNavigatorRows}
              todos={behavior.todos}
              listRef={listRef}
              scroller={scroller}
              lastItemKey={itemKeys.at(-1)!}
              lastStickyIndex={stickyIndices.at(-1)!}
              hasEarlier={hasEarlier}
              hasNewer={navigatorStore?.hasNewer ?? false}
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
            className={scrollerClassName}
            contentContainerClassName="transcript-content mx-auto w-full max-w-[75rem] min-w-0 px-6 pe-12 max-[620px]:ps-4 in-[.chat-layout-compact]:pe-4"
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
              readerApproached.current = true;
              store.transcriptInteraction.cancelResultReveal();
            }}
            onStartReached={loadEarlier}
            onScroll={recordPosition}
            onItemSizeChanged={follow.update}
            ListHeaderComponent={
              <>
                {headerSpace}
                {historyHeader}
                {focusSources}
                <div
                  aria-hidden
                  className={belowHeader ? "h-3" : "h-[42px] in-[.chat-layout-compact]:h-5"}
                  data-slot="transcript-top-space"
                />
              </>
            }
            ListFooterComponent={
              <ChatTranscriptFooter
                footer={
                  historical?.newerCursor ? (
                    <div className="grid justify-items-center px-6 py-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={navigatorStore?.loading}
                        onClick={() => navigatorStore?.loadNewer()}
                      >
                        {navigatorStore?.loading ? "Loading messages…" : "Load newer messages"}
                      </Button>
                    </div>
                  ) : historical ? undefined : (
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
          className={scrollerClassName}
        >
          {headerSpace}
          {historyHeader}
          <Conversation
            className={cn("px-6 pb-[210px] max-[620px]:px-4", belowHeader ? "pt-3" : "pt-[42px]")}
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
              />
            )}
          </Conversation>
        </div>
      )}
    </ConversationMarkdownProvider>
  );
});
