import type { UiPart } from "../../contracts/conversations/session-contract";
import type { TranscriptItem } from "../../utils/chat-transcript-items";

import { isTranscriptHumanTurn } from "../../utils/chat-transcript-items";
import {
  PENDING_TOPIC_TITLE,
  turnTime,
  UNKNOWN_TODO_TITLE,
  UNTITLED_TOPIC_TITLE,
  untitledHistoryTitle,
} from "../../utils/topic-title";
import type { MessageTopic } from "../../contracts/cake-chats/project-chat-topic";

export interface TopicSection {
  todoId: string | undefined;
  start: boolean;
  startIndex: number;
  /** A conversational heading. Legacy to-do headings have no title override. */
  title?: string;
  /** Display-only fallback when the linked item isn't in the open list. */
  fallbackTitle?: string;
  /** The topic behind this heading, which can become a to-do. */
  topic?: MessageTopic;
}

/** A loaded topic starts only at its original turn. A sliced-in continuation is not a new topic. */
export function transcriptTopicSections(
  items: readonly TranscriptItem[],
  legacy: readonly (TopicSection | undefined)[] | undefined,
): (TopicSection | undefined)[] {
  const sections: (TopicSection | undefined)[] = [];
  let tracked = false;
  let topic: { title: string; startIndex: number; todoIds: Set<string> } | undefined;
  const finish = () => {
    if (!topic) return;
    const { title, startIndex, todoIds } = topic;
    const todoId = todoIds.size === 1 ? todoIds.values().next().value : undefined;
    for (let i = startIndex; i < sections.length; i++)
      sections[i] = {
        title,
        startIndex,
        todoId,
        start: i === startIndex,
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

interface Subject {
  readonly todoId?: string | undefined;
  readonly topic?: MessageTopic | undefined;
}
export const subjectKey = ({ todoId, topic }: Subject) => todoId ?? topic?.id;
export const subjectSection = ({
  todoId,
  topic,
}: Subject): Omit<TopicSection, "start" | "startIndex"> =>
  todoId
    ? { todoId, fallbackTitle: UNKNOWN_TODO_TITLE }
    : { todoId: undefined, title: topic?.title || UNTITLED_TOPIC_TITLE, ...(topic && { topic }) };

/** What a section is called while none of its messages has a subject. Activity alone has no
 * heading. */
function untitledSection(item: TranscriptItem) {
  if (item.kind !== "text") return undefined;
  if (isTranscriptHumanTurn(item) && item.deliveryState) return PENDING_TOPIC_TITLE;
  return isTranscriptHumanTurn(item) || item.role === "assistant"
    ? untitledHistoryTitle(turnTime(item))
    : "Session updates";
}

/** A permanent chat files each message under a to-do or a topic, and a section is a run of
 * messages with the same one. Every other row belongs to the section it is in: a new message is
 * filed under the current subject too, until its agent moves it. */
export function chatSections(items: readonly TranscriptItem[]) {
  const sections: (TopicSection | undefined)[] = [];
  let startIndex = 0;
  let current: string | undefined;
  let section: ReturnType<typeof subjectSection> | undefined;
  let asked = false;
  // A report has no subject of its own. It belongs with the reply to it.
  let report: number | undefined;
  items.forEach((item, index) => {
    const human = isTranscriptHumanTurn(item);
    if (human) report = undefined;
    else if (item.kind === "text" && item.role === "user") report ??= index;
    const own: Subject | undefined =
      item.kind === "text" && (item.taskTodoId || item.topic)
        ? // Copied: the renderer updates a message's own topic object in place.
          { todoId: item.taskTodoId ?? undefined, topic: item.topic && { ...item.topic } }
        : undefined;
    const key = own && subjectKey(own);
    if (own && key !== current) {
      section = subjectSection(own);
      // The first reply of a loaded page can answer a message before the page.
      startIndex = current === undefined && !asked && !human ? 0 : (report ?? index);
      for (let row = startIndex; row < index; row++)
        sections[row] = { ...section, start: row === startIndex, startIndex };
      current = key;
    } else if (!section) {
      const title = untitledSection(item);
      if (title) section = { todoId: undefined, title };
      startIndex = index;
    }
    if (own) report = undefined;
    asked ||= human;
    sections.push(section && { ...section, start: index === startIndex, startIndex });
  });
  return sections;
}

/** The rows of the discussions of these to-dos, with the activity and reports in them. */
export function todoParts(parts: readonly UiPart[], todoIds: readonly string[]) {
  const sections = chatSections(parts);
  return parts.filter((part, index) => {
    const todoId = sections[index]?.todoId;
    return (
      todoId !== undefined &&
      todoIds.includes(todoId) &&
      !part.pendingIncoming &&
      !(
        part.kind === "text" &&
        (part.deliveryState === "queued" || part.deliveryState === "steering")
      )
    );
  });
}

/** The newest turn, if it is about this to-do. */
export function runningTodoParts(parts: readonly UiPart[], todoId: string) {
  const start = parts.findLastIndex(
    (part) => part.kind === "text" && part.role === "user" && !part.queuedInput,
  );
  const own = new Set(todoParts(parts, [todoId]));
  return parts.slice(Math.max(0, start)).filter((part) => own.has(part));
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
