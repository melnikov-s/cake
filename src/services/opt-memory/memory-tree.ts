import { Schema, Struct } from "effect";
import type { CompletionChat, CompletionFailureCategory } from "../../contracts/pi/model-data";
import type { ProviderUsageObservation } from "../../contracts/pi/request-observation";
import { CakeChatMemoryBlocker } from "../../contracts/cake-chats/memory-blocker";
import type { CakeChatMemoryProgress } from "../../contracts/cake-chats/memory-status";
import { MEMORY_INPUT_BYTES, MEMORY_NODE_BYTES, memoryBytes, utf8Slice } from "./memory-policy";
import {
  abortableMemoryTask,
  MemoryFailureReason,
  MemorySummaryError,
  type MemoryWork,
} from "./memory-work";

const Id = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Range = Schema.Struct({ id: Id, n: Schema.Int.check(Schema.isGreaterThan(0)), entry: Id });
export const MemoryDegradation = Schema.Struct({
  reason: MemoryFailureReason,
  attempts: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  model: Schema.optionalKey(Schema.String),
  /** Short excerpt of the last failed call's raw message (see memoryErrorExcerpt). */
  error: Schema.optionalKey(Schema.String),
  /** The heal generation (SUMMARY_HEAL_GENERATIONS) this failure was recorded under. Absent:
   * before healing existed. */
  healGeneration: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  /** Epoch milliseconds of the last attempt. */
  at: Schema.optionalKey(Schema.Number),
});
export type MemoryDegradation = Schema.Schema.Type<typeof MemoryDegradation>;
export const MemoryNode = Schema.Struct({
  id: Range.fields.id,
  n: Range.fields.n,
  text: Schema.NonEmptyString,
  degraded: Schema.optionalKey(MemoryDegradation),
  original: Schema.optionalKey(Id),
  children: Schema.optionalKey(Schema.mutable(Schema.Tuple([Id, Id]))),
});
export type MemoryNode = Schema.Schema.Type<typeof MemoryNode>;
export type StoredNode = MemoryNode & { readonly entry: number };
const Part = Schema.Struct({ ...Range.fields, ancestors: Schema.mutable(Schema.Array(Id)) });
type Part = Schema.Schema.Type<typeof Part>;
const Link = Schema.Union([Schema.Struct({ entry: Id }), Schema.Struct({ job: Id })]);
const Job = Schema.Struct({
  id: Id,
  n: Schema.Int.check(Schema.isGreaterThan(0)),
  original: Schema.optionalKey(Id),
  left: Schema.optionalKey(Link),
  right: Schema.optionalKey(Link),
  entry: Schema.mutableKey(Schema.optionalKey(Id)),
  /** Last strict-mode failure of this still-unbuilt job; attempts accumulate across passes. */
  failure: Schema.mutableKey(Schema.optionalKey(MemoryDegradation)),
});
const Reference = Schema.Struct({
  parts: Schema.mutableKey(Schema.mutable(Schema.Array(Part))),
  shrinking: Schema.mutableKey(Schema.Boolean),
});
const Pending = Schema.Struct({
  jobs: Schema.mutable(Schema.Array(Job)),
  forest: Schema.mutable(Schema.Array(Schema.Struct({ id: Id, n: Schema.Int, link: Link }))),
});
export const MemoryTreeState = Schema.Struct({
  through: Schema.mutableKey(Schema.NullOr(Id)),
  count: Schema.mutableKey(Id),
  budget: Schema.mutableKey(Id),
  shrinking: Schema.mutableKey(Schema.Boolean),
  forest: Schema.mutableKey(Schema.mutable(Schema.Array(Range))),
  parts: Schema.mutableKey(Schema.mutable(Schema.Array(Part))),
  reference: Schema.mutableKey(Schema.optionalKey(Reference)),
  pending: Schema.mutableKey(Schema.optionalKey(Pending)),
});
export type MemoryTreeState = Schema.Schema.Type<typeof MemoryTreeState>;
export const initialMemoryTreeState = (): MemoryTreeState => ({
  through: null,
  count: 0,
  budget: 0,
  shrinking: false,
  forest: [],
  parts: [],
});

