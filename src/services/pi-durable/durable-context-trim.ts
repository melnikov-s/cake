import { defineEntry, type EntryRecord } from "@earendil-works/pi-durable";
import { Schema } from "effect";
import type { UiPart } from "../../contracts/conversations/session-contract";

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
/** Transcript record of one limit-time trim. It has no model messages, so it never
 * enters model context, memory or the archive's originals. */
export const ContextTrim = Schema.Struct({
  toolActivity: count,
  dropped: count,
  /** Every dropped message came from an original at or before this entry. */
  throughEntryId: Schema.optionalKey(count),
  beforeTokens: count,
  afterTokens: count,
});
export interface ContextTrim extends Schema.Schema.Type<typeof ContextTrim> {}
export const ContextTrimEntry = defineEntry<ContextTrim>("cake.chat-context-trim/v1");

/** "12 tool calls and results and the 6 oldest messages", omitting an empty half. */
function removedText(trim: Pick<ContextTrim, "toolActivity" | "dropped">, suffix = "") {
  return [
    ...(trim.toolActivity > 0 || trim.dropped === 0
      ? [
          `${trim.toolActivity} tool ${trim.toolActivity === 1 ? "call or result" : "calls and results"}`,
        ]
      : []),
    ...(trim.dropped > 0
      ? [`the ${trim.dropped} oldest ${trim.dropped === 1 ? "message" : "messages"}${suffix}`]
      : []),
  ].join(" and ");
}

/** Visible transcript marker for a trim; the originals stay in the transcript too. */
export function contextTrimPart(entry: EntryRecord): UiPart | undefined {
  if (!ContextTrimEntry.is(entry)) return undefined;
  const trim = Schema.decodeUnknownOption(ContextTrim)(entry.data);
  if (trim._tag === "None") return undefined;
  const { toolActivity, dropped } = trim.value;
  const actions = [
    ...(toolActivity > 0 || dropped === 0 ? ["tools pruned"] : []),
    ...(dropped > 0 ? ["oldest messages dropped"] : []),
  ];
  return {
    id: `context-trim-${entry.id}`,
    kind: "notice",
    tone: "info",
    title: `Context trimmed: ${actions.join(", ")}`,
    detail: `Memory summaries failed at the context limit, so Cake removed ${removedText(trim.value)} from the model's active context to fit the next turn. Nothing was deleted: the originals stay in this transcript and the archive.`,
  };
}
