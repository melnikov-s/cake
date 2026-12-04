import { ASSISTANT_CONTEXT_ENTRY } from "./durable-assistant-context";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-durable-ai";
import {
  defineDoc,
  defineEntry,
  type Conversation,
  type Cursor,
  type EntryId,
  type EntryQuery,
  type EntryRecord,
  type Harness,
  type Storage,
} from "@earendil-works/pi-durable";
import { Schema } from "effect";
import type { CompletionChat } from "../../contracts/pi/model-data";
import type { ProviderUsageObservation } from "../../contracts/pi/request-observation";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { parseScheduledMessage } from "../../contracts/conversations/scheduled-message-envelope";
import { MEMORY_COMPACTOR_PROMPT } from "./durable-memory-policy";
import { memoryBytes } from "../opt-memory/memory-policy";
import {
  MemoryNode,
  MemoryTreeState,
  MemoryRangeError,
  initialMemoryTreeState,
  createMemoryTree,
  type AnchoredNode,
  type StoredNode,
  type MemoryTreeOptions,
  type MemorySummaryFailure,
  isDegradedMemoryNode,
  MEMORY_DEGRADED_WARNING,
} from "../opt-memory/memory-tree";
import type { DurableChatMemoryView } from "./durable-chat-data";
import { advertisedMemoryHead, type MemoryHeadRange } from "./durable-memory-head";
import {
  durableInputPresentation,
  withoutDurableInputPresentation,
} from "./durable-input-presentation";
import type { ContextInspection } from "../../contracts/conversations/context-inspection";
import { contextMessage } from "../pi/runtime/context-outline";
import { splitContextReminders } from "../pi/runtime/session-context-reminders";
import { withoutPassiveNotices } from "../../contracts/conversations/internal-input";
import { MemorySummaryError, memoryWork, type MemoryWork } from "../opt-memory/memory-work";

import { durableSideChatImport, importedHistoryText } from "./durable-side-chat-history";
import { durableAntigravityOriginal } from "./durable-antigravity-entries";
import { recoverRetainedMemory } from "./durable-memory-migration";
import { memoryHealth } from "../opt-memory/memory-health";
import { degradedNodeStatus } from "../../contracts/cake-chats/memory-status";

/** Entries scanned for never-indexed originals before the count is reported as a lower bound. */
const UNCOVERED_SCAN_LIMIT = 20_000;

const ChatMemoryState = Schema.Struct({
  ...MemoryTreeState.fields,
  recoverRetained: Schema.mutableKey(Schema.optionalKey(Schema.Boolean)),
  captureToolHistoryAfter: Schema.mutableKey(Schema.optionalKey(Schema.Boolean)),
  toolHistoryAfter: Schema.mutableKey(
    Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  ),
});
interface ChatMemoryState extends Schema.Schema.Type<typeof ChatMemoryState> {}
const StateDoc = defineDoc<ChatMemoryState>({
  kind: "cake.chat-memory-state",
  version: 6,
  scope: "conversation",
  checkpointWhen: () => false,
  history: "latest",
  fork: "initial",
  initial: () => ({ ...initialMemoryTreeState(), toolHistoryAfter: 0 }),
  // Capture the upgrade boundary, not the old indexing cursor. Preserve every
  // completed node and keep historical tools out of newly admitted work.
  migrate: (value, fromVersion) => {
    const previous = Schema.decodeUnknownSync(ChatMemoryState)(value);
    return {
      ...previous,
      ...(fromVersion === 4 ? { recoverRetained: true } : null),
      ...(previous.toolHistoryAfter === undefined ? { captureToolHistoryAfter: true } : null),
    };
  },
});
// Immutable nodes use indexed entry reads, not document families: Durable retains loaded
// document trackers for its lifetime. Only StateDoc (bounded views/DAG + logarithmic forest) is live.
const NodeEntry = defineEntry<MemoryNode>("cake.chat-memory-node/v1");
const AntigravityStateDoc = defineDoc<ChatMemoryState>({
  kind: "cake.chat-memory-antigravity-state",
  version: 1,
  scope: "conversation",
  checkpointWhen: () => false,
  history: "latest",
  fork: "initial",
  initial: () => initialMemoryTreeState(),
});
const AntigravityNodeEntry = defineEntry<MemoryNode>("cake.chat-memory-antigravity-node/v1");

