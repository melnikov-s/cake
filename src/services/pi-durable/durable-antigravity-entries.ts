import { defineDoc, defineEntry, type EntryRecord } from "@earendil-works/pi-durable";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { Option, Schema } from "effect";
import { PassiveNotice } from "../../contracts/conversations/passive-notice";
import { passiveNoticeParts } from "../pi/runtime/internal-input-projection";
import {
  antigravityParts,
  antigravityResponseType,
  type AntigravityTurnDetails,
} from "../pi/runtime/antigravity-transcript";

// User and external reply are originals in the same Durable transcript. The
// reply's model projection is labeled historical data, not a fabricated Pi API message.
export const AntigravityUserEntry = defineEntry<{
  markdown: boolean;
  noticesJson?: string;
}>("cake.antigravity.user/v1");

// Only the latest notice-bearing human admission could still need reconciliation.
export const AntigravityAdmissionDoc = defineDoc<{ turnId?: string }>({
  kind: "cake.antigravity.passive-admission",
  version: 1,
  scope: "conversation",
  checkpointWhen: () => false,
  history: "latest",
  fork: "initial",
  initial: () => ({}),
});
export const AntigravityReplyEntry = defineEntry<
  Omit<AntigravityTurnDetails, "segments"> & {
    cakeDataAccessed?: boolean;
    segments: AntigravityTurnDetails["segments"][number][];
  }
>(antigravityResponseType);
export const isAntigravityOriginal = (entry: EntryRecord) =>
  AntigravityUserEntry.is(entry) || AntigravityReplyEntry.is(entry);

export function durableAntigravityOriginal(entry: EntryRecord) {
  const message = entry.model?.[0];
  if (message?.role !== "user") return undefined;
  if (AntigravityUserEntry.is(entry) && typeof message.content === "string")
    return { role: "user" as const, text: message.content, timestamp: message.timestamp };
  if (AntigravityReplyEntry.is(entry) && Array.isArray(message.content))
    return {
      role: "assistant" as const,
      text: message.content
        .slice(1)
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("\n"),
      timestamp: message.timestamp,
    };
}

const decodeNotices = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(PassiveNotice)),
);

export function durableAntigravityParts(entry: EntryRecord, markdown?: boolean): UiPart[] {
  const original = durableAntigravityOriginal(entry);
  if (!original) return [];
  const entryId = String(entry.id);
  if (AntigravityUserEntry.is(entry))
    return [
      {
        kind: "text",
        id: `entry-${entry.id}`,
        entryId,
        role: "user",
        status: "complete",
        text: original.text,
        ...((markdown ?? entry.data.markdown) ? { renderAs: "markdown" as const } : null),
      },
      ...passiveNoticeParts({
        _tag: "UserWithReminders",
        text: original.text,
        userText: original.text,
        notices: Option.getOrElse(decodeNotices(entry.data.noticesJson), () => []),
      }),
    ];
  if (!AntigravityReplyEntry.is(entry)) return [];
  const message = entry.model?.[0];
  if (message?.role !== "user" || !Array.isArray(message.content)) return [];
  return (
    antigravityParts({
      type: "custom_message",
      id: entryId,
      parentId: null,
      timestamp: new Date(original.timestamp).toISOString(),
      customType: antigravityResponseType,
      details: entry.data,
      display: true,
      content: message.content.flatMap((block) => (block.type === "text" ? [block] : [])),
    }) ?? []
  );
}
