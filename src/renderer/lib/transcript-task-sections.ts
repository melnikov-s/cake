import type { TranscriptItem } from "../../utils/chat-transcript-items";

import {
  isTranscriptHumanTurn,
  passageBoundaries,
  passageFact,
} from "../../utils/project-chat-passages";
export { isTranscriptHumanTurn } from "../../utils/project-chat-passages";
import type { MessageTopic } from "../../contracts/cake-chats/project-chat-topic";

export interface TopicSection {
  todoId: string | undefined;
  start: boolean;
  startIndex: number;
  /** A conversational heading. Legacy to-do headings have no title override. */
  title?: string;
  /** Display-only fallback when the linked item isn't in the open list. */
  fallbackTitle?: string;
  inputIds?: readonly string[];
  /** The durable topic behind this heading, when it can be closed or reopened. */
  topic?: MessageTopic;
}

/** A loaded topic starts only at its original turn. A sliced-in continuation is not a new topic. */
export function transcriptTopicSections(
  items: readonly TranscriptItem[],
  legacy: readonly (TopicSection | undefined)[] | undefined,
): (TopicSection | undefined)[] {
  const sections: (TopicSection | undefined)[] = [];
  let tracked = false;
  let topic:
    | { title: string; startIndex: number; todoIds: Set<string>; durable: MessageTopic | undefined }
    | undefined;
  const finish = () => {
    if (!topic) return;
    const { title, startIndex, todoIds, durable } = topic;
    const todoId = todoIds.size === 1 ? todoIds.values().next().value : undefined;
    for (let i = startIndex; i < sections.length; i++)
      sections[i] = {
        title,
        startIndex,
        todoId,
        start: i === startIndex,
        ...(durable && !todoId ? { topic: durable } : null),
      };
  };
  items.forEach((item, index) => {
    const human = isTranscriptHumanTurn(item);
    if (item.kind === "text" && item.topicTitle !== undefined) tracked = true;
    // Opening an explicit task discussion is navigation initiated by the user;
    // its original, already-titled marker is not background activity.
    const explicitTodo = item.kind === "context" ? item.taskTodoId : undefined;
    const title = human
      ? (item.topicTitle ?? undefined)
      : explicitTodo && item.kind === "context"
        ? item.text
        : undefined;
    if (title) {
      finish();
      topic = {
        title,
        startIndex: index,
        todoIds: new Set(explicitTodo ? [explicitTodo] : []),
        durable: item.kind === "text" && item.topic ? { ...item.topic } : undefined,
      };
    }
    if (topic && human && !item.taskAttributionPending && item.taskTodoId)
      topic.todoIds.add(item.taskTodoId);
    // Without a real title there is no heading. The message is right there to read.
    sections.push(!tracked && legacy?.[index]?.todoId ? legacy[index] : undefined);
  });
  finish();
  return sections;
}

/** Project Chat titles every loaded row, recovering the owner at a page edge. */
export function projectChatPassages(
  items: readonly TranscriptItem[],
  hasEarlier: boolean,
  sources?: readonly { todoId: string | undefined }[],
) {
  const stops = passageBoundaries(
    items.map((item, index) => {
      const fact = passageFact(item);
      const original =
        (fact.kind === "human" || fact.kind === "reply") && item.kind === "text"
          ? item.projectChatInput
          : undefined;
      const topic = item.kind === "text" && item.topicTitle?.trim();
      return {
        ...fact,
        ...(topic ? { title: topic, newTopic: true as const } : null),
        exactReply: item.kind === "text" && item.taskTodoId !== undefined,
        ...(original?.title ? { edgeTitle: original.title } : null),
        ...(original?.earlierIds ? { earlierIds: original.earlierIds } : null),
        linkedTodo: sources?.[index]?.todoId,
      };
    }),
    hasEarlier,
  );
  const sections: TopicSection[] = [];
  stops.forEach((stop, i) => {
    const { index: startIndex, todoId, title, inputIds, topic } = stop;
    const end = stops[i + 1]?.index ?? items.length;
    for (let index = startIndex; index < end; index++) {
      const start = index === startIndex;
      sections.push({
        start,
        startIndex,
        todoId,
        ...(todoId ? { fallbackTitle: title } : { title }),
        ...(start && inputIds ? { inputIds } : null),
        ...(topic ? { topic } : null),
      });
    }
  });
  return sections;
}

/** Contiguous task attribution, not a regrouped/reordered transcript. */
export function transcriptTaskSections(
  items: readonly TranscriptItem[],
  linkedTodo?: (item: TranscriptItem) => string | undefined,
) {
  let discussion: string | undefined;
  let current: string | undefined;
  let exactReplies = false;
  const attributions: (string | undefined)[] = [];
  items.forEach((item) => {
    const linked = linkedTodo?.(item);
    const incoming =
      (item.kind === "text" &&
        Boolean(item.crossSession || item.subagentReport || item.agentSource)) ||
      (item.kind === "tool" && Boolean(item.messageReference));
    const human = item.kind === "text" && item.role === "user" && !incoming;
    if (human) {
      // Human turns require their own decision. Source links (including focus
      // matches) are not attribution, even when per-turn metadata is absent.
      discussion =
        item.deliveryState || item.taskAttributionPending
          ? undefined
          : (item.taskTodoId ?? undefined);
      exactReplies = false;
    } else if (item.kind === "context" && item.taskTodoId) {
      discussion = item.taskTodoId;
      exactReplies = true;
    } else if (item.kind === "skill") {
      discussion = undefined;
      exactReplies = false;
    } else if (
      item.kind === "text" &&
      item.role === "assistant" &&
      !incoming &&
      (exactReplies || item.taskTodoId !== undefined || item.taskAttributionPending)
    ) {
      // Durable replies supply their own identity, even when a marker is off-page.
      // An unattributed response must not borrow that reply's task.
      discussion = item.taskAttributionPending ? undefined : (item.taskTodoId ?? undefined);
      exactReplies = true;
    }
    // A source card owns only its row, not the next conversational response.
    // Unknown/ambiguous sources interrupt the rail rather than borrowing its identity.
    attributions.push(!human && (incoming || linked) ? linked : discussion);
  });
  let startIndex = 0;
  const sections = attributions.map((todoId, index) => {
    const previous = current;
    current = todoId;
    if (current !== previous) startIndex = index;
    return { todoId: current, start: Boolean(current && current !== previous), startIndex };
  });
  return { sections };
}
