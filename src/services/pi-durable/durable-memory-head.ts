import { ResetEntry, defineEntry, type EntryRecord } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-durable-ai";
import { Schema } from "effect";

const EntryNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const MemoryHeadRange = Schema.Struct({
  id: EntryNumber,
  n: Schema.Int.check(Schema.isGreaterThan(0)),
  fromEntryId: EntryNumber,
  throughEntryId: EntryNumber,
});
export type MemoryHeadRange = Schema.Schema.Type<typeof MemoryHeadRange>;

const MemoryHeadData = Schema.Struct({
  memoryRanges: Schema.mutable(Schema.Array(MemoryHeadRange)),
});
type MemoryHeadData = Schema.Schema.Type<typeof MemoryHeadData>;

// The same Durable reset, with private data persisted atomically alongside the model messages.
export const MemoryHeadEntry = defineEntry<MemoryHeadData>(ResetEntry.kind);

const handoffText = (message: Message) =>
  message.role === "user" &&
  typeof message.content === "string" &&
  message.content.startsWith("<chat>\n")
    ? message.content
    : undefined;

const memoryHeadData = (head: EntryRecord | undefined) => {
  if (!ResetEntry.is(head)) return undefined;
  const decoded = Schema.decodeUnknownOption(MemoryHeadData)(head.data);
  return decoded._tag === "Some" ? decoded.value : undefined;
};

/** A trim can carry forward the old handoff. Do not bind its handles to the current index. */
export function carriedMemoryHeadData(head: EntryRecord | undefined, kept: readonly Message[]) {
  const data = memoryHeadData(head);
  const handoff = data && head?.model?.map(handoffText).find(Boolean);
  return handoff && kept.some((message) => handoffText(message) === handoff) ? data : undefined;
}

export function advertisedMemoryHead(head: EntryRecord | undefined) {
  const data = memoryHeadData(head);
  if (data) return { hasHandoff: true, ranges: data.memoryRanges };
  const ranges: MemoryHeadRange[] = [];
  let hasHandoff = false;
  for (const message of head?.model ?? []) {
    const text = handoffText(message);
    if (text === undefined) continue;
    hasHandoff = true;
    // Older heads advertised bounds in the summary line itself. Heads older
    // than that still need the conservative write-order check in Zoom.
    for (const match of text
      .split("\n</chat>", 1)[0]!
      .matchAll(/^(\d+)\+(\d+)\|\[originals=(\d+)\.\.(\d+)\]/gm)) {
      ranges.push({
        id: Number(match[1]),
        n: Number(match[2]),
        fromEntryId: Number(match[3]),
        throughEntryId: Number(match[4]),
      });
    }
  }
  return { hasHandoff, ranges };
}
