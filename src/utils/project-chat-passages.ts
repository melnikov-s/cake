import {
  PROJECT_CHAT_TOPIC_TURNS,
  type MessageTopic,
} from "../contracts/cake-chats/project-chat-topic";
import type { PassageFact } from "../contracts/cake-chats/project-chat-sections";
import type { TranscriptItem } from "./chat-transcript-items";
import {
  isTopicPlaceholder,
  PENDING_TOPIC_TITLE,
  turnTime,
  UNKNOWN_TODO_TITLE,
  untitledHistoryTitle,
} from "./topic-title";
import { transcriptTitle } from "./transcript-title";

export function isTranscriptHumanTurn(
  item: TranscriptItem,
): item is Extract<TranscriptItem, { kind: "text" }> & { role: "user" } {
  return (
    item.kind === "text" &&
    item.role === "user" &&
    !item.crossSession &&
    !item.subagentReport &&
    !item.agentSource &&
    !item.scheduled
  );
}

/** Shared by the body projection and the durable index; neither owns section policy.
 * A row's own words are never a heading: `title` is what to show until a real one exists. */
export function passageFact(item: TranscriptItem, anchor = item.id): PassageFact {
  const text = item.kind === "text" ? item : undefined;
  const human = isTranscriptHumanTurn(item);
  const marker = item.kind === "context" && !!item.taskTodoId;
  const reply =
    text?.role === "assistant" && !text.crossSession && !text.subagentReport && !text.agentSource;
  const kind = marker
    ? "marker"
    : human
      ? "human"
      : reply
        ? "reply"
        : text
          ? "incoming"
          : "activity";
  const inputId =
    human || reply ? (text?.projectChatInput?.id ?? (human ? item.entryId : undefined)) : undefined;
  const todoId = marker ? item.taskTodoId : human || reply ? text?.taskTodoId : undefined;
  const pending = (human || reply) && Boolean(text?.deliveryState || text?.taskAttributionPending);
  const title = text
    ? !human && !reply
      ? "Session updates"
      : todoId && !pending
        ? UNKNOWN_TODO_TITLE
        : untitledHistoryTitle(turnTime(text))
    : marker
      ? transcriptTitle(item.text) || UNKNOWN_TODO_TITLE
      : item.kind === "context"
        ? transcriptTitle(item.title) || "Shared context"
        : item.kind === "tool"
          ? transcriptTitle(item.name) || "Tool activity"
          : item.kind === "attachment"
            ? transcriptTitle(item.name) || "Shared attachment"
            : item.kind === "loading-state"
              ? "Preparing reply"
              : "Project activity";
  return {
    anchor,
    kind,
    title,
    ...(inputId ? { inputId } : null),
    ...(todoId ? { todoId } : null),
    ...(pending ? { pending: true as const } : null),
    // Copied: the renderer updates a message's own topic object in place.
    ...(text?.topic && !todoId ? { topic: { ...text.topic } } : null),
  };
}

export interface PassageStep extends PassageFact {
  /** Display-only recovery for the first original visible in a sliced page. */
  edgeTitle?: string;
  earlierIds?: readonly string[];
  exactReply?: boolean;
  linkedTodo?: string | undefined;
}

/** One transition per row that can affect a passage; emits just the boundaries. */
export function passageBoundaries<T extends PassageStep>(items: readonly T[], hasEarlier = false) {
  const stops: {
    index: number;
    row: T;
    todoId: string | undefined;
    title: string;
    topic?: MessageTopic;
    inputIds?: readonly string[];
  }[] = [];
  let startIndex = 0;
  let todoId: string | undefined;
  let title = "";
  let waiting = false;
  let turns = 0;
  let reports = 0;
  let inputs: string[] = [];
  let convertible = true;
  let atEdge = hasEarlier;
  let discussion = false;
  const finish = (end: number) => {
    if (end <= startIndex) return;
    const row = items[startIndex]!;
    stops.push({
      index: startIndex,
      row,
      todoId,
      // Only the newest message can still be waiting for its reply to place it.
      title: waiting && end === items.length ? PENDING_TOPIC_TITLE : title,
      ...(row.topic && !todoId ? { topic: row.topic } : null),
      ...(!todoId && convertible && inputs.length ? { inputIds: inputs } : null),
    });
  };
  items.forEach((item, index) => {
    const { kind, pending } = item;
    const human = kind === "human";
    const reply = kind === "reply";
    const marker = kind === "marker";
    const incoming = kind === "incoming";
    const edge = atEdge && (human || reply);
    const exactReply = reply && (item.inputId || item.todoId || item.exactReply || pending);
    let next = todoId;
    if (marker) next = item.todoId;
    else if (human || exactReply) next = pending ? undefined : item.todoId;
    else if (!discussion) next = item.linkedTodo;
    if (human || marker || reply) discussion = true;
    const change =
      next !== todoId ||
      (!next && human && (item.newTopic || turns === 0 || turns >= PROJECT_CHAT_TOPIC_TURNS)) ||
      (!next && incoming && reports >= PROJECT_CHAT_TOPIC_TURNS);
    const recover = edge && reply && startIndex === 0 && !todoId;
    // A long discussion splits by length, not by subject: it keeps its title.
    const split = index > 0 && !next && next === todoId && human && turns > 0 && !item.newTopic;
    if (!index || change || recover) {
      if (!recover) {
        finish(index);
        startIndex = index;
      }
      todoId = next;
      // Untitled history is told apart by date, so each part of it keeps its own.
      if (!split || isTopicPlaceholder(title)) title = (edge && item.edgeTitle) || item.title;
      waiting = !split && pending === true;
      inputs = edge ? [...(item.earlierIds ?? [])] : [];
      turns = inputs.length;
      reports = 0;
      convertible = true;
    }
    if (human || marker || reply) atEdge = false;
    if (incoming && !turns) reports++;
    if (!todoId && (human || (edge && reply && item.inputId))) {
      turns++;
      if (pending || !item.inputId || !/^[1-9]\d*$/.test(item.inputId)) convertible = false;
      else inputs.push(item.inputId);
    }
  });
  finish(items.length);
  return stops;
}
