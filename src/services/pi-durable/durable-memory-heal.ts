import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { defineDoc, type Conversation, type Harness } from "@earendil-works/pi-durable";
import { Schema } from "effect";
import {
  MEMORY_HEAL_DEFAULT_CONCURRENCY,
  type CakeChatMemoryHealProgress,
  type CakeChatMemoryHealRequest,
  type CakeChatMemoryHealResult,
} from "../../contracts/cake-chats/memory-heal";
import { HealReplacement } from "../opt-memory/memory-tree";
import { memoryWork } from "../opt-memory/memory-work";
import type { createDurableChatMemory } from "./durable-chat-memory";

/** Rebuilt nodes not yet attached to the tree. Attaching needs the indexing owner, which a
 * chat turn may hold; keeping them here means a cancel, yield or restart never loses a paid
 * rebuild. The next run attaches them before choosing new work. */
const HealState = Schema.Struct({ unfolded: Schema.mutable(Schema.Array(HealReplacement)) });
const HealDoc = defineDoc<Schema.Schema.Type<typeof HealState>>({
  kind: "cake.chat-memory-heal",
  version: 1,
  scope: "conversation",
  checkpointWhen: () => false,
  history: "latest",
  fork: "initial",
  initial: () => ({ unfolded: [] }),
});

/** Candidates chosen per pass; each pass attaches its results before choosing again, so a
 * parent is rebuilt in the pass after its children. */
const PASS_SIZE = 16;
/** Passes between full re-estimates of `remaining`; in between it counts down per rebuild. */
const ESTIMATE_EVERY = 16;

const idleProgress = (): CakeChatMemoryHealProgress => ({
  state: "idle",
  concurrency: MEMORY_HEAL_DEFAULT_CONCURRENCY,
  running: 0,
  done: 0,
  failed: 0,
  remaining: 0,
  calls: 0,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  costUsd: 0,
});

/**
 * The on-demand "Fix all" run for one chat's memory. It only runs between the chat's own work:
 * `idle` says when, `pause` is called when a turn, retry or normal summarization starts, and
 * `resume` when the chat is idle again. Model calls happen outside the indexing owner; only
 * attaching results takes it (`exclusive`), briefly and without model calls.
 */
