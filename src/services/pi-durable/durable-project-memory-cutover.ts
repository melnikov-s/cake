import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
  defineDoc,
  ResetEntry,
  type Conversation,
  type EntryId,
  type EntryRecord,
  type Harness,
  type Storage,
} from "@earendil-works/pi-durable";
import { Schema } from "effect";

// Read-only upgrade decoders. Never rebuild, migrate on disk, or write the former index.
const Part = Schema.Struct({ id: Schema.Int, n: Schema.Int, entry: Schema.Int });
const LegacyState = Schema.Struct({ parts: Schema.mutable(Schema.Array(Part)) });
const LegacyStateDoc = defineDoc<Schema.Schema.Type<typeof LegacyState>>({
  kind: "cake.chat-memory-state",
  version: 6,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  checkpointWhen: () => false,
  initial: () => ({ parts: [] }),
  migrate: (value) => Schema.decodeUnknownSync(LegacyState)(value),
});
const LegacyNode = Schema.Struct({
  id: Schema.Int,
  n: Schema.Int,
  text: Schema.String,
  degraded: Schema.optionalKey(Schema.Unknown),
});
const LegacyHead = Schema.Struct({
  memoryRanges: Schema.Array(
    Schema.Struct({
      id: Schema.Int,
      n: Schema.Int,
      fromEntryId: Schema.Int,
      throughEntryId: Schema.Int,
    }),
  ),
});
const LegacyPause = Schema.Struct({
  blocked: Schema.optionalKey(
    Schema.Struct({
      resume: Schema.optionalKey(
        Schema.Struct({
          input: Schema.Int,
          task: Schema.Int,
          reset: Schema.optionalKey(Schema.Literals(["limit", "overflow"])),
        }),
      ),
    }),
  ),
});
const LegacyPauseDoc = defineDoc<Schema.Schema.Type<typeof LegacyPause>>({
  kind: "cake.chat-memory-blocker",
  version: 2,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  checkpointWhen: () => false,
  initial: () => ({}),
  migrate: (value) => {
    const previous = Schema.decodeUnknownSync(LegacyPause)(value);
    return previous.blocked?.resume?.reset ? previous : {};
  },
});

export async function readLegacyPausedTurn(harness: Harness, root: Conversation) {
  const snapshot = await harness.snapshot(LegacyPauseDoc, root.id, BACKGROUND_CONTEXT);
  const decoded = Schema.decodeUnknownOption(LegacyPause)(snapshot);
  return decoded._tag === "Some" ? decoded.value.blocked?.resume : undefined;
}

export const legacySummaryHead = (head: EntryRecord | undefined) =>
  ResetEntry.is(head) && Schema.decodeUnknownOption(LegacyHead)(head.data)._tag === "Some";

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
    const decoded = Schema.decodeUnknownOption(LegacyHead)(head.data);
    const ranges = decoded._tag === "Some" ? decoded.value.memoryRanges : [];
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
  const state = await harness.snapshot(LegacyStateDoc, root.id, context);
  const decoded = Schema.decodeUnknownOption(LegacyState)(state);
  const parts = decoded._tag === "Some" ? decoded.value.parts.slice(0, MAX_NODE_READS) : [];
  for (const part of parts) {
    if (!Number.isSafeInteger(part.entry) || part.entry <= 0) continue;
    // SAFETY: entry is a validated positive ID from the old committed state.
    const entry = (await storage.entry(root.id, part.entry as EntryId, context))?.entry;
    if (entry?.kind !== "cake.chat-memory-node/v1") continue;
    const node = Schema.decodeUnknownOption(LegacyNode)(entry.data);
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