/** One main-process log line per failed summary. The excerpt is bounded and single-line
 * (memoryErrorExcerpt); request size is bytes, never the request itself. */
const logMemorySummaryFailure = (failure: MemorySummaryFailure) =>
  console.warn("Cake Chat memory summary failed", failure);

// SAFETY: SDK ids are branded numbers; values here come from Durable or schema-validated persisted Id fields.
const entryId = (value: number) => value as EntryId;

/** Originals after the newest indexed one; the scan stops at UNCOVERED_SCAN_LIMIT. */
interface UncoveredOriginals {
  count: number;
  fromEntryId?: number;
  throughEntryId?: number;
  capped: boolean;
}

export interface DurableMemoryOptions {
  readonly budget: () => number;
  readonly strictSummaryFailures?: boolean;
  readonly onConsolidating?: () => void;
  readonly onProgress?: MemoryTreeOptions["onProgress"];
  readonly now?: () => number;
  /** Safe category/model/range diagnostics; never provider bodies or causes. */
  readonly onExcerpt?: MemoryTreeOptions["onExcerpt"];
  /** One call per failed summary, with a bounded raw-error excerpt, for the log. */
  readonly onFailure?: MemoryTreeOptions["onFailure"];
  readonly healGenerations?: MemoryTreeOptions["healGenerations"];
  readonly summarize: (input: {
    instructions: string;
    context: string;
    signal: AbortSignal;
    onModel?: (model: string) => void;
    onUsage?: ProviderUsageObservation;
    previous?: readonly { role: "user" | "assistant"; text: string }[];
    tools?: CompletionChat["tools"];
  }) => Promise<string>;
}

function durableMessageText(message: Message, includeTools = true): string {
  if (message.role === "system") return "";
  if (message.role === "toolResult") {
    if (!includeTools) return "";
    return `tool-result: ${JSON.stringify({
      ...message,
      content: message.content.map((block) =>
        block.type === "image"
          ? { type: "text", text: `[image attached: ${block.mimeType}; zoom for the original]` }
          : block,
      ),
    })}`;
  }
  if (message.role === "assistant")
    return message.content
      .flatMap((block) =>
        block.type === "text" && block.text.trim()
          ? [`talk: ${block.text}`]
          : includeTools && block.type === "toolCall"
            ? [
                `tool-call: ${JSON.stringify({ type: block.type, id: block.id, name: block.name, arguments: block.arguments })}`,
              ]
            : [],
      )
      .join("\n"); // Provider reasoning and assistant error metadata stay in originals.
  const rawText = Array.isArray(message.content)
    ? message.content
        .map((block) =>
          block.type === "text" ? block.text : "[image attached; zoom for the original]",
        )
        .join("\n")
    : message.content;
  const input = message.role === "user" ? durableInputPresentation(rawText) : undefined;
  if (input?.internal?._tag === "AgentUpdate")
    return `work: [${input.internal.update.source.title}] ${input.internal.update.text}`;
  if (input?.internal?._tag === "UserWithReminders" && input.internal.userText !== undefined) {
    const work = [
      ...[...(input.internal.reportNotices ?? []), ...input.internal.notices].map(
        (notice) => `work: [${notice.crossSession.sender.title}] ${notice.text}`,
      ),
      ...(input.internal.updates ?? []).map(
        (update) => `work: [${update.source.title}] ${update.text}`,
      ),
    ];
    return [...work, `user: ${input.internal.userText}`].join("\n");
  }
  const text =
    input?.internal?._tag === "UserWithReminders"
      ? input.internal.text
      : input?.internal?._tag === "UpdateBatch"
        ? withoutPassiveNotices(input.body, input.internal)
        : (input?.body ?? rawText);
  if (input?.subagentReport)
    return `work: received worker report ${JSON.stringify(input.subagentReport)}; receipt does not establish user-facing communication: ${text}`;
  // A schedule the agent or user set earlier fired; it is not something the user just said.
  const scheduled = parseScheduledMessage(text);
  if (scheduled)
    return `work: scheduled message fired (set ${scheduled.origin.createdAt}): ${scheduled.text}`;
  const context = splitContextReminders(text);
  if (context.reminders.length) {
    const work = context.reminders
      .filter(
        (item) =>
          item.title === "Cake · reference notifications" ||
          item.title === "Cake · session updates",
      )
      .map((item) =>
        item.title === "Cake · reference notifications"
          ? `work: received workflow context; user-facing handling not established by intake (current obligations live in sessions.reports): ${item.text}`
          : `work: received session updates; receipt is not communication (decisions live in sessions.completions): ${item.text}`,
      );
    return [...work, ...(context.text ? [`user: ${context.text}`] : [])].join("\n");
  }
  const report = parseCrossSessionMessage(text);
  if (report) return `work: [${report.metadata.sender.title}] ${report.text}`;
  if (/^Background subagent\b/.test(text)) return `work: ${text}`;
  return `user: ${text}`;
}
const sourceText = (entry: EntryRecord, includeTools = true) => {
  const external = durableAntigravityOriginal(entry);
  if (external?.text)
    return `${external.role === "user" ? "user" : "talk (Antigravity)"}: ${external.text}`;
  const imported = durableSideChatImport(entry);
  if (imported) return importedHistoryText(imported);
  // Only originals enter the tree. Reset handoffs, system declarations, emergency
  // compaction summaries and our derived nodes must never be summarized a second time.
  if (entry.kind === ASSISTANT_CONTEXT_ENTRY)
    return (
      "work: " + Schema.decodeUnknownSync(Schema.Struct({ text: Schema.String }))(entry.data).text
    );
  if (!["pi.user", "pi.assistant", "pi.tool-result"].includes(entry.kind)) return "";
  return (
    entry.model
      ?.map((message) => durableMessageText(message, includeTools))
      .filter(Boolean)
      .join("\n") ?? ""
  );
};
const line = (node: AnchoredNode) => {
  const recovery = isDegradedMemoryNode(node)
    ? `[originals=${node.fromEntryId}..${node.throughEntryId}] `
    : "";
  return `${node.id}+${node.n}|${recovery}${node.text.replace(/\s*\n\s*/g, " ")}`;
};
const render = (nodes: readonly AnchoredNode[]) =>
  `<chat>\n${nodes.some(isDegradedMemoryNode) ? `${MEMORY_DEGRADED_WARNING}\n` : ""}${nodes.map(line).join("\n")}\n</chat>`;
