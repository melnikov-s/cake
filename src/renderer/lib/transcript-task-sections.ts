import type { TranscriptItem } from "../components/chat-transcript-items";

import { transcriptTitle } from "../../utils/transcript-title";

interface TopicSection {
  todoId: string | undefined;
  start: boolean;
  startIndex: number;
  /** A conversational heading. Legacy to-do headings have no title override. */
  title?: string;
}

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

/** A loaded topic starts only at its original turn. A sliced-in continuation is not a new topic. */
export function transcriptTopicSections(
  items: readonly TranscriptItem[],
  legacy: readonly (TopicSection | undefined)[] | undefined,
  hasEarlier: boolean,
): (TopicSection | undefined)[] {
  const sections: (TopicSection | undefined)[] = [];
  let firstHuman = !hasEarlier;
  let tracked = false;
  let topic: { title: string; startIndex: number; todoIds: Set<string> } | undefined;
  const finish = () => {
    if (!topic) return;
    const { title, startIndex, todoIds } = topic;
    const todoId = todoIds.size === 1 ? todoIds.values().next().value : undefined;
    for (let i = startIndex; i < sections.length; i++)
      sections[i] = { title, startIndex, todoId, start: i === startIndex };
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
      topic = { title, startIndex: index, todoIds: new Set(explicitTodo ? [explicitTodo] : []) };
      firstHuman = false;
    }
    if (topic && human && !item.taskAttributionPending && item.taskTodoId)
      topic.todoIds.add(item.taskTodoId);
    const historical = !tracked && legacy?.[index]?.todoId ? legacy[index] : undefined;
    sections.push(
      !topic && firstHuman && human && !historical
        ? {
            title: transcriptTitle(item.text) || "Conversation",
            startIndex: index,
            start: true,
            todoId: undefined,
          }
        : historical,
    );
    if (human) firstHuman = false;
  });
  finish();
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
