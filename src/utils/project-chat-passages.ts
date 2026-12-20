import { PROJECT_CHAT_TOPIC_TURNS } from "../contracts/cake-chats/project-chat-topic";
import type { PassageFact } from "../contracts/cake-chats/project-chat-sections";
import type { TranscriptItem } from "./chat-transcript-items";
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

/** Shared by the body projection and the durable index; neither owns section policy. */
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
  const title = text
    ? transcriptTitle(text.text) ||
      transcriptTitle(text.userContent?.find((part) => part.kind === "attachment")?.name ?? "") ||
      "Shared content"
    : item.kind === "context"
      ? transcriptTitle(item.text) || transcriptTitle(item.title) || "Shared context"
      : item.kind === "tool"
        ? transcriptTitle(item.name) || "Tool activity"
        : item.kind === "attachment"
          ? transcriptTitle(item.name) || "Shared attachment"
          : item.kind === "loading-state"
            ? "Preparing reply"
            : "Project activity";
  const inputId =
    human || reply ? (text?.projectChatInput?.id ?? (human ? item.entryId : undefined)) : undefined;
  const todoId = marker ? item.taskTodoId : human || reply ? text?.taskTodoId : undefined;
  return {
    anchor,
    kind,
    title,
    ...(inputId ? { inputId } : null),
    ...(todoId ? { todoId } : null),
    ...((human || reply) && (text?.deliveryState || text?.taskAttributionPending)
      ? { pending: true as const }
      : null),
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
    inputIds?: readonly string[];
  }[] = [];
  let startIndex = 0;
  let todoId: string | undefined;
  let title = "";
  let turns = 0;
  let reports = 0;
  let inputs: string[] = [];
  let convertible = true;
  let atEdge = hasEarlier;
  let discussion = false;
  const finish = (end: number) => {
    if (end <= startIndex) return;
    stops.push({
      index: startIndex,
      row: items[startIndex]!,
      todoId,
      title,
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
    if (!index || change || recover) {
      if (!recover) {
        finish(index);
        startIndex = index;
      }
      todoId = next;
      title = (edge && item.edgeTitle) || item.title;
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
