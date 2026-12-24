import type { IndexedPassageFact } from "../../src/contracts/cake-chats/project-chat-sections";
import type { MessageTopic } from "../../src/contracts/cake-chats/project-chat-topic";
import type { TranscriptItem } from "../../src/utils/chat-transcript-items";
import { passageBoundaries, passageFact } from "../../src/utils/project-chat-passages";

/** How Pi Durable's metadata became headings. The interface now reads chat memory, so only the
 * tests of Pi Durable use this. Goes with it. */
interface TopicSection {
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

export function createProjectChatScrollNavigator(
  facts: readonly IndexedPassageFact[],
  sourceTodos: ReadonlyMap<string, string>,
) {
  const stops = passageBoundaries(
    facts.map((fact) => ({ ...fact, linkedTodo: sourceTodos.get(fact.anchor) })),
  );
  const marks = stops.map(({ row, todoId, title }) => ({
    anchor: row.anchor,
    cursor: row.cursor,
    todoId,
    title,
  }));
  return { stops, marks };
}