/** One serialized caller owns indexing. No lifetime transcript or node cache is retained. */
export function createDurableChatMemory(
  harness: Harness,
  root: Conversation,
  storage: Storage,
  options: DurableMemoryOptions,
  transportSource?: (entry: EntryRecord) => string,
) {
  const memoryState = transportSource ? AntigravityStateDoc : StateDoc;
  const memoryNode = transportSource ? AntigravityNodeEntry : NodeEntry;
  const source = transportSource ?? sourceText;
  const contextFor = (signal: AbortSignal) => withAbortSignal(signal, BACKGROUND_CONTEXT);
  let toolHistoryAfter = 0;
  /** Runtime boot calls this before admitting new inputs, including for an old
   * conversation that has no index yet. The saved boundary never moves on reopen. */
  const initializeToolPolicy = async (signal: AbortSignal) => {
    const snapshot = await harness.snapshot(memoryState, root.id, contextFor(signal));
    if (snapshot && !snapshot.captureToolHistoryAfter) return;
    const through = (await root.entries({}, 1, undefined, contextFor(signal))).items[0]?.id ?? 0;
    await root.commit(async (tx) => {
      const doc = await tx.doc(memoryState, root.id);
      if (snapshot && !doc.captureToolHistoryAfter) return;
      doc.toolHistoryAfter = through;
      delete doc.captureToolHistoryAfter;
    }, contextFor(signal));
  };
  const state = async (signal: AbortSignal) => {
    const snapshot = await harness.snapshot(memoryState, root.id, contextFor(signal));
    toolHistoryAfter = snapshot?.toolHistoryAfter ?? 0;
    return structuredClone(
      await Schema.decodeUnknownPromise(MemoryTreeState)(snapshot ?? initialMemoryTreeState()),
    );
  };
  const node = async (ref: number, signal: AbortSignal): Promise<StoredNode> => {
    const entry = (await storage.entry(root.id, entryId(ref), contextFor(signal)))?.entry;
    if (!memoryNode.is(entry)) throw new Error(`Missing Cake Chat summary entry ${ref}`);
    return { ...(await Schema.decodeUnknownPromise(MemoryNode)(entry.data)), entry: entry.id };
  };
  const tree = createMemoryTree(
    {
      state,
      node,
      save: (value, signal) =>
        root.commit(async (tx) => {
          const doc = await tx.doc(memoryState, root.id);
          Object.assign(doc, value);
          if (!value.pending) delete doc.pending;
        }, contextFor(signal)),
      append: async (value, current, assigned, signal) => {
        await root.commit(async (tx) => {
          const stored = await tx.appendEntry(memoryNode, root.id, { data: value });
          assigned(stored.id);
          Object.assign(await tx.doc(memoryState, root.id), current);
        }, contextFor(signal));
      },
      appendNode: (value, signal) =>
        root.commit(
          async (tx) => (await tx.appendEntry(memoryNode, root.id, { data: value })).id,
          contextFor(signal),
        ),
      original: async (ref, signal) => {
        const original = (await storage.entry(root.id, entryId(ref), contextFor(signal)))?.entry;
        if (!original) throw new MemorySummaryError({ reason: "missing-original" });
        return (
          source(original, original.id > toolHistoryAfter) ||
          "Historical tool traffic omitted from automatic memory; the original remains retrievable."
        );
      },
      // The summarizer sees only its own fixed instructions and the history it summarizes:
      // never the chat's system prompt, project instructions or tools.
      context: async () => ({ instructions: MEMORY_COMPACTOR_PROMPT, tools: [] }),
      render: transportSource
        ? (nodes) => nodes.map((node) => node.text.replace(/\p{Cc}+/gu, " ").trim()).join("\n")
        : render,
    },
    {
      ...options,
      onFailure: options.onFailure ?? logMemorySummaryFailure,
      extractive: Boolean(transportSource),
      compactionPolicy: MEMORY_COMPACTOR_PROMPT,
    },
  );
  const { sourceRange, save, fitViews, plan, build, lookupIndexed } = tree;

  const synchronize = async (
    signal: AbortSignal,
    cutoff?: EntryId,
    budget = options.budget(),
    batch: {
      maxOriginals?: number;
      readyOnly?: boolean;
      work?: MemoryWork;
      retryRange?: Parameters<typeof build>[3];
    } = {},
  ): Promise<DurableChatMemoryView & { complete: boolean; memoryRanges: MemoryHeadRange[] }> => {
    const work = batch.work ?? memoryWork(signal);
    signal = work.signal;
    let snapshot = await harness.snapshot(memoryState, root.id, contextFor(signal));
    if (snapshot?.captureToolHistoryAfter) {
      await initializeToolPolicy(signal);
      snapshot = await harness.snapshot(memoryState, root.id, contextFor(signal));
    }
    if (snapshot?.recoverRetained) {
      const recovered = await recoverRetainedMemory(root, await state(signal), signal);
      await root.commit(async (tx) => {
        const doc = await tx.doc(memoryState, root.id);
        if (!doc.recoverRetained) return;
        if (recovered) {
          Object.assign(doc, recovered);
          delete doc.pending;
          delete doc.reference;
        }
        delete doc.recoverRetained;
      }, contextFor(signal));
    }
    const current = await state(signal);
    // Advisory cache refresh may only consume a complete persisted index. Never
    // wait on a pending DAG (including a serial merge chain) or launch providers.
    const incomplete = () => ({
      text: "",
      complete: false,
      memoryRanges: [],
      bytes: 0,
      sourceCount: current.count,
      partCount: current.parts.length,
    });
    let processed = 0;
    const historicalWork: MemoryWork = {
      ...work,
      async complete() {
        signal.throwIfAborted();
        throw new MemorySummaryError({ reason: "completion-skipped" });
      },
    };
    if (current.pending) {
      if (batch.readyOnly) return incomplete();
      processed += current.pending.jobs.filter(
        (job) => job.n === 1 && job.id >= current.count,
      ).length;
      const historical = current.pending.jobs.every(
        (job) => job.original === undefined || job.original <= toolHistoryAfter,
      );
      await build(current, historical ? historicalWork : work, budget, batch.retryRange);
    }
    const buildOriginals = async (originals: readonly EntryRecord[]) => {
      await plan(current, originals, signal);
      const historical = originals.every((original) => original.id <= toolHistoryAfter);
      await build(current, historical ? historicalWork : work, budget);
      processed += originals.length;
    };
    const newest =
      cutoff ?? (await root.entries({}, 1, undefined, contextFor(signal))).items[0]?.id;
    let complete = true;
    if (newest !== undefined) {
      let cursor: Cursor | undefined;
      const query: Omit<EntryQuery, "conversationId"> = { order: "ascending", maxEntryId: newest };
      if (current.through !== null)
        Object.assign(query, { minEntryId: entryId(current.through + 1) });
      scan: do {
        const page = await root.entries(query, 64, cursor, contextFor(signal));
        const originals: EntryRecord[] = [];
        let skipped: number | undefined;
        for (const original of page.items) {
          signal.throwIfAborted();
          if (source(original, original.id > toolHistoryAfter)) {
            if (batch.readyOnly) return incomplete();
            const firstOriginal = originals[0];
            if (
              firstOriginal &&
              firstOriginal.id <= toolHistoryAfter &&
              original.id > toolHistoryAfter
            ) {
              await buildOriginals(originals);
              originals.length = 0;
            }
            if (processed + originals.length >= (batch.maxOriginals ?? Infinity)) {
              if (originals.length) {
                await buildOriginals(originals);
              }
              complete = false;
              break scan;
            }
            originals.push(original);
          } else skipped = original.id;
        }
        if (originals.length) {
          await buildOriginals(originals);
        }
        if (skipped !== undefined) current.through = Math.max(current.through ?? -1, skipped);
        cursor = page.next;
      } while (cursor !== undefined);
    }
    const { text, visible } = await fitViews(current, signal, budget);
    await save(current, signal);
    if (memoryBytes(text) > current.budget) {
      if (batch.readyOnly) return incomplete();
      throw new Error("Cake Chat history cannot fit its memory budget");
    }
    return {
      text,
      complete,
      memoryRanges: transportSource
        ? []
        : visible.map(({ id, n, fromEntryId, throughEntryId }) => ({
            id,
            n,
            fromEntryId,
            throughEntryId,
          })),
      bytes: memoryBytes(text),
      sourceCount: current.count,
      partCount: current.parts.length,
    };
  };

  const lookup = async (id: number, n: number, signal: AbortSignal) => {
    const found = await lookupIndexed(id, n, signal).catch((error: unknown) => {
      if (!(error instanceof MemoryRangeError)) throw error;
      throw new Error(
        error.reason === "invalid-range"
          ? `No memory line ${id}+${n}. Use an existing id+n from <chat> or Zoom children: id is a nonnegative integer, n is a power of two (1, 2, 4, ...), id must be divisible by n, and the range must be indexed. For an unavailable range, use archive_search with the old line's [originals=A..B] bounds or a specific query, then archive_read.`
          : `Memory line ${id}+${n} is not ready. Use another current <chat> range, or archive_search with a specific query or [originals=A..B] bounds if present, then archive_read.`,
      );
    });
    const { head } = await root.context(contextFor(signal));
    const { hasHandoff, ranges } = advertisedMemoryHead(head);
    // Recovery can restore older nodes; repair can write newer nodes for the
    // same history. Verify against the original bounds advertised by this head.
    let stale = false;
    let verifiedHeadRange = false;
    for (const range of ranges) {
      if (id < range.id || id + n > range.id + range.n) continue;
      const advertised =
        range.id === id && range.n === n
          ? found
          : await lookupIndexed(range.id, range.n, signal).catch((error: unknown) => {
              if (error instanceof MemoryRangeError) return undefined;
              throw error;
            });
      const bounds = advertised && (await sourceRange(advertised, signal));
      verifiedHeadRange = true;
      if (
        bounds?.fromEntryId !== range.fromEntryId ||
        bounds?.throughEntryId !== range.throughEntryId
      ) {
        stale = true;
        break;
      }
    }
    // A legacy unbounded head cannot prove identity for newer nodes.
    if (!verifiedHeadRange && head !== undefined && found.entry > head.id && hasHandoff)
      stale = true;
    if (stale)
      throw new Error(
        "The memory index was rebuilt; this id+n handle is stale and may now identify different history. Do not retry these coordinates. Use archive_search with [originals=A..B] from the old memory line (fromEntryId=A, throughEntryId=B), or a specific query if it has no bounds, then archive_read. Fresh Zoom handles arrive in <chat> at the next memory handoff; only then use those refreshed ranges.",
      );
    return found;
  };

  const zoom = async (
    id: number,
    n: number,
    signal: AbortSignal,
    page: { offset?: number; maxChars?: number } = {},
  ) => {
    const offset = page.offset ?? 0;
    const maxChars = page.maxChars ?? 8_000;
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new Error("offset must be a nonnegative UTF-16 character offset; start at 0");
    if (!Number.isSafeInteger(maxChars) || maxChars < 1 || maxChars > 8_000)
      throw new Error("maxChars must be an integer from 1 to 8000");
    if (n !== 1 && (page.offset !== undefined || page.maxChars !== undefined))
      throw new Error("offset and maxChars page originals only; expand to n=1 first");
    const found = await lookup(id, n, signal);
    if (found.n === 1) {
      if (found.original === undefined) throw new Error("Cake Chat summary has no original");
      const original = (await storage.entry(root.id, entryId(found.original), contextFor(signal)))
        ?.entry;
      if (!original) throw new Error("Cake Chat original is missing");
      const text = `${id}+0|[originals=${found.original}..${found.original}] ${sourceText(original)}`;
      if (offset > text.length)
        throw new Error(
          `offset exceeds this original's ${text.length} UTF-16 characters; start at 0 or follow nextOffset`,
        );
      const slice = text.slice(offset, offset + maxChars);
      return {
        text: slice,
        messages: original.model ?? [],
        page: {
          id,
          n: 1,
          entryId: found.original,
          offset,
          totalChars: text.length,
          nextOffset: offset + slice.length < text.length ? offset + slice.length : null,
        },
      };
    }
    const children = await Promise.all(found.children!.map((ref) => node(ref, signal)));
    return {
      text: (await Promise.all(children.map((child) => tree.presented(child, signal))))
        .map(line)
        .join("\n"),
      messages: [],
    };
  };
  const inspect = async (
    id: number,
    n: number,
    signal: AbortSignal,
  ): Promise<ContextInspection> => {
    const found = await lookup(id, n, signal);
    if (found.children) {
      const children = await Promise.all(found.children.map((ref) => node(ref, signal)));
      return {
        sources: children.map((child) => ({
          id: `memory-${child.id}+${child.n}`,
          title: child.text,
          kind: "summary",
          summaryDepth: 1 + Math.log2(child.n),
          source: `Pi Durable summary ${child.id}+${child.n}`,
          detail: { memoryId: child.id, memoryCount: child.n },
          memoryStatus: isDegradedMemoryNode(child)
            ? degradedNodeStatus(child.degraded, child.n, tree.healable(child))
            : { state: "healthy" },
        })),
      };
    }
    if (found.original === undefined) throw new Error("Cake Chat summary has no original");
    const original = (await storage.entry(root.id, entryId(found.original), contextFor(signal)))
      ?.entry;
    if (!original) throw new Error("Cake Chat original is missing");
    return {
      sources: (original.model ?? []).map((message, index) => ({
        ...contextMessage(
          `original-${original.id}-${index}`,
          message.role,
          withoutDurableInputPresentation(message).content,
        ),
        source: `Pi Durable entry ${original.id}`,
      })),
    };
  };
  /** Read-only: persisted tree health plus originals not yet in the index. Never builds. */
  const status = async (signal: AbortSignal) => {
    const current = await state(signal);
    const health = await memoryHealth(current, tree.node, tree.sourceRange, tree.healable, signal);
    const uncovered: UncoveredOriginals = { count: 0, capped: false };
    let scanned = 0;
    let cursor: Cursor | undefined;
    do {
      const page = await root.entries(
        { order: "ascending", minEntryId: entryId(health.indexedThrough + 1) },
        64,
        cursor,
        contextFor(signal),
      );
      for (const entry of page.items) {
        if (++scanned > UNCOVERED_SCAN_LIMIT) {
          uncovered.capped = true;
          break;
        }
        if (!source(entry, entry.id > toolHistoryAfter)) continue;
        uncovered.count += 1;
        uncovered.fromEntryId ??= entry.id;
        uncovered.throughEntryId = entry.id;
      }
      cursor = page.next;
    } while (cursor !== undefined && !uncovered.capped);
    return { ...health, uncovered };
  };
  return {
    initializeToolPolicy,
    synchronize,
    zoom,
    inspect,
    status,
    repair: tree.repair,
    healCandidates: tree.healCandidates,
    healEstimate: tree.healEstimate,
    healNode: tree.healNode,
    healFold: tree.healFold,
  };
}
