import type { IndexedPassageFact } from "../../contracts/cake-chats/project-chat-sections";
import { transcriptAnchorId, type TranscriptItem } from "../../utils/chat-transcript-items";
import type { TopicSection } from "./transcript-task-sections";
import { passageBoundaries } from "../../utils/project-chat-passages";

export function createProjectChatTimeline(
  facts: readonly IndexedPassageFact[],
  sourceTodos: ReadonlyMap<string, string>,
) {
  const stops = passageBoundaries(
    facts.map((fact) => ({ ...fact, linkedTodo: sourceTodos.get(fact.anchor) })),
  );
  const stopIndex = new Map(stops.map((stop, i) => [stop.row.anchor, i]));
  const positions = new Map(facts.map((fact, index) => [fact.anchor, index]));
  const marks = stops.map(({ row, todoId, title }) => ({
    anchor: row.anchor,
    cursor: row.cursor,
    todoId,
    title,
  }));
  return { stops, stopIndex, positions, marks };
}

type Timeline = ReturnType<typeof createProjectChatTimeline>;

export function firstIndexedRow(timeline: Timeline, items: readonly TranscriptItem[]) {
  for (const [index, item] of items.entries()) {
    const anchor = transcriptAnchorId(item);
    const position = anchor === undefined ? undefined : timeline.positions.get(anchor);
    if (position !== undefined) return { index, position };
  }
}

/** Number of stops strictly before this indexed row. */
export function indexedPrefix(timeline: Timeline, position: number) {
  let low = 0;
  let high = timeline.stops.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (timeline.stops[mid]!.index < position) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Historical pages use canonical heading boundaries. A leading continuation
 * keeps its owner, but its local heading does not become a second navigator stop. */
export function historicalPassages(timeline: Timeline, items: readonly TranscriptItem[]) {
  const first = firstIndexedRow(timeline, items);
  if (!first) return;
  let current = Math.max(0, indexedPrefix(timeline, first.position) - 1);
  let startIndex = 0;
  const owners = new Map<number, number>();
  const sections = items.map((item, index): TopicSection => {
    const anchor = transcriptAnchorId(item);
    const exact = anchor === undefined ? undefined : timeline.stopIndex.get(anchor);
    if (exact !== undefined) {
      current = exact;
      startIndex = index;
    }
    const stop = timeline.stops[current]!;
    const start = index === startIndex;
    if (start) owners.set(index, current);
    return {
      start,
      startIndex,
      todoId: stop.todoId,
      ...(stop.todoId ? { fallbackTitle: stop.title } : { title: stop.title }),
      ...(start && exact !== undefined && stop.inputIds ? { inputIds: stop.inputIds } : null),
    };
  });
  return { sections, owners };
}
