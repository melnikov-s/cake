import { defineEntry, type ContextView, type EntryRecord } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-durable-ai";
import { estimateMessageTokens } from "@earendil-works/pi-durable-ai/utils/estimate";
import { getCurrentSystemMessage } from "@earendil-works/pi-durable-ai/utils/transcript";
import { Schema } from "effect";
import type { CakeChatContextRecovery } from "../../contracts/cake-chats/memory-blocker";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { toolPruneDialogue } from "../pi/runtime/session-tool-prune";
import {
  durableInputPresentation,
  withoutDurableInputPresentation,
} from "./durable-input-presentation";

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

/** After dropping, leave this share of the limit for the turn to continue. */
const DROP_TARGET = 0.75;
const MARKER_TAG = "<context-trimmed>";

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

function markerText(trim: Pick<ContextTrim, "toolActivity" | "dropped" | "throughEntryId">) {
  const range =
    trim.dropped > 0 && trim.throughEntryId !== undefined
      ? ` [originals=0..${trim.throughEntryId}]`
      : "";
  return [
    MARKER_TAG,
    `Memory summaries failed when this context reached its limit, so Cake trimmed it instead: it removed ${removedText(trim, range)}.`,
    trim.dropped > 0 && trim.throughEntryId !== undefined
      ? "Nothing was deleted: every original remains in this chat's archive. Recover details with archive_search (fromEntryId=0, throughEntryId from the range above, or a specific query), then archive_read."
      : "Nothing was deleted: every original remains in this chat's archive. Recover tool results with archive_search (a specific query), then archive_read.",
    "References to files edited, commands run or output observed describe tool work whose results are not shown; verify the current state rather than assuming it.",
    "</context-trimmed>",
  ].join("\n");
}

const marker = (
  trim: Pick<ContextTrim, "toolActivity" | "dropped" | "throughEntryId">,
  timestamp: number,
): Message => ({ role: "user", content: markerText(trim), timestamp });

const text = (message: Message) =>
  message.role === "user"
    ? typeof message.content === "string"
      ? message.content
      : message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n")
    : "";

export type ContextTrimPlan =
  | Extract<CakeChatContextRecovery, { kind: "system-too-large" | "message-too-large" }>
  | {
      kind: "prune" | "prune-drop";
      afterTokens: number;
      messages: Message[];
      trim: ContextTrim;
    };

/**
 * Deterministic limit-time recovery, without a model call. Keeps the current system
 * message and only user-authored input and assistant text (sessions.tool-prune
 * semantics); if that alone cannot fit, drops the oldest dialogue until the newest
 * turns fit. A turn that will resume must end on user input, so in-turn assistant
 * narration after it is left to the archive.
 */
export function planContextTrim(
  view: Pick<ContextView, "head" | "entries" | "contributions" | "messages">,
  limit: number,
  options: { readonly endWithUser: boolean; readonly beforeTokens: number; readonly now: number },
): ContextTrimPlan {
  const system = getCurrentSystemMessage(view.messages);
  const systemTokens = system ? estimateMessageTokens(system) : 0;
  const kept: { message: Message; entryId?: number }[] = [];
  let toolActivity = 0;
  let previousThrough: number | undefined;
  view.entries.forEach((entry: EntryRecord, index) => {
    // Messages a previous reset carried have no original entry of their own.
    const entryId = view.head && index === 0 ? undefined : entry.id;
    for (const message of view.contributions[index] ?? []) {
      if (message.role === "system") continue;
      if (message.role === "toolResult") {
        toolActivity += 1;
        continue;
      }
      if (message.role === "assistant")
        toolActivity += message.content.filter((block) => block.type === "toolCall").length;
      const raw = text(message);
      if (raw.startsWith(MARKER_TAG)) {
        // A later trim restates the cumulative dropped range in one marker.
        const through = /\[originals=0\.\.(\d+)\]/.exec(raw)?.[1];
        if (through !== undefined) previousThrough = Number(through);
        continue;
      }
      const dialogue =
        message.role === "user"
          ? toolPruneDialogue(
              withoutDurableInputPresentation(message),
              durableInputPresentation(raw).internal,
            )
          : toolPruneDialogue(message);
      if (dialogue)
        kept.push(entryId === undefined ? { message: dialogue } : { message: dialogue, entryId });
    }
  });
  if (options.endWithUser)
    while (kept.length > 0 && kept.at(-1)!.message.role !== "user") kept.pop();
  const sizes = kept.map(({ message }) => estimateMessageTokens(message));
  // suffix[k] = tokens of kept[k..].
  const suffix = Array.from({ length: kept.length + 1 }, () => 0);
  for (let k = kept.length - 1; k >= 0; k -= 1) suffix[k] = suffix[k + 1]! + sizes[k]!;
  const lastUser = kept.findLastIndex(({ message }) => message.role === "user");
  const minimum = lastUser < 0 ? kept.length : lastUser;
  const throughFor = (dropped: number) => {
    if (dropped === 0) return previousThrough;
    // The first kept original bounds every dropped one; carried copies predate the head.
    const next = kept[dropped]?.entryId ?? view.head?.id;
    const bound = next === undefined ? undefined : Math.max(0, next - 1);
    return previousThrough === undefined || bound === undefined
      ? (bound ?? previousThrough)
      : Math.max(previousThrough, bound);
  };
  const trimFor = (dropped: number) => {
    const through = throughFor(dropped);
    return through === undefined
      ? { toolActivity, dropped }
      : { toolActivity, dropped, throughEntryId: through };
  };
  const total = (dropped: number) =>
    systemTokens + estimateMessageTokens(marker(trimFor(dropped), 0)) + suffix[dropped]!;
  if (total(kept.length) >= limit) return { kind: "system-too-large", systemTokens };
  if (total(minimum) >= limit)
    return { kind: "message-too-large", messageTokens: suffix[minimum]! };
  let dropped = 0;
  if (total(0) >= limit) {
    const target = Math.floor(limit * DROP_TARGET);
    dropped = minimum;
    for (let k = 1; k < minimum; k += 1)
      if (total(k) <= target) {
        dropped = k;
        break;
      }
  }
  const trim = trimFor(dropped);
  const messages = [
    ...(system ? [system] : []),
    marker(trim, options.now),
    ...kept.slice(dropped).map(({ message }) => message),
  ];
  const afterTokens = total(dropped);
  return {
    kind: dropped === 0 ? "prune" : "prune-drop",
    afterTokens,
    messages,
    trim: { ...trim, beforeTokens: options.beforeTokens, afterTokens },
  };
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
    detail: `Memory summaries failed at the context limit, so Cake removed ${removedText(trim.value)} from the model's active context to fit the next turn. Nothing was deleted: the originals stay in this transcript and the archive, and later summaries can replace them.`,
  };
}