export function createDurableMemoryHeal(deps: {
  readonly harness: Harness;
  readonly root: Conversation;
  readonly memory: Pick<
    ReturnType<typeof createDurableChatMemory>,
    "healCandidates" | "healEstimate" | "healNode" | "healFold"
  >;
  readonly exclusive: <A>(run: () => Promise<A>) => Promise<A>;
  readonly idle: () => Promise<boolean>;
  readonly closing: AbortSignal;
  readonly now: () => number;
  readonly onChanged: () => void;
  readonly onReport: (error: unknown) => void;
}) {
  let progress = idleProgress();
  let active = false;
  let run: Promise<void> | undefined;
  let abort: AbortController | undefined;
  /** A resume arrived while a paused run was still unwinding. */
  let resumeAgain = false;
  let latencyMs = 0;
  const update = (change: Partial<CakeChatMemoryHealProgress>) => {
    progress = { ...progress, ...change };
    deps.onChanged();
  };
  const finish = (state: "done" | "cancelled" | "stopped", stoppedReason?: string) => {
    active = false;
    const { stoppedReason: _, ...rest } = progress;
    progress = {
      ...rest,
      state,
      ...(stoppedReason === undefined ? null : { stoppedReason }),
      ...(state === "done" ? { remaining: 0 } : null),
      finishedAt: deps.now(),
    };
    deps.onChanged();
  };
  /** Attach finished rebuilds. False while normal indexing has a pending pass. */
  const fold = async (signal: AbortSignal) => {
    const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
    const unfolded = [
      ...((await deps.harness.snapshot(HealDoc, deps.root.id, context))?.unfolded ?? []),
    ];
    if (!unfolded.length) return true;
    if (!(await deps.exclusive(() => deps.memory.healFold(unfolded, signal)))) return false;
    const attached = new Set(unfolded.map((item) => item.entry));
    await deps.root.commit(async (tx) => {
      const doc = await tx.doc(HealDoc, deps.root.id);
      doc.unfolded = doc.unfolded
        .filter((item) => !attached.has(item.entry))
        .map((item) => ({ ...item }));
    }, context);
    return true;
  };
  const loop = async (signal: AbortSignal) => {
    const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
    let passes = 0;
    while (active) {
      if (!(await deps.idle())) return;
      signal.throwIfAborted();
      if (progress.state !== "running") update({ state: "running" });
      if (!(await fold(signal))) return;
      if (passes > 0 && passes % ESTIMATE_EVERY === 0)
        update({ remaining: (await deps.memory.healEstimate(signal)).rebuilds });
      const candidates = await deps.memory.healCandidates(signal, PASS_SIZE);
      // Pending normal indexing finishes first; the next idle moment resumes.
      if (!candidates) return;
      if (!candidates.length) return finish("done");
      let unavailable: string | undefined;
      const work = memoryWork(signal, {
        afterCall: (call) => {
          latencyMs += call.latencyMs;
          const calls = progress.calls + 1;
          update({ calls, averageCallMs: latencyMs / calls });
        },
        onUsage: (usage) =>
          update({
            tokens: {
              input: progress.tokens.input + usage.input,
              output: progress.tokens.output + usage.output,
              cacheRead: progress.tokens.cacheRead + usage.cacheRead,
              cacheWrite: progress.tokens.cacheWrite + usage.cacheWrite,
            },
            costUsd: progress.costUsd + usage.costUsd,
          }),
      });
      let next = 0;
      const lane = async () => {
        while (next < candidates.length && unavailable === undefined && active) {
          signal.throwIfAborted();
          const candidate = candidates[next++]!;
          update({ running: progress.running + 1 });
          try {
            const result = await deps.memory.healNode(candidate, work);
            if ("unavailable" in result) {
              unavailable ??= result.unavailable;
              continue;
            }
            await deps.root.commit(async (tx) => {
              (await tx.doc(HealDoc, deps.root.id)).unfolded.push({ ...result.replacement });
            }, context);
            update(
              result.healed
                ? { done: progress.done + 1, remaining: Math.max(0, progress.remaining - 1) }
                : { failed: progress.failed + 1, remaining: Math.max(0, progress.remaining - 1) },
            );
          } finally {
            update({ running: progress.running - 1 });
          }
        }
      };
      const lanes = await Promise.allSettled(
        Array.from({ length: Math.min(progress.concurrency, candidates.length) }, lane),
      );
      const failure = lanes.find((lane) => lane.status === "rejected");
      if (failure) throw failure.reason;
      if (!(await fold(signal))) return;
      if (unavailable !== undefined) return finish("stopped", unavailable);
      passes += 1;
    }
  };
  /** Continue a started run once the chat is idle; a no-op otherwise. */
  const resume = () => {
    if (!active || deps.closing.aborted) return;
    if (run) {
      resumeAgain = abort?.signal.aborted === true;
      return;
    }
    resumeAgain = false;
    abort = new AbortController();
    const signal = AbortSignal.any([deps.closing, abort.signal]);
    run = loop(signal)
      .catch((error: unknown) => {
        if (signal.aborted) return;
        deps.onReport(error);
        finish("stopped", "preparation-failed");
      })
      .finally(() => {
        run = undefined;
        abort = undefined;
        if (active && progress.state === "running") update({ state: "waiting" });
        if (resumeAgain) resume();
      });
  };
  /** Give way to the chat now. In-flight rebuilds are cancelled; finished ones are kept. */
  const pause = () => {
    resumeAgain = false;
    abort?.abort();
  };
  return {
    progress: () => progress,
    resume,
    pause,
    async request(request: CakeChatMemoryHealRequest): Promise<CakeChatMemoryHealResult> {
      if (request.action === "preview") {
        const estimate = await deps.memory.healEstimate(deps.closing);
        return {
          preview: { broken: estimate.broken, estimatedCalls: estimate.rebuilds },
          progress,
        };
      }
      if (request.action === "cancel") {
        if (!active) return { progress };
        active = false;
        pause();
        await run;
        // Attach what finished so the dialog reflects it now, unless indexing is pending.
        await fold(deps.closing).catch((error: unknown) => {
          if (!deps.closing.aborted) deps.onReport(error);
        });
        finish("cancelled");
        return { progress };
      }
      const concurrency = request.concurrency ?? MEMORY_HEAL_DEFAULT_CONCURRENCY;
      if (active) {
        update({ concurrency });
        return { progress };
      }
      const estimate = await deps.memory.healEstimate(deps.closing);
      latencyMs = 0;
      progress = {
        ...idleProgress(),
        state: "waiting",
        concurrency,
        remaining: estimate.rebuilds,
        startedAt: deps.now(),
      };
      active = true;
      deps.onChanged();
      resume();
      return { progress };
    },
    async close() {
      active = false;
      pause();
      await run;
    },
  };
}
