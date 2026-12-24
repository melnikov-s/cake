import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { Option, Schema } from "effect";

export const agentContextForkEntryType = "cake.agent-context-fork/v1";
const AgentContextForkDisplay = Schema.Struct({
  entryId: Schema.String,
  inheritedEntryIds: Schema.Array(Schema.String),
});

/** Entries that an older context-forked investigator copied from its parent. Exact Pi identities,
 * never message-text heuristics. */
export function inheritedContextEntryIds(entries: readonly SessionEntry[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const entry of entries) {
    if (entry.type !== "custom" || entry.customType !== agentContextForkEntryType) continue;
    const decoded = Schema.decodeUnknownOption(AgentContextForkDisplay)(entry.data);
    if (Option.isSome(decoded)) for (const id of decoded.value.inheritedEntryIds) ids.add(id);
  }
  return ids;
}
