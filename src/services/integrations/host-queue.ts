import { toolPruneCommand } from "../../contracts/project-sessions/session-compaction";
import type {
  InputReceipt,
  IntegrationEvent,
  IntegrationInput,
  IntegrationObservation,
  IntegrationPart,
  IntegrationQueue,
  IntegrationRun,
  IntegrationSession,
  IntegrationSnapshot,
  Options,
  ToolPruneOutcome,
} from "../../integration-sdk";
import { isCrossSessionInput } from "./input-context";
import { completedReply } from "./projection";

type QueueNotice = Extract<IntegrationPart, { kind: "notice" }>;
export const queueUnsentNoticeId = "cake-queue-unsent";

export class QueueStopped extends Error {}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const notDeliveredNotice = (count: number) =>
  count === 1
    ? "A message from another session wasn’t delivered, and won’t be sent later."
    : `${count} messages from other sessions weren’t delivered, and won’t be sent later.`;

export const neverReadMessage = (name: string, reason: string) =>
  `${name} never read this message, and Cake won’t send it again. ${reason}`;

/** Stops waiting once the signal aborts. The work itself goes on, for whoever needs it next. */
async function unlessAborted<A>(work: Promise<A>, signal: AbortSignal | undefined): Promise<A> {
  if (!signal) return work;
  const aborted = Promise.withResolvers<never>();
  const abort = () => aborted.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    const result = await Promise.race([work, aborted.promise]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

const isPruneInput = ({ text, displayText = text }: IntegrationInput) =>
  displayText.trim() === toolPruneCommand;

type QueuePruneResult =
  | { readonly outcome: "complete"; readonly result?: string }
  | { readonly outcome: "failed"; readonly message: string };

type SessionQueueDispatch<Prepared> =
  | {
      readonly prepare: (isStopped: () => boolean) => Promise<Prepared>;
      readonly send: (prepared: Prepared, input: IntegrationInput) => void | Promise<void>;
    }
  | {
      readonly prepare?: undefined;
      readonly send: (request: {
        readonly input: IntegrationInput;
        readonly signal?: AbortSignal | undefined;
      }) => void | Promise<void>;
    };

type SessionQueueHooks<Prepared = void> = SessionQueueDispatch<Prepared> & {
  readonly name: string;
  readonly hasActive: () => boolean;
  readonly isAutonomous?: () => boolean;
  readonly validateInput?: (text: string) => void;
  readonly canSteer?: () => boolean;
  readonly steer?: (input: IntegrationInput, signal?: AbortSignal) => void | Promise<void>;
  readonly interrupt: (reason?: Options, run?: Pick<IntegrationRun, "id">) => Promise<void>;
  readonly runPrune?: (input: IntegrationInput) => Promise<QueuePruneResult>;
  readonly isConsumed: (turnId: string) => boolean | Promise<boolean>;
  readonly publish: () => void | Promise<void>;
  readonly emit: (event: IntegrationEvent) => void;
  readonly onUnsentNotice?: (notice: QueueNotice | undefined) => void;
  readonly startErrorTitle?: (error: unknown) => string | undefined;
};

/**
 * Cake's single-lane queue policy shared by built-in CLI integrations (Claude, Antigravity)
 * and host-managed custom integrations: serialization, pause/resume, edit/move/remove, sendNow,
 * mid-turn steer, stop-pauses-queue, failure-pauses-human-queue, cross-session immediate failure,
 * queued `/toolprune`, and restart recovery.
 */
export class SessionQueue<Prepared = void> {
  readonly #hooks: SessionQueueHooks<Prepared>;
  readonly #pending: IntegrationInput[] = [];
  readonly #canceled = new Set<string>();
  #paused = false;
  #released: string | undefined;
  #sending = false;
  #interrupting = false;
  #pruning: string | undefined;
  #stops = 0;
  #closed = false;
  readonly queue: IntegrationQueue;

  constructor(hooks: SessionQueueHooks<Prepared>) {
    this.#hooks = hooks;
    this.queue = {
      list: async () => [...this.#pending],
      remove: async (turnId) => {
        this.#refuseWhilePruning(turnId);
        this.#take(turnId);
        if (this.#released === turnId) this.#released = undefined;
        this.#canceled.add(turnId);
        await this.#hooks.publish();
        this.#hooks.emit({ type: "settled", turnId, outcome: "aborted" });
      },
      edit: async (turnId, text) => {
        this.#refuseWhilePruning(turnId);
        const index = this.#pending.findIndex((item) => item.turnId === turnId);
        const item = this.#pending[index];
        if (!item) throw new Error("That message is no longer queued");
        this.#hooks.validateInput?.(text.trim());
        this.#pending[index] = { ...item, text, displayText: text };
      },
      move: async (turnId, beforeTurnId) => {
        this.#refuseWhilePruning(turnId, beforeTurnId);
        const item = this.#take(turnId);
        const index = this.#pending.findIndex((other) => other.turnId === beforeTurnId);
        this.#pending.splice(index < 0 ? this.#pending.length : index, 0, item);
      },
      pause: async (paused) => {
        this.#paused = paused;
        if (paused) this.#released = undefined;
        await this.#hooks.publish();
        // Not awaited so callers can pause or reorder again while the agent starts.
        if (!paused) void this.advance();
      },
      ...(hooks.steer
        ? {
            steer: async (turnId: string) => {
              this.#refuseWhilePruning(turnId);
              const index = this.#pending.findIndex((item) => item.turnId === turnId);
              const item = this.#pending[index];
              if (!item) throw new Error("That message is no longer queued");
              if (this.#asksToPrune(item))
                throw new Error("Tool Prune can only run between turns.");
              const steerable = this.#hooks.canSteer
                ? this.#hooks.canSteer()
                : this.#hooks.hasActive();
              if (!steerable)
                throw new Error(
                  `${this.#hooks.name} isn’t working now. The message is still queued.`,
                );
              this.#pending.splice(index, 1);
              if (this.#released === turnId) this.#released = undefined;
              try {
                await this.#hooks.steer!({ ...item, delivery: "steer" });
              } catch (error) {
                if (!(await this.#hooks.isConsumed(turnId)))
                  this.#pending.splice(Math.min(index, this.#pending.length), 0, item);
                throw error;
              }
            },
          }
        : null),
      sendNow: async (turnId, run) => {
        this.#refuseWhilePruning(turnId);
        const index = this.#pending.findIndex((item) => item.turnId === turnId);
        if (index < 0) throw new Error("That message is no longer queued");
        const wasReleased = this.#released;
        const item = this.#take(turnId);
        this.#pending.unshift(item);
        this.#released = turnId;
        this.#interrupting = true;
        try {
          await this.#hooks.interrupt(undefined, run);
        } catch (error) {
          const currentIndex = this.#pending.findIndex((other) => other.turnId === turnId);
          if (currentIndex >= 0) {
            this.#pending.splice(currentIndex, 1);
            this.#pending.splice(Math.min(index, this.#pending.length), 0, item);
          }
          this.#released = wasReleased;
          throw error;
        } finally {
          this.#interrupting = false;
        }
        if (this.#closed) return;
        await this.advance();
      },
    };
  }

  get paused() {
    return this.#paused;
  }

  get sending() {
    return this.#sending;
  }

  get stops() {
    return this.#stops;
  }

  get closed() {
    return this.#closed;
  }

  #asksToPrune(input: IntegrationInput) {
    return Boolean(this.#hooks.runPrune) && isPruneInput(input);
  }

  #refuseWhilePruning(...turnIds: readonly (string | undefined)[]) {
    if (this.#pruning !== undefined && turnIds.includes(this.#pruning))
      throw new Error("Tool Prune is already running. Change the queue when it has finished.");
  }

  #take(turnId: string): IntegrationInput {
    const index = this.#pending.findIndex((item) => item.turnId === turnId);
    const [item] = index < 0 ? [] : this.#pending.splice(index, 1);
    if (!item) throw new Error("That message is no longer queued");
    return item;
  }

  #nextUp(): IntegrationInput | undefined {
    const [first] = this.#pending;
    return this.#paused && first?.turnId !== this.#released ? undefined : first;
  }

  /** Between the last look at `signal` and the send nothing waits, so an aborted input never goes out. */
  async submit(input: IntegrationInput, signal?: AbortSignal): Promise<void> {
    const { turnId, text, displayText = text, delivery } = input;
    const stopToken = this.#stops;
    const isStopped = () => this.#stops !== stopToken;
    if ((await this.receipt(turnId)) !== undefined) return;
    signal?.throwIfAborted();
    this.#hooks.validateInput?.(displayText.trim());

    const prunes = this.#asksToPrune(input);
    const steerable = this.#hooks.canSteer ? this.#hooks.canSteer() : this.#hooks.hasActive();
    if (delivery === "steer" && !prunes && this.#hooks.steer && steerable) {
      await this.#hooks.steer(input, signal);
      return;
    }

    if (
      this.#hooks.hasActive() ||
      this.#sending ||
      prunes ||
      (this.#paused && delivery !== "prompt")
    ) {
      this.#pending.push({ ...input, delivery: "follow-up" });
      await this.#hooks.publish();
      if (prunes) void this.advance();
      return;
    }

    this.#sending = true;
    try {
      if (this.#hooks.prepare) {
        const prepared = await unlessAborted(this.#hooks.prepare(isStopped), signal);
        if (isStopped()) throw new QueueStopped(`Stopped before ${this.#hooks.name} started`);
        if (this.#paused && delivery !== "prompt") {
          this.#pending.unshift({ ...input, delivery: "follow-up" });
          await this.#hooks.publish();
          return;
        }
        this.#hooks.onUnsentNotice?.(undefined);
        await this.#hooks.send(prepared, input);
      } else {
        this.#hooks.onUnsentNotice?.(undefined);
        await this.#hooks.send({ input, signal });
      }
      if (input.metadata?.resumeQueue === true && this.#paused) {
        this.#paused = false;
        await this.#hooks.publish();
      }
    } finally {
      this.#sending = false;
      void this.advance();
    }
  }

  async advance(): Promise<void> {
    if (this.#hooks.hasActive() || this.#sending || this.#interrupting || this.#closed) return;
    const first = this.#nextUp();
    if (!first) return;
    if (this.#asksToPrune(first)) {
      if (this.#hooks.isAutonomous?.()) return;
      return this.#runPrune(first);
    }

    this.#sending = true;
    const stopToken = this.#stops;
    const isStopped = () => this.#stops !== stopToken;
    let next: IntegrationInput | undefined;
    try {
      if (this.#hooks.prepare) {
        const prepared = await this.#hooks.prepare(isStopped);
        if (isStopped()) throw new QueueStopped(`Stopped before ${this.#hooks.name} started`);
        if (!this.#hooks.hasActive()) next = this.#nextUp();
        if (next && !this.#asksToPrune(next)) {
          this.#take(next.turnId);
          if (this.#released === next.turnId) this.#released = undefined;
          this.#hooks.onUnsentNotice?.(undefined);
          await this.#hooks.send(prepared, next);
          return;
        }
      } else {
        next = this.#take(first.turnId);
        if (this.#released === next.turnId) this.#released = undefined;
        this.#hooks.onUnsentNotice?.(undefined);
        await this.#hooks.send({ input: next });
        return;
      }
    } catch (error) {
      if (!this.#closed) {
        const consumed = next ? await this.#hooks.isConsumed(next.turnId) : false;
        if (!consumed) {
          if (next && !this.#pending.some((item) => item.turnId === next!.turnId))
            this.#pending.unshift(next);
          await this.failQueued(error, next, isStopped() || error instanceof QueueStopped);
        }
      }
      return;
    } finally {
      this.#sending = false;
    }
    if (next) await this.advance();
  }

  async #runPrune(input: IntegrationInput): Promise<void> {
    const runPrune = this.#hooks.runPrune;
    if (!runPrune) return;
    this.#sending = true;
    this.#pruning = input.turnId;
    let settled: QueuePruneResult;
    try {
      settled = await runPrune(input);
    } catch (error) {
      settled = { outcome: "failed", message: messageOf(error) };
    } finally {
      this.#sending = false;
      this.#pruning = undefined;
    }
    if (this.#closed) return;
    this.#take(input.turnId);
    if (this.#released === input.turnId) this.#released = undefined;
    await this.#hooks.publish();
    this.#hooks.emit({ type: "settled", turnId: input.turnId, ...settled });
    await this.advance();
  }

  /** Handles a start/send failure for queued work: human messages pause, cross-session ones fail. */
  async failQueued(
    error: unknown,
    next?: IntegrationInput,
    stopped = error instanceof QueueStopped,
  ): Promise<void> {
    const reason = messageOf(error);
    const undelivered = stopped ? [] : (next ? [next] : this.#pending).filter(isCrossSessionInput);
    for (const { turnId } of undelivered) this.#take(turnId);
    this.#released = undefined;
    this.#paused = this.#pending.length > 0;
    if (!stopped) {
      this.#hooks.onUnsentNotice?.({
        kind: "notice",
        id: queueUnsentNoticeId,
        tone: "error",
        title: this.#hooks.startErrorTitle?.(error) ?? "The next message wasn’t sent",
        detail: [
          reason,
          ...(undelivered.length ? [notDeliveredNotice(undelivered.length)] : []),
          ...(this.#pending.length ? ["Your messages are still in the queue."] : []),
        ].join(" "),
      });
    }
    await this.#hooks.publish();
    for (const { turnId } of undelivered) {
      this.#hooks.emit({
        type: "settled",
        turnId,
        outcome: "failed",
        message: neverReadMessage(this.#hooks.name, reason),
      });
    }
  }

  /** Puts unsaved human inputs back at the front of the queue; returns cross-session ones to fail. */
  putBack(inputs: readonly IntegrationInput[]) {
    const human: IntegrationInput[] = [];
    const undelivered: IntegrationInput[] = [];
    for (const input of inputs) {
      if (isCrossSessionInput(input)) undelivered.push(input);
      else human.push({ ...input, delivery: "follow-up" });
    }
    this.#pending.unshift(...human);
    return { returned: human.length, undelivered };
  }

  /** Call when an active turn fails: clears release and pauses if any human message is waiting. */
  onTurnFailed(): boolean {
    this.#released = undefined;
    if (!this.#paused && this.#pending.some((item) => !isCrossSessionInput(item))) {
      this.#paused = true;
      return true;
    }
    return false;
  }

  /** Holds new submissions while the owner runs an atomic transition (e.g. prune or crash read). */
  async hold<T>(work: () => Promise<T>): Promise<T> {
    this.#sending = true;
    try {
      return await work();
    } finally {
      this.#sending = false;
    }
  }

  async stop(reason?: Options, run?: Pick<IntegrationRun, "id">): Promise<void> {
    const wasPaused = this.#paused;
    const wasReleased = this.#released;
    const hadPending = this.#pending.length > 0;
    this.#stops += 1;
    this.#released = undefined;
    if (hadPending) this.#paused = true;
    try {
      await this.#hooks.interrupt(reason, run);
    } catch (error) {
      this.#paused = wasPaused;
      this.#released = wasReleased;
      throw error;
    }
    if (hadPending && !wasPaused) await this.#hooks.publish();
  }

  async receipt(turnId: string): Promise<InputReceipt | undefined> {
    if (this.#canceled.has(turnId)) return "canceled";
    if (this.#pending.some((item) => item.turnId === turnId)) return "pending";
    return (await this.#hooks.isConsumed(turnId)) ? "consumed" : undefined;
  }

  /**
   * Queues unconsumed inputs for replay and returns inputs the owner must reconcile (already saved,
   * or cross-session inputs that cannot sit in an auto-paused queue when history is incomplete).
   */
  queueRecovered(
    inputs: readonly IntegrationInput[],
    options: {
      readonly paused: boolean;
      readonly whole: boolean;
      readonly isSaved: (turnId: string) => boolean;
    },
  ): readonly IntegrationInput[] {
    const reconcile: IntegrationInput[] = [];
    for (const input of inputs) {
      const waits = options.whole || options.paused || !isCrossSessionInput(input);
      if (!options.isSaved(input.turnId) && waits) {
        this.#pending.push({ ...input, delivery: "follow-up" });
      } else {
        reconcile.push(input);
      }
    }
    this.#paused = (options.paused || !options.whole) && this.#pending.length > 0;
    return reconcile;
  }

  close() {
    this.#closed = true;
  }
}

interface HostQueueOptions {
  readonly steer: boolean;
  readonly recover: boolean;
  readonly name: string;
}

interface HostedQueueSession {
  readonly session: IntegrationSession;
  readonly onRawEvent: (event: IntegrationObservation) => void;
}

/**
 * Wraps any queue-less `IntegrationSession` declaring `capabilities.queue` in `SessionQueue`,
 * so standalone custom `.ts` integrations get Cake's full queue without implementing `session.queue`.
 */
export function withHostQueue(
  rawSession: IntegrationSession,
  emit: (event: IntegrationObservation) => void,
  options: HostQueueOptions,
): HostedQueueSession {
  const active = new Set<string>();
  const idleWaiters: (() => void)[] = [];
  let stopping = false;
  let snapshotsEmitted = 0;
  let unsentNotice: QueueNotice | undefined;

  const notifyIdle = () => {
    if (active.size === 0) for (const resolve of idleWaiters.splice(0)) resolve();
  };
  const waitIdle = () =>
    active.size > 0 && !engine.closed
      ? new Promise<void>((resolve) => {
          idleWaiters.push(resolve);
        })
      : Promise.resolve();

  const decorate = (snap: IntegrationSnapshot): IntegrationSnapshot => {
    const notice = unsentNotice;
    const parts =
      notice && snap.parts
        ? snap.parts.some((p) => p.id === notice.id)
          ? snap.parts
          : [...snap.parts, notice]
        : snap.parts;
    const diagnostics =
      notice && !snap.parts
        ? [...(snap.diagnostics ?? []), [notice.title, notice.detail].filter(Boolean).join(": ")]
        : snap.diagnostics;
    return {
      ...snap,
      activeTurnIds: snap.activeTurnIds ?? (snap.streaming ? [...active] : []),
      queuePaused: engine.paused,
      ...(parts ? { parts } : null),
      ...(diagnostics ? { diagnostics } : null),
    };
  };

  const publish = async () => {
    if (engine.closed) return;
    try {
      const snap = await rawSession.snapshot();
      if (engine.closed) return;
      snapshotsEmitted += 1;
      emit({ type: "snapshot", snapshot: decorate(snap) });
    } catch {
      // Surface snapshot failures on explicit caller requests.
    }
  };

  const dispatchRaw = async (input: IntegrationInput, signal?: AbortSignal) => {
    active.add(input.turnId);
    const before = snapshotsEmitted;
    try {
      await rawSession.submit(input, signal);
      if (snapshotsEmitted === before) await publish();
    } catch (error) {
      if ((await rawSession.receipt?.(input.turnId).catch(() => undefined)) !== "consumed")
        active.delete(input.turnId);
      throw error;
    }
  };

  const engine = new SessionQueue({
    name: options.name,
    hasActive: () => active.size > 0,
    send: ({ input, signal }) => dispatchRaw(input, signal),
    ...(options.steer ? { steer: dispatchRaw } : null),
    interrupt: async (reason, run) => {
      if (active.size === 0 && !reason && !run) return;
      stopping = true;
      try {
        await (run ? rawSession.stop(reason, run) : rawSession.stop(reason));
        await waitIdle();
      } finally {
        stopping = false;
      }
    },
    ...(rawSession.pruneTools
      ? {
          runPrune: async () => {
            await rawSession.pruneTools!();
            return { outcome: "complete" as const };
          },
        }
      : null),
    isConsumed: async (turnId) =>
      active.has(turnId) || (await rawSession.receipt?.(turnId)) === "consumed",
    publish,
    emit,
    onUnsentNotice: (notice) => {
      unsentNotice = notice;
    },
  });

  const onRawEvent = (event: IntegrationObservation) => {
    if (event.type === "snapshot" || event.type === "snapshot-updated") {
      snapshotsEmitted += 1;
      emit({ ...event, snapshot: decorate(event.snapshot) });
      return;
    }
    if (event.type === "disconnected") {
      engine.close();
      for (const resolve of idleWaiters.splice(0)) resolve();
      emit(event);
      return;
    }
    if (event.type === "settled") {
      active.delete(event.turnId);
      const newlyPaused = event.outcome === "failed" && engine.onTurnFailed();
      emit(event);
      if (newlyPaused) void publish();
      notifyIdle();
      if (!stopping && active.size === 0) void engine.advance();
      return;
    }
    emit(event);
  };

  const recover = options.recover
    ? async (inputs: readonly IntegrationInput[], paused: boolean) => {
        const saved = new Set<string>();
        const remaining: IntegrationInput[] = [];
        for (const input of inputs) {
          const status = await rawSession.receipt?.(input.turnId);
          if (status === "canceled")
            emit({ type: "settled", turnId: input.turnId, outcome: "aborted" });
          else {
            if (status === "consumed") saved.add(input.turnId);
            remaining.push(input);
          }
        }
        const consumed = engine.queueRecovered(remaining, {
          paused,
          whole: true,
          isSaved: (id) => saved.has(id),
        });
        if (rawSession.recover) {
          await engine.hold(() => rawSession.recover!(consumed, paused));
          const snap = await rawSession.snapshot();
          for (const id of snap.activeTurnIds ?? []) active.add(id);
        } else if (consumed.length > 0) {
          const snap = await rawSession.snapshot();
          for (const input of consumed) {
            const answer = completedReply(snap, input.turnId);
            emit(
              answer !== undefined
                ? { type: "settled", turnId: input.turnId, outcome: "complete", result: answer }
                : paused
                  ? { type: "settled", turnId: input.turnId, outcome: "aborted" }
                  : {
                      type: "settled",
                      turnId: input.turnId,
                      outcome: "failed",
                      message: `Cake restarted before ${options.name} finished this turn.`,
                    },
            );
          }
        }
        await publish();
        await engine.advance();
      }
    : undefined;

  const pruneTools = rawSession.pruneTools
    ? async (): Promise<ToolPruneOutcome> =>
        active.size > 0 || engine.sending || stopping ? "busy" : rawSession.pruneTools!()
    : undefined;

  return {
    onRawEvent,
    session: {
      get nativeRef() {
        return rawSession.nativeRef;
      },
      get extensions() {
        return rawSession.extensions;
      },
      ...(rawSession.observe ? { observe: rawSession.observe.bind(rawSession) } : null),
      ...(rawSession.invoke ? { invoke: rawSession.invoke.bind(rawSession) } : null),
      ...(rawSession.configure ? { configure: rawSession.configure.bind(rawSession) } : null),
      ...(rawSession.history ? { history: rawSession.history.bind(rawSession) } : null),
      ...(rawSession.fork ? { fork: rawSession.fork.bind(rawSession) } : null),
      ...(pruneTools ? { pruneTools } : null),
      ...(rawSession.contextOutline
        ? { contextOutline: rawSession.contextOutline.bind(rawSession) }
        : null),
      snapshot: async () => decorate(await rawSession.snapshot()),
      submit: (input, signal) => engine.submit(input, signal),
      get startingSince() {
        return rawSession.startingSince;
      },
      stop: (reason, run) => engine.stop(reason, run),
      close: async () => {
        engine.close();
        for (const resolve of idleWaiters.splice(0)) resolve();
        await rawSession.close();
      },
      queue: engine.queue,
      receipt: (turnId) => engine.receipt(turnId),
      ...(recover ? { recover } : null),
    },
  };
}
