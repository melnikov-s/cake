import type { Context } from "@earendil-works/chord/context";
import type {
  Conversation,
  EntryId,
  EntryRecord,
  Harness,
  Storage,
} from "@earendil-works/pi-durable";
import { Schema } from "effect";
import { MemoryNode } from "../opt-memory/memory-tree";
import { ChatMemoryNodeEntry, ChatMemoryStateDoc } from "./durable-chat-memory";
import { advertisedMemoryHead } from "./durable-memory-head";

const MAX_LEADS = 4;
const MAX_LEAD_CHARS = 300;
const MAX_NODE_READS = 8;

interface LegacyLead {
  text: string;
  fromEntryId?: number;
  throughEntryId?: number;
}

/** Optional one-time hints, never topic assignments, source citations or new originals.
 * Read only the committed head or at most eight referenced nodes. No traversal or rebuild. */
export async function readLegacyProjectLeads(
  harness: Harness,
  root: Conversation,
  storage: Storage,
  head: EntryRecord | undefined,
  context: Context,
): Promise<LegacyLead[]> {
  const leads: LegacyLead[] = [];
  const leaves: LegacyLead[] = [];
  // Prefer merged ranges, then the oldest leaves: recent verbatim excerpts
  // already give the model recent context. The highest priorities are kept last.
  const selected = () => [...leaves, ...leads].slice(-MAX_LEADS);
  if (head) {
    const { ranges } = advertisedMemoryHead(head);
    const bounds = new Map(ranges.map((range) => [`${range.id}+${range.n}`, range]));
    const handoff = head.model?.find(
      (message) =>
        message.role === "user" &&
        typeof message.content === "string" &&
        message.content.startsWith("<chat>\n"),
    );
    const summary =
      typeof handoff?.content === "string" ? handoff.content.split("\n</chat>", 1)[0] : undefined;
    for (const line of summary?.split("\n") ?? []) {
      const match = /^(\d+)\+([1-9]\d*)\|(?!\[originals=)(.+)$/.exec(line);
      if (!match || !match[3]) continue;
      const target = match[2] === "1" ? leaves : leads;
      if (target.length >= MAX_LEADS) continue;
      const range = bounds.get(`${match[1]}+${match[2]}`);
      target.unshift({
        text: match[3].slice(0, MAX_LEAD_CHARS),
        ...(range
          ? { fromEntryId: range.fromEntryId, throughEntryId: range.throughEntryId }
          : null),
      });
      if (leads.length === MAX_LEADS) break;
    }
    if (leads.length || leaves.length) return selected();
  }
  // Idle indexing may have committed summaries without ever publishing a head.
  // The snapshot does not initialize, migrate on disk, or advance the old index.
  const state = await harness.snapshot(ChatMemoryStateDoc, root.id, context);
  const parts = state?.parts?.slice(0, MAX_NODE_READS) ?? [];
  for (const part of parts) {
    if (!Number.isSafeInteger(part.entry) || part.entry <= 0) continue;
    // SAFETY: entry is a validated positive ID from the old committed state.
    const entry = (await storage.entry(root.id, part.entry as EntryId, context))?.entry;
    if (!ChatMemoryNodeEntry.is(entry)) continue;
    const node = Schema.decodeUnknownOption(MemoryNode)(entry.data);
    if (
      node._tag !== "Some" ||
      node.value.degraded ||
      node.value.id !== part.id ||
      node.value.n !== part.n
    )
      continue;
    const target = part.n === 1 ? leaves : leads;
    if (target.length < MAX_LEADS)
      target.unshift({ text: node.value.text.slice(0, MAX_LEAD_CHARS) });
    if (leads.length === MAX_LEADS) break;
  }
  return selected();
}

export function fitLegacyProjectLeads(
  leads: readonly LegacyLead[],
  fits: (text: string) => boolean,
) {
  for (let count = leads.length; count > 0; count--) {
    const text = `<legacy-project-recall>\n${JSON.stringify(leads.slice(-count)).replaceAll("<", "\\u003c")}\n</legacy-project-recall>`;
    if (fits(text)) return text;
  }
}