/** A degraded node the heal can rebuild now; `children` are its valid sources when merged. */
export type HealCandidate = {
  readonly node: StoredNode;
  readonly children?: readonly [StoredNode, StoredNode];
};
/** A rebuilt node persisted unattached: `target` is the entry it replaces. */
export const HealReplacement = Schema.Struct({
  id: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  n: Schema.Int.check(Schema.isGreaterThan(0)),
  target: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  entry: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type HealReplacement = Schema.Schema.Type<typeof HealReplacement>;

export type SourceRange = { readonly fromEntryId: number; readonly throughEntryId: number };
export type AnchoredNode = StoredNode & SourceRange;
/** Bound one request's <input>: head and tail of an oversized original, never a model overflow. */
const boundedInput = (text: string) => {
  const bytes = memoryBytes(text);
  if (bytes <= MEMORY_INPUT_BYTES) return text;
  const half = Math.floor(MEMORY_INPUT_BYTES / 2);
  const head = utf8Slice(text, half);
  const tail = utf8Slice(text, half, "end");
  return `${head}\n[… ${bytes - memoryBytes(head) - memoryBytes(tail)} bytes omitted; zoom for the original …]\n${tail}`;
};
export const isDegradedMemoryNode = (node: MemoryNode) =>
  node.degraded !== undefined || /^\[excerpt; summary (?:unavailable|deferred)\]/.test(node.text);
export const MEMORY_DEGRADED_WARNING =
  "Some memory summaries are pending; use id+n Zoom or [originals=A..B] with archive_search/archive_read for full evidence.";
const EXCERPT_JOIN = " … ";
/** Only original text or valid summaries may enter this bounded degraded view. */
const excerpt = (sources: readonly string[], limit = MEMORY_NODE_BYTES) => {
  if (!sources.length) return utf8Slice("Original content unavailable.", limit);
  const room = limit - memoryBytes(EXCERPT_JOIN) * (sources.length - 1);
  const each = Math.max(0, Math.floor(room / sources.length));
  return (
    sources
      .map((source) => utf8Slice(source.replace(/\s+/g, " ").trim(), each))
      .join(EXCERPT_JOIN) || utf8Slice("Original content unavailable.", limit)
  );
};

/**
 * Failure categories that were Cake bugs, by the Cake fix that made them succeed. A degraded
 * node whose reason is listed under a generation newer than its own healGeneration is
 * rebuilt by the Context dialog's "Fix all"; a rebuild that fails again is stamped with the
 * current generation, so it is not retried until a later fix adds a generation. Genuine model
 * failures (transient, output-limit, empty, tool calls...) are never listed. To requeue a newly
 * fixed Cake bug, append a generation naming its reasons and fix.
 */
export type SummaryHealGenerations = ReadonlyArray<{
  readonly generation: number;
  readonly reasons: readonly CompletionFailureCategory[];
  readonly fix: string;
}>;
const SUMMARY_HEAL_GENERATIONS: SummaryHealGenerations = [
  {
    generation: 1,
    reasons: ["configuration", "invalid-request"],
    fix: "Chat summaries accept system prompts over 32,000 characters (78cac1ea5)",
  },
];
const currentHealGeneration = (generations: SummaryHealGenerations) =>
  Math.max(0, ...generations.map(({ generation }) => generation));
/** Its own summary failed for a reason a Cake fix newer than the failure has resolved. */
const isHealableFailure = (node: MemoryNode, generations: SummaryHealGenerations) => {
  const failure = node.degraded;
  return (
    failure !== undefined &&
    generations.some(
      ({ generation, reasons }) =>
        generation > (failure.healGeneration ?? 0) &&
        reasons.some((reason) => reason === failure.reason),
    )
  );
};
/** Degraded only because a source below it is; rebuildable once its children are valid. */
const isDependentNode = (node: MemoryNode) =>
  node.children !== undefined &&
  isDegradedMemoryNode(node) &&
  (node.degraded === undefined || node.degraded.reason === "degraded-source");

/** One failed summary, for the log line; `error` is a bounded excerpt, never a body. */
export interface MemorySummaryFailure {
  readonly id: number;
  readonly n: number;
  readonly fromEntryId?: number;
  readonly throughEntryId?: number;
  readonly reason: MemoryDegradation["reason"];
  readonly model?: string;
  readonly attempts: number;
  /** UTF-8 bytes of instructions + request context + correction turns. */
  readonly requestBytes: number;
  readonly error?: string;
}

export class MemoryRangeError extends Schema.TaggedError<MemoryRangeError>()("MemoryRangeError", {
  reason: Schema.Literals(["invalid-range", "not-ready"]),
  message: Schema.String,
}) {}

export class MemoryIndexSummaryError extends Schema.TaggedError<MemoryIndexSummaryError>()(
  "MemoryIndexSummaryError",
  {
    ...CakeChatMemoryBlocker.fields,
    // Status details persisted on the pending job, not in the chat projection's blocker.
    attempts: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    at: Schema.optionalKey(Schema.Number),
  },
) {}

export interface MemoryTreeOptions {
  readonly compactionPolicy: string;
  readonly strictSummaryFailures?: boolean;
  /** Local-only bounded excerpts for transport views that must not call a model. */
  readonly extractive?: boolean;
  readonly onConsolidating?: () => void;
  /** Live progress of a build pass; undefined when the pass ends. Never persisted. */
  readonly onProgress?: (progress: CakeChatMemoryProgress | undefined) => void;
  readonly now?: () => number;
  readonly onExcerpt?: (line: { id: number; n: number } & SourceRange & MemoryDegradation) => void;
  /** Exactly once per summary that ends without a usable answer. */
  readonly onFailure?: (failure: MemorySummaryFailure) => void;
  /** Defaults to SUMMARY_HEAL_GENERATIONS; tests model a Cake upgrade with an older table. */
  readonly healGenerations?: SummaryHealGenerations;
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

/** Adapter owns originals, node/state persistence and presentation. append atomically
 * publishes an immutable node and its job checkpoint; complete() never runs inside it.
 * The caller serializes the tree's operations for the lifetime of a memory. */
export interface MemoryTreeAdapter {
  readonly state: (signal: AbortSignal) => Promise<MemoryTreeState>;
  readonly node: (entry: number, signal: AbortSignal) => Promise<StoredNode>;
  readonly save: (state: MemoryTreeState, signal: AbortSignal) => Promise<void>;
  readonly append: (
    node: MemoryNode,
    state: MemoryTreeState,
    assigned: (entry: number) => void,
    signal: AbortSignal,
  ) => Promise<void>;
  /** Persist an immutable node without touching the tree state; returns its entry. */
  readonly appendNode: (node: MemoryNode, signal: AbortSignal) => Promise<number>;
  readonly original: (entry: number, signal: AbortSignal) => Promise<string>;
  readonly context: (
    signal: AbortSignal,
  ) => Promise<{ instructions: string; tools: CompletionChat["tools"] }>;
  readonly render: (nodes: readonly AnchoredNode[]) => string;
}

export function createMemoryTree(adapter: MemoryTreeAdapter, options: MemoryTreeOptions) {
  const { state, node, save, render } = adapter;
  const healGenerations = options.healGenerations ?? SUMMARY_HEAL_GENERATIONS;
  const healGeneration = currentHealGeneration(healGenerations);
  const healable = (item: MemoryNode) => isHealableFailure(item, healGenerations);
  const now = () => options.now?.() ?? Date.now();
  // Follow only the two boundary paths, never scan a summary's entire subtree.
  // Existing immutable nodes already carry all provenance; no index migration or
  // lifetime cache is needed to recover bounds after restart.
  const sourceRange = async (found: StoredNode, signal: AbortSignal): Promise<SourceRange> => {
    const boundary = async (side: 0 | 1) => {
      let edge = found;
      while (edge.children) edge = await node(edge.children[side], signal);
      if (edge.original === undefined) throw new Error("Memory summary has no original");
      return edge.original;
    };
    if (found.original !== undefined)
      return { fromEntryId: found.original, throughEntryId: found.original };
    const [fromEntryId, throughEntryId] = await Promise.all([boundary(0), boundary(1)]);
    return { fromEntryId, throughEntryId };
  };
  const anchored = async (found: StoredNode, signal: AbortSignal): Promise<AnchoredNode> => ({
    ...found,
    ...(await sourceRange(found, signal)),
  });
  // Legacy fallback strings are never sources. Recover from retained originals or
  // valid children, with a bounded traversal even for a very old collapsed tree.
  const usableSources = async (found: StoredNode, signal: AbortSignal) => {
    const sources: string[] = [];
    let visited = 0;
    const visit = async (item: StoredNode): Promise<void> => {
      signal.throwIfAborted();
      if (++visited > 128 || sources.length >= 8) return;
      if (!isDegradedMemoryNode(item)) {
        sources.push(item.text);
        return;
      }
      if (item.original !== undefined) {
        try {
          sources.push(await adapter.original(item.original, signal));
        } catch (error) {
          signal.throwIfAborted();
          if (!(error instanceof MemorySummaryError) || error.reason !== "missing-original")
            throw error;
        }
      } else if (item.children) {
        for (const entry of item.children) await visit(await node(entry, signal));
      }
    };
    await visit(found);
    return sources;
  };
  const presented = async (found: StoredNode, signal: AbortSignal): Promise<AnchoredNode> => {
    const base = await anchored(found, signal);
    if (!isDegradedMemoryNode(found)) return base;
    return {
      ...base,
      text: excerpt(await usableSources(found, signal)),
      degraded: found.degraded ?? { reason: "degraded-source", attempts: 0 },
    };
  };
  const nodes = async (parts: readonly Part[], signal: AbortSignal) => {
    const result: AnchoredNode[] = [];
    for (const part of parts) result.push(await presented(await node(part.entry, signal), signal));
    return result;
  };
  const summarize = async (
    sources: readonly string[],
    prefix: string,
    task: { id: number; n: number; range?: () => Promise<SourceRange> },
    work: MemoryWork,
    shared: { instructions: string; tools: CompletionChat["tools"] },
    strictFailure = false,
    observeModel?: (model: string) => void,
  ) => {
    work.signal.throwIfAborted();
    const text = sources.join("\n");
    if (memoryBytes(text) <= MEMORY_NODE_BYTES) return { text };
    if (options.extractive) return { text: excerpt(sources) };
    const request =
      task.n === 1
        ? `Compaction: compress message ${task.id} into one line of at most 512 bytes\n(about 70 words), the length of this ruler:\n${"-".repeat(512)}`
        : `Compaction: merge lines ${task.id}+${task.n / 2} and ${task.id + task.n / 2}+${task.n / 2}, adjacent, into one line of at most\n512 bytes (about 70 words), the length of this ruler:\n${"-".repeat(512)}\n<chat> may hold their messages, ${task.id} to ${task.id + task.n - 1}, in more detail: take details\nof them from there too.`;
    // Adapters send the compaction policy as the summarizer's own instructions; this
    // only restores it for an adapter whose instructions omit it.
    const policy = shared.instructions.includes(options.compactionPolicy)
      ? ""
      : `\n${options.compactionPolicy}`;
    const context = `${prefix}\n\n${request}${policy}\n<input>\n${boundedInput(text)}\n</input>`;
    const previous: { role: "user" | "assistant"; text: string }[] = [];
    let shortest: string | undefined;
    let attempts = 0;
    let model: string | undefined;
    let reason: MemoryDegradation["reason"] = "completion-failed";
    let detail: string | undefined;
    let at: number | undefined;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      let answer: string;
      try {
        // Empty is detected inside the call so the provider-boundary retry sees it.
        answer = await work.complete(async (signal) => {
          attempts += 1;
          const text = (
            await options.summarize({
              instructions: shared.instructions,
              tools: shared.tools,
              context,
              previous: [...previous],
              signal,
              ...(work.onUsage ? { onUsage: work.onUsage } : null),
              onModel: (selected) => {
                model = selected.slice(0, 256);
                observeModel?.(model);
              },
            })
          ).trim();
          if (!text) throw new MemorySummaryError({ reason: "empty-summary" });
          return text;
        });
      } catch (error) {
        // Retry policy lives at the provider-call boundary: only transient and empty
        // replies are retried there. Cancellation always propagates.
        work.signal.throwIfAborted();
        if (!(error instanceof MemorySummaryError)) throw error;
        reason = error.reason;
        detail = error.detail;
        at = now();
        break;
      }
      if (shortest === undefined || memoryBytes(answer) < memoryBytes(shortest)) shortest = answer;
      if (memoryBytes(answer) <= MEMORY_NODE_BYTES) return { text: answer };
      // A UTF-8-safe byte cut is a ruler in feedback, never a stored summary.
      const cut = utf8Slice(answer, MEMORY_NODE_BYTES);
      previous.push(
        { role: "assistant", text: answer },
        {
          role: "user",
          text: `Too long: your line is ${memoryBytes(answer)} bytes, over the 512-byte limit. Write the whole line again for the same <input>, cutting just enough of the least valuable items to fit before this cut:\n${cut}| ← LIMIT`,
        },
      );
    }
    // Public chat-memory spec: five attempts, retain the shortest, measure real
    // view bytes. It explicitly tolerates slight oversize, not arbitrary truncation.
    if (shortest !== undefined) return { text: shortest };
    const failed =
      reason !== "completion-skipped" &&
      reason !== "missing-original" &&
      reason !== "degraded-source";
    // A summary skipped by the pass's open circuit (attempts 0) repeats the failure already
    // logged for the call that opened it.
    if (failed && attempts > 0 && options.onFailure) {
      const range = await task.range?.().catch(() => undefined);
      options.onFailure({
        id: task.id,
        n: task.n,
        ...range,
        reason,
        ...(model === undefined ? null : { model }),
        attempts,
        requestBytes:
          memoryBytes(shared.instructions) +
          memoryBytes(context) +
          previous.reduce((total, turn) => total + memoryBytes(turn.text), 0),
        ...(detail === undefined ? null : { error: detail }),
      });
    }
    if (
      strictFailure &&
      reason !== "completion-skipped" &&
      reason !== "missing-original" &&
      reason !== "degraded-source"
    ) {
      const failure = {
        id: task.id,
        n: task.n,
        reason,
        attempts,
        ...(model === undefined ? null : { model }),
        ...(detail === undefined ? null : { error: detail }),
        ...(at === undefined ? null : { at }),
      };
      throw new MemoryIndexSummaryError(failure);
    }
    return {
      text: excerpt(sources),
      degraded: {
        reason,
        attempts,
        ...(model === undefined ? null : { model }),
        ...(detail === undefined ? null : { error: detail }),
        ...(failed ? { healGeneration } : null),
        ...(at === undefined ? null : { at }),
      },
    };
  };

  const fit = async (current: MemoryTreeState, signal: AbortSignal, budget: number) => {
    Schema.decodeUnknownSync(Schema.Int.check(Schema.isGreaterThan(0)))(budget);
    current.budget = budget;
    const visible = await nodes(current.parts, signal);
    if (memoryBytes(render(visible)) > budget) current.shrinking = true;
    if (current.shrinking) {
      options.onConsolidating?.();
      const target = Math.floor(budget / 2);
      while (memoryBytes(render(visible)) > target && visible.length > 1) {
        let best = -1;
        let priority = -Infinity;
        for (let i = 0; i + 1 < visible.length; i += 1) {
          const a = current.parts[i]!;
          const b = current.parts[i + 1]!;
          if (
            a.n !== b.n ||
            a.id % (2 * a.n) !== 0 ||
            b.id !== a.id + a.n ||
            a.ancestors[0] === undefined ||
            a.ancestors[0] !== b.ancestors[0]
          )
            continue;
          const due = (current.count - (b.id + b.n - 1)) / a.n;
          if (due > priority) {
            priority = due;
            best = i;
          }
        }
        if (best < 0) break;
        const part = current.parts[best]!;
        const parent = await node(part.ancestors[0]!, signal);
        current.parts.splice(best, 2, {
          id: parent.id,
          n: parent.n,
          entry: parent.entry,
          ancestors: part.ancestors.slice(1),
        });
        visible.splice(best, 2, await presented(parent, signal));
      }
      current.shrinking = memoryBytes(render(visible)) > target;
    }
    const text = render(visible);
    if (memoryBytes(text) <= budget) return { text, visible };
    // An aligned forest can have several disjoint ranges even when no legal
    // merge remains. The transport view has no recall handles to preserve:
    // fit extracts from its selected ranges, favoring recent ranges if needed.
    if (options.extractive)
      return {
        text: excerpt(
          visible.slice(-Math.max(1, Math.floor(budget / 16))).map((part) => part.text),
          budget,
        ),
        visible: [],
      };
    if (!visible.some(isDegradedMemoryNode)) return { text, visible };
    // Do not wedge a foreground send when even degraded leaves cannot fit. One
    // inclusive original range retains coverage; these are archive, not Zoom IDs.
    const first = visible[0]!;
    const last = visible.at(-1)!;
    const prefix = `<chat>\nMemory degraded; retrieve originals.\n[originals=${first.fromEntryId}..${last.throughEntryId}]`;
    const tail = "\n</chat>";
    const room = budget - memoryBytes(prefix + tail) - 1;
    if (room < 0) return { text, visible };
    const sources = (
      await Promise.all(
        current.parts
          .slice(0, 8)
          .map(async (part) => usableSources(await node(part.entry, signal), signal)),
      )
    )
      .flat()
      .slice(0, 8);
    // Re-read originals/valid children at the final display budget, not excerpts
    // of saved excerpts. The inclusive reference covers any omitted content.
    const bounded = `${prefix}\n${excerpt(sources.slice(0, Math.max(1, Math.floor(room / 16))), room)}${tail}`;
    return { text: memoryBytes(bounded) <= budget ? bounded : prefix + tail, visible: [] };
  };

  const fitViews = async (current: MemoryTreeState, signal: AbortSignal, budget: number) => {
    const before = current.parts.length;
    const view = await fit(current, signal, budget);
    if (current.reference) {
      if (current.parts.length < before) {
        current.reference.parts = structuredClone(current.parts);
        current.reference.shrinking = true;
      }
      const refState = {
        ...current,
        parts: current.reference.parts,
        shrinking: current.reference.shrinking,
      };
      await fit(refState, signal, 32_000);
      current.reference.parts = refState.parts;
      current.reference.shrinking = refState.shrinking;
    }
    return view;
  };

  // A bounded persisted source window gives deterministic IDs without retaining
  // lifetime history. Each source is scanned once; every successful node commits
  // independently. Recovery resumes the same DAG, not a leaf's entire carry chain.
  const plan = async (
    current: MemoryTreeState,
    originals: readonly { id: number }[],
    signal: AbortSignal,
  ) => {
    const jobs: Schema.Schema.Type<typeof Pending>["jobs"] = [];
    const forest: Schema.Schema.Type<typeof Pending>["forest"] = current.forest.map((range) => ({
      id: range.id,
      n: range.n,
      link: { entry: range.entry },
    }));
    for (const [offset, original] of originals.entries()) {
      const leaf = { id: current.count + offset, n: 1, original: original.id };
      jobs.push(leaf);
      let right: Schema.Schema.Type<typeof Pending>["forest"][number] = {
        id: leaf.id,
        n: 1,
        link: { job: jobs.length - 1 },
      };
      while (forest.at(-1)?.n === right.n) {
        const left = forest.pop()!;
        jobs.push({ id: left.id, n: left.n * 2, left: left.link, right: right.link });
        right = { id: left.id, n: left.n * 2, link: { job: jobs.length - 1 } };
      }
      forest.push(right);
    }
    current.pending = { jobs, forest };
    await save(current, signal);
  };

  const build = async (
    current: MemoryTreeState,
    work: MemoryWork,
    budget: number,
    retryRange?: Pick<CakeChatMemoryBlocker, "id" | "n">,
  ) => {
    const pending = current.pending!;
    const stopped = new AbortController();
    const signal = AbortSignal.any([work.signal, stopped.signal]);
    const jobs = pending.jobs;
    const shared = await adapter.context(signal);
    const leaves = jobs.map((job, index) => ({ job, index })).filter(({ job }) => job.n === 1);
    const dependents = new Map<number, number[]>();
    const waiting = new Map<number, number>();
    const ready: number[] = [];
    let nextLeaf = 0;
    let unbuiltBefore = 0;
    const done = (link: Schema.Schema.Type<typeof Link>) =>
      "entry" in link || jobs[link.job]!.entry !== undefined;
    const resolve = (link: Schema.Schema.Type<typeof Link>) =>
      "entry" in link ? link.entry : jobs[link.job]!.entry!;
    for (const [index, job] of jobs.entries()) {
      if (job.entry !== undefined || job.n === 1) continue;
      let count = 0;
      for (const link of [job.left!, job.right!]) {
        if (!done(link) && "job" in link) {
          count += 1;
          const list = dependents.get(link.job) ?? [];
          list.push(index);
          dependents.set(link.job, list);
        }
      }
      waiting.set(index, count);
      if (count === 0) ready.push(index);
    }
    const releaseLeaves = () => {
      while (nextLeaf < leaves.length && unbuiltBefore < 8) {
        const { job, index } = leaves[nextLeaf++]!;
        if (job.entry !== undefined) continue;
        unbuiltBefore += 1;
        ready.push(index);
      }
    };
    const inherit = (parts: Part[], job: Schema.Schema.Type<typeof Job>) => {
      if (job.n === 1 || job.entry === undefined) return;
      for (const part of parts) {
        if (
          job.n > part.n &&
          part.id >= job.id &&
          part.id + part.n <= job.id + job.n &&
          !part.ancestors.includes(job.entry)
        )
          part.ancestors.push(job.entry);
      }
    };
    const updateViews = async () => {
      if (!current.reference)
        current.reference = { parts: structuredClone(current.parts), shrinking: true };
      for (const { job } of leaves) {
        if (job.id < current.count) continue;
        if (job.id !== current.count || job.entry === undefined) break;
        const part = { id: job.id, n: 1, entry: job.entry, ancestors: [] };
        current.parts.push(structuredClone(part));
        current.reference.parts.push(structuredClone(part));
        current.count += 1;
        current.through = job.original!;
      }
      for (const job of jobs) {
        inherit(current.parts, job);
        inherit(current.reference.parts, job);
      }
      await fitViews(current, signal, budget);
    };
    const prefix = async (job: Schema.Schema.Type<typeof Job>) => {
      const end = job.id + (job.n === 1 ? 0 : job.n);
      // count is the built leaf prefix. The reference view contains no future
      // lines or placeholders, even if a later independent leaf finished first.
      const visible: Part[] = [];
      const include = async (found: StoredNode, ancestors: number[]): Promise<void> => {
        if (found.id >= end) return;
        if (found.id + found.n <= end)
          visible.push({ id: found.id, n: found.n, entry: found.entry, ancestors });
        else if (found.children) {
          const parents = [found.entry, ...ancestors];
          await include(await node(found.children[0], signal), parents);
          await include(await node(found.children[1], signal), parents);
        }
      };
      for (const part of current.reference?.parts ?? current.parts)
        await include(await node(part.entry, signal), part.ancestors);
      // Splitting the one line crossing the task boundary can add bytes. Bound
      // that request's built prefix with the same merge policy, never a text cut.
      const { text } = await fit(
        { ...current, count: Math.min(current.count, end), parts: visible, shrinking: false },
        signal,
        32_000,
      );
      return text;
    };
    type Summary = { text: string; degraded?: MemoryDegradation };
    type Completion = { index: number; summary: Summary } | { index: number; error: unknown };
    const active = new Map<number, Promise<Completion>>();
    type Running = CakeChatMemoryProgress["active"][number];
    const running = new Map<number, Running>();
    const progress = () => {
      if (!options.onProgress) return;
      const queued = [
        ...ready,
        ...leaves
          .slice(nextLeaf)
          .filter(({ job }) => job.entry === undefined)
          .map(({ index }) => index),
      ]
        .slice(0, 3)
        .map((index) => ({ id: jobs[index]!.id, n: jobs[index]!.n }));
      options.onProgress({
        active: [...running.values()],
        queued,
        remaining: jobs.filter((job) => job.entry === undefined).length,
      });
    };
    const observe = (index: number, update: Partial<Running>) => {
      const current = running.get(index);
      if (!current) return;
      running.set(index, { ...current, ...update });
      progress();
    };
    const launch = (index: number) => {
      const job = jobs[index]!;
      running.set(index, {
        id: job.id,
        n: job.n,
        ...(job.original === undefined
          ? null
          : { fromEntryId: job.original, throughEntryId: job.original }),
        startedAt: now(),
      });
      const task = (async () => {
        const context = await prefix(job);
        let sources: string[];
        if (job.n === 1) {
          try {
            sources = [await adapter.original(job.original!, signal)];
          } catch (error) {
            signal.throwIfAborted();
            if (!(error instanceof MemorySummaryError) || error.reason !== "missing-original")
              throw error;
            return {
              text: "Original content unavailable.",
              degraded: { reason: "missing-original" as const, attempts: 0 },
            };
          }
        } else {
          const children = await Promise.all(
            [job.left!, job.right!].map((link) => node(resolve(link), signal)),
          );
          if (options.onProgress)
            observe(index, {
              fromEntryId: (await sourceRange(children[0]!, signal)).fromEntryId,
              throughEntryId: (await sourceRange(children[1]!, signal)).throughEntryId,
            });
          if (children.some(isDegradedMemoryNode)) {
            const usable = (
              await Promise.all(children.map((child) => usableSources(child, signal)))
            )
              .flat()
              .slice(0, 8);
            return {
              text: excerpt(usable),
              degraded: { reason: "degraded-source" as const, attempts: 0 },
            };
          }
          sources = children.map((child) => child.text);
        }
        const range =
          job.n === 1
            ? async () => ({ fromEntryId: job.original!, throughEntryId: job.original! })
            : async () => {
                const [left, right] = await Promise.all(
                  [job.left!, job.right!].map(async (link) =>
                    sourceRange(await node(resolve(link), signal), signal),
                  ),
                );
                return { fromEntryId: left!.fromEntryId, throughEntryId: right!.throughEntryId };
              };
        return summarize(
          sources,
          context,
          { id: job.id, n: job.n, range },
          {
            ...work,
            signal,
            complete: (operation) =>
              work.complete((callSignal) => operation(AbortSignal.any([callSignal, signal]))),
          },
          shared,
          options.strictSummaryFailures,
          (model) => observe(index, { model }),
        );
      })();
      active.set(
        index,
        abortableMemoryTask(task, signal).then(
          (summary) => ({ index, summary }),
          (error: unknown) => ({ index, error }),
        ),
      );
    };
    try {
      await updateViews();
      releaseLeaves();
      // An explicit retry starts with the failed job, not already completed work
      // or another independent range from the same bounded source window.
      const retry =
        retryRange &&
        ready.findIndex(
          (index) => jobs[index]?.id === retryRange.id && jobs[index]?.n === retryRange.n,
        );
      if (retry !== undefined && retry >= 0) launch(ready.splice(retry, 1)[0]!);
      let retryingFailedRange = active.size > 0;
      while (ready.length || active.size) {
        signal.throwIfAborted();
        if (!retryingFailedRange) while (ready.length && active.size < 8) launch(ready.shift()!);
        if (!active.size) break;
        progress();
        const result = await Promise.race(active.values());
        retryingFailedRange = false;
        active.delete(result.index);
        running.delete(result.index);
        if ("error" in result) {
          const error = result.error;
          if (!(error instanceof MemoryIndexSummaryError)) throw error;
          // Persist the failure on the still-pending job so status survives restarts.
          const failed = jobs[result.index]!;
          const detail = {
            reason: error.reason,
            attempts: (failed.failure?.attempts ?? 0) + (error.attempts ?? 0),
            ...(error.model === undefined ? null : { model: error.model }),
            ...(error.error === undefined ? null : { error: error.error }),
            ...(error.at === undefined ? null : { at: error.at }),
          };
          failed.failure = detail;
          await save(current, signal);
          throw new MemoryIndexSummaryError({ id: error.id, n: error.n, ...detail });
        }
        signal.throwIfAborted();
        const job = jobs[result.index]!;
        delete job.failure;
        const value = { id: job.id, n: job.n, ...result.summary };
        const built: MemoryNode =
          job.n === 1
            ? { ...value, original: job.original! }
            : { ...value, children: [resolve(job.left!), resolve(job.right!)] };
        await adapter.append(
          built,
          current,
          (entry) => {
            job.entry = entry;
          },
          signal,
        );
        if (built.degraded && built.degraded.attempts > 0)
          options.onExcerpt?.({
            id: job.id,
            n: job.n,
            ...(await sourceRange({ ...built, entry: job.entry! }, signal)),
            ...built.degraded,
          });
        if (job.n === 1) unbuiltBefore -= 1;
        for (const parent of dependents.get(result.index) ?? []) {
          const count = waiting.get(parent)! - 1;
          waiting.set(parent, count);
          if (count === 0) ready.push(parent);
        }
        await updateViews();
        await save(current, signal);
        releaseLeaves();
      }
      current.forest = pending.forest.map((range) => ({
        id: range.id,
        n: range.n,
        entry: resolve(range.link),
      }));
      delete current.pending;
      await save(current, signal);
    } finally {
      stopped.abort();
      // Drain wrappers before releasing the serialized persistence owner. A
      // cancellation-ignoring provider can never publish a late node.
      await Promise.all(active.values());
      running.clear();
      options.onProgress?.(undefined);
    }
  };

  const lookupIndexed = async (id: number, n: number, signal: AbortSignal) => {
    const current = await state(signal);
    if (
      !Number.isSafeInteger(id) ||
      id < 0 ||
      !Number.isSafeInteger(n) ||
      n < 1 ||
      !Number.isInteger(Math.log2(n)) ||
      id % n !== 0 ||
      id + n > current.count
    )
      throw new MemoryRangeError({
        reason: "invalid-range",
        message: `No memory line ${id}+${n}. Use an existing id+n or Zoom children: id is a nonnegative integer, n is a power of two (1, 2, 4, ...), id must be divisible by n, and the range must be indexed.`,
      });
    const pending = current.pending?.jobs.find(
      (job) => job.id === id && job.n === n && job.entry !== undefined,
    );
    if (pending?.entry !== undefined) return node(pending.entry, signal);
    const rootRef = current.forest.find((range) => range.id <= id && range.id + range.n >= id + n);
    if (!rootRef)
      throw new MemoryRangeError({
        reason: "not-ready",
        message: `Memory line ${id}+${n} is not ready. Use another current memory range.`,
      });
    let found = await node(rootRef.entry, signal);
    while (found.n > n) {
      if (!found.children) throw new Error("Memory summary has no children");
      found = await node(found.children[id < found.id + found.n / 2 ? 0 : 1], signal);
    }
    return found;
  };

  /** Explicit bounded repair, never an automatic model-spend loop. Rewrite only
   * degraded nodes and their provenance paths; valid siblings remain immutable.
   * New entries are harmless until one final state publication points at them.
   * Originals, IDs, coverage and the adapter's active context head never change. */
  const repair = async (id: number, n: number, work: MemoryWork) => {
    if (n > 32)
      throw new MemoryRangeError({
        reason: "invalid-range",
        message: "Repair at most 32 originals at a time; choose a smaller aligned range.",
      });
    await lookupIndexed(id, n, work.signal);
    const current = await state(work.signal);
    if (current.pending)
      throw new MemoryRangeError({
        reason: "not-ready",
        message: "Finish pending indexing before repair.",
      });
    const shared = await adapter.context(work.signal);
    const replacements = new Map<number, number>();
    let attempted = 0;
    let repaired = 0;
    const publish = async (before: StoredNode, value: MemoryNode) => {
      let entry = before.entry;
      await adapter.append(
        value,
        current,
        (assigned) => {
          entry = assigned;
        },
        work.signal,
      );
      replacements.set(before.entry, entry);
      return { ...value, entry };
    };
    const rebuild = async (found: StoredNode): Promise<StoredNode> => {
      work.signal.throwIfAborted();
      if (found.id + found.n <= id || found.id >= id + n) return found;
      const inside = found.id >= id && found.id + found.n <= id + n;
      if (inside && !isDegradedMemoryNode(found)) return found;
      let children: StoredNode[] = [];
      if (found.children)
        children = await Promise.all(found.children.map((entry) => node(entry, work.signal)));
      // Sequential postorder bounds repair calls and preserves usable siblings.
      for (let i = 0; i < children.length; i += 1) children[i] = await rebuild(children[i]!);
      const changed = children.some((child, i) => child.entry !== found.children?.[i]);
      let value: MemoryNode = Struct.omit(found, ["entry"]);
      if (isDegradedMemoryNode(found))
        value = {
          ...value,
          degraded: found.degraded ?? { reason: "degraded-source", attempts: 0 },
        };
      if (children.length) value = { ...value, children: [children[0]!.entry, children[1]!.entry] };
      if (
        inside &&
        isDegradedMemoryNode(found) &&
        attempted < 8 &&
        !children.some(isDegradedMemoryNode)
      ) {
        attempted += 1;
        let sources: string[] = children.map((child) => child.text);
        try {
          if (found.original !== undefined)
            sources = [await adapter.original(found.original, work.signal)];
          const summary = await summarize(
            sources,
            "",
            { id: found.id, n: found.n, range: () => sourceRange(found, work.signal) },
            work,
            shared,
          );
          value = { ...value, ...summary };
          if (summary.degraded)
            value = {
              ...value,
              degraded: {
                ...summary.degraded,
                attempts: (found.degraded?.attempts ?? 0) + summary.degraded.attempts,
              },
            };
          else {
            value = Struct.omit(value, ["degraded"]);
            repaired += 1;
          }
        } catch (error) {
          work.signal.throwIfAborted();
          if (!(error instanceof MemorySummaryError) || error.reason !== "missing-original")
            throw error;
          value = {
            ...value,
            text: "Original content unavailable.",
            degraded: { reason: "missing-original", attempts: found.degraded?.attempts ?? 0 },
          };
        }
      } else if (!changed) return found;
      // Do not copy an old recursive excerpt while rebuilding a provenance path.
      if (value.degraded)
        value = {
          ...value,
          text: excerpt(await usableSources({ ...value, entry: found.entry }, work.signal)),
        };
      const result = await publish(found, value);
      if (value.degraded)
        options.onExcerpt?.({
          id: found.id,
          n: found.n,
          ...(await sourceRange(result, work.signal)),
          ...value.degraded,
        });
      return result;
    };
    for (const root of current.forest) await rebuild(await node(root.entry, work.signal));
    const replace = (entry: number) => replacements.get(entry) ?? entry;
    current.forest = current.forest.map((range) => ({ ...range, entry: replace(range.entry) }));
    const remap = (parts: Part[]) =>
      parts.map((part) => ({
        ...part,
        entry: replace(part.entry),
        ancestors: part.ancestors.map(replace),
      }));
    current.parts = remap(current.parts);
    if (current.reference) current.reference.parts = remap(current.reference.parts);
    work.signal.throwIfAborted();
    await save(current, work.signal);
    return { attempted, repaired, calls: work.metrics().calls, automaticRetry: false as const };
  };
  /** Ready, unreserved nodes, newest history first: right subtrees before left.
   * A parent waits until its children are valid in the published tree. Pruned at valid
   * nodes, whose subtrees are valid. Undefined while indexing is pending. */
  const healCandidates = async (
    signal: AbortSignal,
    limit: number,
    reserved: ReadonlySet<number>,
  ) => {
    const current = await state(signal);
    if (current.pending) return undefined;
    const found: HealCandidate[] = [];
    const visit = async (item: StoredNode): Promise<boolean> => {
      signal.throwIfAborted();
      if (!isDegradedMemoryNode(item)) return true;
      if (found.length >= limit || reserved.has(item.entry)) return false;
      let sources: [StoredNode, StoredNode] | undefined;
      if (item.children) {
        const [left, right] = await Promise.all(item.children.map((entry) => node(entry, signal)));
        const rightValid = await visit(right!);
        const leftValid = await visit(left!);
        if (leftValid && rightValid) sources = [left!, right!];
      }
      if (found.length >= limit) return false;
      if (
        item.original !== undefined
          ? healable(item)
          : sources !== undefined && (isDependentNode(item) || healable(item))
      )
        found.push(sources ? { node: item, children: sources } : { node: item });
      return false;
    };
    for (const root of [...current.forest].reverse()) {
      if (found.length >= limit) break;
      await visit(await node(root.entry, signal));
    }
    return found;
  };

  /** Rebuilds still owed, counting each degraded ancestor that will merge once its subtree heals.
   * Full walk of the degraded region; callers refresh it occasionally, not per node. */
  const healEstimate = async (signal: AbortSignal) => {
    const current = await state(signal);
    let broken = 0;
    // A subtree is healable when every degraded node in it is; its rebuilds count either way.
    const walk = async (item: StoredNode): Promise<{ healable: boolean; rebuilds: number }> => {
      signal.throwIfAborted();
      if (!isDegradedMemoryNode(item)) return { healable: true, rebuilds: 0 };
      if (healable(item)) broken += 1;
      if (item.original !== undefined)
        return healable(item) ? { healable: true, rebuilds: 1 } : { healable: false, rebuilds: 0 };
      if (!item.children) return { healable: false, rebuilds: 0 };
      const results = [];
      for (const entry of item.children) results.push(await walk(await node(entry, signal)));
      const below = results.reduce((total, result) => total + result.rebuilds, 0);
      const fixable =
        results.every((result) => result.healable) && (isDependentNode(item) || healable(item));
      return { healable: fixable, rebuilds: below + (fixable ? 1 : 0) };
    };
    let rebuilds = 0;
    for (const root of current.forest)
      rebuilds += (await walk(await node(root.entry, signal))).rebuilds;
    return { broken, rebuilds };
  };

  /** One candidate's rebuild, persisted as an unattached node (see healFold). Returns
   * `{ unavailable }` when the summary model itself is unusable now (configuration, authentication, transient)
   * or the work refused the call: nothing is stamped, so the node stays eligible. */
  const healNode = async (candidate: HealCandidate, work: MemoryWork) => {
    const { node: found, children: sources } = candidate;
    work.signal.throwIfAborted();
    let texts: string[];
    if (sources) texts = sources.map((child) => child.text);
    else {
      try {
        texts = [await adapter.original(found.original!, work.signal)];
      } catch (error) {
        work.signal.throwIfAborted();
        if (!(error instanceof MemorySummaryError) || error.reason !== "missing-original")
          throw error;
        texts = [];
      }
    }
    let value: MemoryNode = Struct.omit(found, ["entry"]);
    if (!texts.length)
      value = {
        ...value,
        text: "Original content unavailable.",
        degraded: { reason: "missing-original", attempts: found.degraded?.attempts ?? 0 },
      };
    else {
      const summary = await summarize(
        texts,
        "",
        { id: found.id, n: found.n, range: () => sourceRange(found, work.signal) },
        work,
        await adapter.context(work.signal),
      );
      if (
        summary.degraded &&
        ["configuration", "authentication", "transient", "completion-skipped"].includes(
          summary.degraded.reason,
        )
      )
        return { unavailable: summary.degraded.reason };
      value = summary.degraded
        ? {
            ...value,
            text: summary.text,
            degraded: {
              ...summary.degraded,
              attempts: (found.degraded?.attempts ?? 0) + summary.degraded.attempts,
              healGeneration,
            },
          }
        : { ...Struct.omit(value, ["degraded"]), text: summary.text };
    }
    const replacement = await adapter.appendNode(value, work.signal);
    if (value.degraded)
      options.onExcerpt?.({
        id: found.id,
        n: found.n,
        ...(await sourceRange(found, work.signal)),
        ...value.degraded,
      });
    return {
      replacement: { id: found.id, n: found.n, target: found.entry, entry: replacement },
      healed: value.degraded === undefined,
    };
  };

  /** Attach rebuilt nodes: republish each provenance path to its forest root and remap the
   * views, in one state save. A target no longer in the tree (repaired meanwhile) is dropped.
   * Returns false, changing nothing, while indexing is pending; the caller retries later. */
  const healFold = async (replacements: readonly HealReplacement[], signal: AbortSignal) => {
    const current = await state(signal);
    if (current.pending) return false;
    if (!replacements.length) return true;
    const direct = new Map(replacements.map((item) => [item.target, item.entry]));
    const swaps = new Map<number, number>();
    const covers = (found: StoredNode) =>
      replacements.some((item) => item.id >= found.id && item.id + item.n <= found.id + found.n);
    const rebuild = async (found: StoredNode): Promise<number> => {
      signal.throwIfAborted();
      const replaced = direct.get(found.entry);
      if (replaced !== undefined) {
        swaps.set(found.entry, replaced);
        return replaced;
      }
      if (!found.children || !covers(found)) return found.entry;
      const left = await rebuild(await node(found.children[0], signal));
      const right = await rebuild(await node(found.children[1], signal));
      if (left === found.children[0] && right === found.children[1]) return found.entry;
      let value: MemoryNode = { ...Struct.omit(found, ["entry"]), children: [left, right] };
      // A still-degraded ancestor re-excerpts its now better sources, as repair does.
      if (isDegradedMemoryNode(found))
        value = {
          ...value,
          text: excerpt(await usableSources({ ...value, entry: found.entry }, signal)),
        };
      const entry = await adapter.appendNode(value, signal);
      swaps.set(found.entry, entry);
      return entry;
    };
    for (const root of current.forest) await rebuild(await node(root.entry, signal));
    if (!swaps.size) return true;
    const replace = (entry: number) => swaps.get(entry) ?? entry;
    current.forest = current.forest.map((range) => ({ ...range, entry: replace(range.entry) }));
    const remap = (parts: Part[]) =>
      parts.map((part) => ({
        ...part,
        entry: replace(part.entry),
        ancestors: part.ancestors.map(replace),
      }));
    current.parts = remap(current.parts);
    if (current.reference) current.reference.parts = remap(current.reference.parts);
    signal.throwIfAborted();
    await save(current, signal);
    return true;
  };

  const children = async (found: StoredNode, signal: AbortSignal) =>
    Promise.all((found.children ?? []).map((ref) => node(ref, signal)));
  return {
    state,
    node,
    sourceRange,
    anchored,
    presented,
    nodes,
    save,
    fitViews,
    plan,
    build,
    repair,
    lookupIndexed,
    children,
    healCandidates,
    healEstimate,
    healNode,
    healFold,
    healable,
  };
}
