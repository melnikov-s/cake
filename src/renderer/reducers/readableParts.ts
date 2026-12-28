import { Predicate, Result, Schema } from "effect";
import { uiPartSchema, type UiPart } from "../../contracts/conversations/session-contract";
import { reportConversationProblem } from "../diagnostics/conversation-problems";
import { transcriptItemErrorPart } from "../lib/transcript-item-error";

class UnreadableItemError extends Error {
  override readonly name = "UnreadableItemError";
}
class RepeatedItemIdError extends Error {
  override readonly name = "RepeatedItemIdError";
}

const decodePart = Schema.decodeUnknownResult(uiPartSchema);

/**
 * The parts a transcript can show. One with invalid data, or with the ID of an earlier one, would
 * make the whole transcript fail, so an error takes its place. Pages of history may overlap, so
 * they leave repeats out instead.
 */
export function readableParts(
  values: readonly unknown[],
  sessionId: string,
  repeats: "show-error" | "leave-out" = "show-error",
): UiPart[] {
  const decoded = values.map((value) => decodePart(value));
  const used = new Set<string>();
  // Also the IDs of later parts, so that a bad item never takes the place of a good one.
  const known = new Set(
    decoded.flatMap((result) => (Result.isSuccess(result) ? [result.success.id] : [])),
  );
  const unused = (id: string) => {
    let candidate = id;
    for (let count = 2; used.has(candidate) || known.has(candidate); count++)
      candidate = `${id}:repeat-${count}`;
    used.add(candidate);
    return candidate;
  };
  const contain = (id: string, error: Error, index: number) => {
    const value = values[index];
    const kind =
      Predicate.hasProperty(value, "kind") && Predicate.isString(value.kind)
        ? value.kind
        : undefined;
    const shownId = unused(id);
    reportConversationProblem(error, { sessionId, partId: shownId });
    return transcriptItemErrorPart(shownId, error, sessionId, kind, JSON.stringify(value, null, 2));
  };
  return decoded.flatMap((result, index) => {
    if (Result.isFailure(result)) {
      const value = values[index];
      const id =
        Predicate.hasProperty(value, "id") && Predicate.isString(value.id) && value.id
          ? value.id
          : `unreadable-item-${index}`;
      return contain(id, new UnreadableItemError(result.failure.message), index);
    }
    const part = result.success;
    if (used.has(part.id)) {
      if (repeats === "leave-out") return [];
      return contain(
        part.id,
        new RepeatedItemIdError(`An earlier item has the same ID: ${part.id}`),
        index,
      );
    }
    used.add(part.id);
    return part;
  });
}

/** For lists beside the transcript: one repeated entry must not keep the messages from loading. */
export function withoutRepeats<Item>(
  items: readonly Item[],
  idOf: (item: Item) => string,
  sessionId: string,
): readonly Item[] {
  const used = new Set<string>();
  return items.filter((item) => {
    const id = idOf(item);
    if (used.has(id)) {
      const error = new RepeatedItemIdError(`Only the first item with this ID is used: ${id}`);
      reportConversationProblem(error, { sessionId, partId: id });
      return false;
    }
    used.add(id);
    return true;
  });
}
