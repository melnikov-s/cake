import type { TranscriptItem } from "../components/chat-transcript-items";

import { PROJECT_CHAT_TOPIC_TURNS } from "../../contracts/cake-chats/project-chat-topic";
import { transcriptTitle } from "../../utils/transcript-title";

interface TopicSection {
  todoId: string | undefined;
  start: boolean;
  startIndex: number;
  /** A conversational heading. Legacy to-do headings have no title override. */
  title?: string;
  /** Display-only fallback when the linked item isn't in the open list. */
  fallbackTitle?: string;
  inputIds?: readonly string[];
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

function passageTitle(item: TranscriptItem) {
  if (item.kind === "text") {
    return (
      transcriptTitle(item.topicTitle || item.text) ||
      item.userContent?.find((part) => part.kind === "attachment")?.name ||
      "Shared content"
    );
  }
  if (item.kind === "context") return transcriptTitle(item.text) || item.title || "Shared context";
  if (item.kind === "tool") return item.name || "Tool activity";
  if (item.kind === "attachment") return item.name || "Shared attachment";
  if (item.kind === "loading-state") return "Preparing reply";
  return "Project activity";
}

/** Project Chat titles every loaded row. A reply can recover its off-page
 * owner, but a report/source link never changes the human discussion. */
export function projectChatPassages(
  items: readonly TranscriptItem[],
  hasEarlier: boolean,
  sources?: readonly { todoId: string | undefined }[],
) {
  const sections: TopicSection[] = [];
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
    for (let i = startIndex; i < end; i++) {
      const start = i === startIndex;
      sections.push({
        start,
        startIndex,
        todoId,
        ...(todoId ? { fallbackTitle: title } : { title }),
        ...(start && !todoId && convertible && inputs.length ? { inputIds: inputs } : null),
      });
    }
  };
  items.forEach((item, index) => {
    const human = isTranscriptHumanTurn(item);
    const marker = item.kind === "context" && !!item.taskTodoId;
    const reply =
      item.kind === "text" &&
      item.role === "assistant" &&
      !item.crossSession &&
      !item.subagentReport &&
      !item.agentSource;
    const incoming = item.kind === "text" && !human && !reply;
    const original = human || reply ? item.projectChatInput : undefined;
    const edge = atEdge && (human || reply);
    const pending = (human || reply) && (item.deliveryState || item.taskAttributionPending);
    const exactReply = reply && (original || item.taskTodoId !== undefined || pending);
    // A standalone run of reports has no human context to preserve. Its
    // exact source links may label those rows, never a later human turn.
    let next = todoId;
    if (marker) next = item.taskTodoId;
    else if (human || exactReply) next = pending ? undefined : (item.taskTodoId ?? undefined);
    else if (!discussion) next = sources?.[index]?.todoId;
    if (human || marker || reply) discussion = true;
    const change =
      next !== todoId ||
      (!next &&
        human &&
        (!!item.topicTitle?.trim() || turns === 0 || turns >= PROJECT_CHAT_TOPIC_TURNS)) ||
      (!next && incoming && reports >= PROJECT_CHAT_TOPIC_TURNS);
    // Activity preceding a sliced-in reply belongs under the recovered heading too.
    const recover = edge && reply && startIndex === 0 && !todoId;
    if (!index || change || recover) {
      if (!recover) {
        finish(index);
        startIndex = index;
      }
      todoId = next;
      title = (edge && original?.title) || passageTitle(item);
      inputs = edge ? [...(original?.earlierIds ?? [])] : [];
      turns = inputs.length;
      reports = 0;
      convertible = true;
    }
    if (human || marker || reply) atEdge = false;
    if (incoming && !turns) reports++;
    if (!todoId && (human || (edge && reply && original))) {
      turns++;
      const id = original?.id ?? (human ? item.entryId : undefined);
      if (pending || !id || !/^[1-9]\d*$/.test(id)) convertible = false;
      else inputs.push(id);
    }
  });
  finish(items.length);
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
