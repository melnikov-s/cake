import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { defineDoc, type Conversation, type Harness } from "@earendil-works/pi-durable";
import { Schema } from "effect";
import {
  MEMORY_HEAL_DEFAULT_CONCURRENCY,
  MEMORY_HEAL_MAX_CONCURRENCY,
  type CakeChatMemoryHealProgress,
  type CakeChatMemoryHealRequest,
  type CakeChatMemoryHealResult,
} from "../../contracts/cake-chats/memory-heal";
import { HealReplacement, type HealCandidate } from "../opt-memory/memory-tree";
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

/** Rebuilds between full walks to refresh the estimate of `remaining`. */
const ESTIMATE_EVERY = 256;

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
  let cancelling = false;
  let run: Promise<void> | undefined;
  let abort: AbortController | undefined;
  let wake: (() => void) | undefined;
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
  const fold = async (signal: AbortSignal, reserved?: Set<number>) => {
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
    for (const item of unfolded) reserved?.delete(item.target);
    return true;
  };
  const loop = async (signal: AbortSignal) => {
    // Keep this coordinator inside the Durable SDK's Promise/abort lifecycle. Only it
    // folds and admits work; a target stays reserved until its replacement is published.
    const reserved = new Set<number>();
    const repairs = new Map<number, Promise<void>>();
    let unavailable: string | undefined;
    let failure: { error: unknown } | undefined;
    const completed = () => progress.done + progress.failed;
    let lastEstimate = completed();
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
    const repair = async (candidate: HealCandidate) => {
      const target = candidate.node.entry;
      update({ running: progress.running + 1 });
      try {
        const result = await deps.memory.healNode(candidate, work);
        if ("unavailable" in result) {
          unavailable ??= result.unavailable;
          reserved.delete(target);
          return;
        }
        // The rebuild has finished. Journal it even if the chat preempts the fold;
        // shutdown drains these writes before closing the harness.
        await deps.root.commit(async (tx) => {
          (await tx.doc(HealDoc, deps.root.id)).unfolded.push({ ...result.replacement });
        }, BACKGROUND_CONTEXT);
        update({
          ...(result.healed ? { done: progress.done + 1 } : { failed: progress.failed + 1 }),
          remaining: Math.max(0, progress.remaining - 1),
        });
      } catch (error) {
        failure ??= { error };
      }
    };
    const onAbort = () => wake?.();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      while (active) {
        // Latch before awaiting storage reads so completions and limit changes can't
        // get lost between checking for work and going idle.
        const changed = Promise.withResolvers<void>();
        wake = changed.resolve;
        if (!(await deps.idle())) return;
        signal.throwIfAborted();
        if (failure) throw failure.error;
        if (progress.state !== "running") update({ state: "running" });
        // Fill slots already open before the fold. A completion during publication
        // wakes the next iteration, which can see any ancestors it unlocks.
        const openSlots = progress.concurrency - repairs.size;
        if (!(await fold(signal, reserved))) return;
        if (unavailable !== undefined) {
          // Stop admission, but keep and publish any successful calls already in flight.
          if (repairs.size === 0 && reserved.size === 0) return finish("stopped", unavailable);
        } else if (openSlots > 0 && repairs.size < progress.concurrency) {
          const before = completed();
          if (before - lastEstimate >= ESTIMATE_EVERY && reserved.size === repairs.size) {
            const estimate = await deps.memory.healEstimate(signal);
            update({ remaining: Math.max(0, estimate.rebuilds - (completed() - before)) });
            lastEstimate = before;
          }
          const slots = Math.min(openSlots, progress.concurrency - repairs.size);
          if (slots <= 0) continue;
          const candidates = await deps.memory.healCandidates(signal, slots, reserved);
          signal.throwIfAborted();
          if (!active || unavailable !== undefined || failure) continue;
          // Pending normal indexing finishes first; the next idle moment resumes.
          if (!candidates) return;
          for (const candidate of candidates) {
            if (repairs.size >= progress.concurrency) break;
            const target = candidate.node.entry;
            reserved.add(target);
            repairs.set(
              target,
              repair(candidate).finally(() => {
                repairs.delete(target);
                update({ running: progress.running - 1 });
                wake?.();
              }),
            );
          }
          if (repairs.size === 0 && reserved.size === 0) return finish("done");
        }
        await changed.promise;
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      wake = undefined;
      // No admission barrier: only drain all tasks when leaving this idle period.
      await Promise.all(repairs.values());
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
        cancelling = true;
        pause();
        try {
          await run;
          // Attach what finished so the dialog reflects it now, unless indexing is pending.
          await fold(deps.closing).catch((error: unknown) => {
            if (!deps.closing.aborted) deps.onReport(error);
          });
          finish("cancelled");
          return { progress };
        } finally {
          cancelling = false;
        }
      }
      if (cancelling || deps.closing.aborted) return { progress };
      const concurrency = Math.min(
        MEMORY_HEAL_MAX_CONCURRENCY,
        request.concurrency ?? MEMORY_HEAL_DEFAULT_CONCURRENCY,
      );
      const estimate = active ? undefined : await deps.memory.healEstimate(deps.closing);
      if (cancelling || deps.closing.aborted) return { progress };
      if (active) {
        update({ concurrency });
        wake?.();
        return { progress };
      }
      latencyMs = 0;
      progress = {
        ...idleProgress(),
        state: "waiting",
        concurrency,
        remaining: estimate?.rebuilds ?? 0,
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
