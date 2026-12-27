import type { ChatSectionMessage } from "../../contracts/cake-chats/chat-sections";
import { messageAnchorId, type TranscriptItem } from "../../utils/chat-transcript-items";
import { subjectKey, subjectSection, type TopicSection } from "./transcript-task-sections";

export function createProjectChatScrollNavigator(messages: readonly ChatSectionMessage[]) {
  const stops = messages.flatMap((message, index) => {
    const previous = messages[index - 1];
    return previous && subjectKey(previous) === subjectKey(message)
      ? []
      : [{ index, anchor: message.id, cursor: message.cursor, section: subjectSection(message) }];
  });
  const stopIndex = new Map(stops.map((stop, i) => [stop.anchor, i]));
  const positions = new Map(messages.map((message, index) => [message.id, index]));
  const marks = stops.map(({ anchor, cursor, section }, i) => ({
    anchor,
    newest: messages[(stops[i + 1]?.index ?? messages.length) - 1]!.id,
    ...(cursor === undefined ? null : { cursor }),
    todoId: section.todoId,
    title: section.title ?? section.fallbackTitle ?? "",
  }));
  return { stops, stopIndex, positions, marks };
}

type ScrollNavigatorIndex = ReturnType<typeof createProjectChatScrollNavigator>;

export function firstIndexedRow(index: ScrollNavigatorIndex, items: readonly TranscriptItem[]) {
  for (const [row, item] of items.entries()) {
    const anchor = messageAnchorId(item);
    const position = anchor === undefined ? undefined : index.positions.get(anchor);
    if (position !== undefined) return { index: row, position };
  }
}

/** Number of stops strictly before this indexed row. */
export function indexedPrefix(index: ScrollNavigatorIndex, position: number) {
  let low = 0;
  let high = index.stops.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (index.stops[mid]!.index < position) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Historical pages use canonical heading boundaries. A leading continuation
 * keeps its owner, but its local heading does not become a second navigator stop. */
export function historicalPassages(index: ScrollNavigatorIndex, items: readonly TranscriptItem[]) {
  const first = firstIndexedRow(index, items);
  if (!first) return;
  let current = Math.max(0, indexedPrefix(index, first.position) - 1);
  let startIndex = 0;
  const owners = new Map<number, number>();
  const sections = items.map((item, row): TopicSection => {
    const anchor = messageAnchorId(item);
    const exact = anchor === undefined ? undefined : index.stopIndex.get(anchor);
    if (exact !== undefined) {
      current = exact;
      startIndex = row;
    }
    const start = row === startIndex;
    if (start) owners.set(row, current);
    return { ...index.stops[current]!.section, start, startIndex };
  });
  return { sections, owners };
}
