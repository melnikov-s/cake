import { createHash } from "node:crypto";
import { Schema } from "effect";
import { queueUnsentNoticeId } from "../../contracts/conversations/conversation-notice";
import { parseScheduledMessage } from "../../contracts/conversations/scheduled-message-envelope";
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
import { isCrossSessionInput, withReadUnknown } from "./input-context";
import { completedReply } from "./projection";

type QueueNotice = Extract<IntegrationPart, { kind: "notice" }>;

export class QueueStopped extends Error {}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const notDeliveredNotice = (count: number) =>
  count === 1
    ? "A message from another session wasn’t delivered, and won’t be sent later."
    : `${count} messages from other sessions weren’t delivered, and won’t be sent later.`;

/** After a crash. A stop needs no words: the message visibly waits. */
export const returnedNotice = (name: string, count: number) =>
  count === 1
    ? `A message that ${name} hadn’t read went back to the queue. It goes out with your next message.`
    : `${count} messages that ${name} hadn’t read went back to the queue. They go out with your next message.`;

export const neverReadMessage = (name: string, reason: string) =>
  `${name} never read this message, and Cake won’t send it again. ${reason}`;

export const readUnknownMessage = (name: string, reason: string) =>
  `Cake can’t tell whether ${name} read this message, and won’t send it again. ${reason}`;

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

const FromUser = Schema.Struct({
  internal: Schema.optional(Schema.Struct({ _tag: Schema.Literal("UserWithReminders") })),
});
/** Whether the user sent this now, and not Cake, a schedule or another session. */
const isFromUser = ({ text, metadata = {} }: IntegrationInput) =>
  Schema.is(FromUser)(metadata) &&
  !isCrossSessionInput({ text }) &&
  parseScheduledMessage(text) === undefined;

type QueuePruneResult =
  | { readonly outcome: "complete"; readonly result?: string }
  | { readonly outcome: "failed"; readonly message: string };

type SessionQueueDispatch<Prepared> =
  | {
      readonly prepare: (isStopped: () => boolean) => Promise<Prepared>;
      /** `earlier` are messages that the agent has to read together with this one, before it. */
      readonly send: (
        prepared: Prepared,
        input: IntegrationInput,
        earlier: readonly IntegrationInput[],
      ) => void | Promise<void>;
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
  /** Steering messages that the agent has, but has not read yet. */
  readonly unread?: () => readonly IntegrationInput[];
  /** Takes one of those back from the agent. False if the agent read it first. */
  readonly recall?: (turnId: string) => Promise<boolean>;
  /** `send` can give the agent several messages to answer at once. */
  readonly readsTogether?: boolean;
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
 *
 * A waiting message with the delivery `steer` is one that the agent was given but never read. It
 * goes out with whatever the user sends next, ahead of it. One that the user queued does not.
 * If the agent finished its turn normally, it goes out by itself (`sendUnread`).
 *
 * A pause holds what waits, never what the user sends then: that steers, or goes out next. It ends
 * with the last message that it holds, because an empty queue has nothing to resume.
 */
export class SessionQueue<Prepared = void> {
  readonly #hooks: SessionQueueHooks<Prepared>;
  readonly #pending: IntegrationInput[] = [];
  readonly #canceled = new Set<string>();
  #paused = false;
  /** Messages at the front that go out although the queue is paused. */
  #released: ReadonlySet<string> = new Set();
  /** What the user sent since a Stop that is still under way, if nothing waited before it. */
  #sentWhileStopping: string[] | undefined;
  #sending = false;
  #interrupting = false;
  #pruning: string | undefined;
  #stops = 0;
  #closed = false;
  readonly queue: IntegrationQueue;

  constructor(hooks: SessionQueueHooks<Prepared>) {
    this.#hooks = hooks;
    this.queue = {
      list: async () => [...this.#unread(), ...this.#pending],
      remove: async (turnId) => {
        this.#refuseWhilePruning(turnId);
        await this.#recall(turnId);
        this.#take(turnId);
        this.#canceled.add(turnId);
        this.#endEmptyPause();
        await this.#hooks.publish();
        this.#hooks.emit({ type: "settled", turnId, outcome: "aborted" });
      },
      edit: async (turnId, text) => {
        this.#refuseWhilePruning(turnId);
        this.#hooks.validateInput?.(text.trim());
        const recalled = await this.#recall(turnId);
        const index = this.#pending.findIndex((item) => item.turnId === turnId);
        const item = this.#pending[index];
        if (!item) throw new Error("That message is no longer queued");
        const edited = { ...item, text, displayText: text };
        this.#pending[index] = edited;
        if (!recalled) return;
        if (!this.#canSteer()) return void this.advance();
        this.#take(turnId);
        await this.#steer(edited, index);
      },
      move: async (turnId, beforeTurnId) => {
        this.#refuseWhilePruning(turnId, beforeTurnId);
        if (this.#unread().some((item) => item.turnId === turnId))
          throw new Error(
            `${this.#hooks.name} reads steering messages in the order you sent them.`,
          );
        const item = this.#take(turnId);
        const index = this.#pending.findIndex((other) => other.turnId === beforeTurnId);
        this.#pending.splice(index < 0 ? this.#pending.length : index, 0, item);
      },
      pause: async (paused) => {
        if (paused && !this.#paused) this.#released = new Set();
        this.#paused = paused;
        this.#endEmptyPause();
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
              if (!this.#canSteer())
                throw new Error(
                  `${this.#hooks.name} isn’t working now. The message is still queued.`,
                );
              this.#take(turnId);
              await this.#steer(item, index);
              this.#endEmptyPause();
            },
          }
        : null),
      sendNow: async (turnId, run) => {
        this.#refuseWhilePruning(turnId);
        const wasUnread = this.#unread().some((item) => item.turnId === turnId);
        if (!wasUnread && !this.#pending.some((item) => item.turnId === turnId))
          throw new Error("That message is no longer queued");
        const before = this.#pending.map((item) => item.turnId);
        const wasReleased = this.#released;
        this.#release([turnId]);
        this.#interrupting = true;
        try {
          await this.#hooks.interrupt(undefined, run);
        } catch (error) {
          const place = (item: IntegrationInput) => {
            const index = before.indexOf(item.turnId);
            return index < 0 ? before.length : index;
          };
          this.#pending.sort((left, right) => place(left) - place(right));
          this.#released = wasReleased;
          throw error;
        } finally {
          this.#interrupting = false;
        }
        if (this.#closed) return;
        const wasRead = wasUnread && !this.#pending.some((item) => item.turnId === turnId);
        await this.advance();
        if (wasRead)
          throw new Error(
            `${this.#hooks.name} read that message just before it stopped. Send another one to go on.`,
          );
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
    this.#released = new Set([...this.#released].filter((id) => id !== turnId));
    return item;
  }

  /** One that is still being sent can turn out to wait. */
  #endEmptyPause() {
    if (!this.#pending.length && !this.#sending) this.#paused = false;
  }

  #canSteer() {
    return this.#hooks.canSteer ? this.#hooks.canSteer() : this.#hooks.hasActive();
  }

  async #steer(item: IntegrationInput, index: number) {
    try {
      await this.#hooks.steer!({ ...item, delivery: "steer" });
    } catch (error) {
      if (!(await this.#hooks.isConsumed(item.turnId)))
        this.#pending.splice(Math.min(index, this.#pending.length), 0, item);
      throw error;
    }
  }

  #unread() {
    return this.#hooks.unread?.() ?? [];
  }

  /** Takes a message that the agent has not read back from it, to change it like a queued one. */
  async #recall(turnId: string): Promise<boolean> {
    const input = this.#unread().find((item) => item.turnId === turnId);
    if (!input) return false;
    if (!(await this.#hooks.recall?.(turnId)))
      throw new Error(`${this.#hooks.name} has just read that message.`);
    this.#pending.unshift({ ...input, delivery: "steer" });
    return true;
  }

  /** Lets messages go out next, after those that the agent was given earlier and never read. */
  #release(turnIds: Iterable<string>) {
    const chosen = new Set(turnIds);
    const unread = this.#pending.filter((item) => item.delivery === "steer");
    const sent = this.#pending.filter(
      (item) => item.delivery !== "steer" && chosen.has(item.turnId),
    );
    const next = [...unread, ...sent];
    this.#pending.splice(
      0,
      this.#pending.length,
      ...next,
      ...this.#pending.filter((item) => !next.includes(item)),
    );
    this.#released = new Set(next.map((item) => item.turnId));
  }

  #nextUp(): IntegrationInput | undefined {
    const [first] = this.#pending;
    return first && this.#paused && !this.#released.has(first.turnId) ? undefined : first;
  }

  /** Takes what goes out next: one message, or those that were released together. */
  #takeNext(first: IntegrationInput) {
    const end = this.#pending.findIndex(
      (item) =>
        !this.#released.has(item.turnId) ||
        this.#asksToPrune(item) ||
        // Its sender gets an answer, or an error, of its own.
        isCrossSessionInput(item),
    );
    const together = this.#hooks.readsTogether
      ? this.#pending.slice(0, end < 0 ? this.#pending.length : end)
      : [];
    const batch = together.length ? together : [first];
    for (const { turnId } of batch) this.#take(turnId);
    return batch;
  }

  /** Between the last look at `signal` and the send nothing waits, so an aborted input never goes out. */
  async submit(input: IntegrationInput, signal?: AbortSignal): Promise<void> {
    const { turnId, text, displayText = text, delivery } = input;
    const stopToken = this.#stops;
    const isStopped = () => this.#stops !== stopToken;
    const receipt = await this.receipt(turnId);
    if (receipt !== undefined && receipt !== "canceled") return;
    signal?.throwIfAborted();
    this.#hooks.validateInput?.(displayText.trim());

    const prunes = this.#asksToPrune(input);
    this.#canceled.delete(turnId);
    if (delivery === "steer" && !prunes && this.#hooks.steer && this.#canSteer()) {
      await this.#hooks.steer(input, signal);
      return;
    }
    const direct = this.#paused && input.metadata?.skipPausedQueue === true;
    if (direct && !prunes && this.#hooks.steer && this.#canSteer()) {
      try {
        await this.#hooks.steer({ ...input, delivery: "steer" }, signal);
        return;
      } catch (error) {
        // It can't be steering, or the turn has just ended. Then it goes out next.
        if (signal?.aborted || (await this.receipt(turnId)) !== undefined) throw error;
      }
    }

    const busy = this.#hooks.hasActive() || this.#sending;
    if (busy && !prunes && isFromUser(input)) this.#sentWhileStopping?.push(turnId);
    if (
      !busy &&
      !prunes &&
      delivery !== "follow-up" &&
      isFromUser(input) &&
      this.#pending.some((item) => item.delivery === "steer")
    ) {
      this.#pending.push({ ...input, delivery: "follow-up" });
      this.#release([turnId]);
      // Without anything else that waits, there is no queue left to hold.
      if (this.#released.size === this.#pending.length) this.#paused = false;
      await this.#hooks.publish();
      void this.advance();
      return;
    }

    if (busy || prunes || (this.#paused && delivery !== "prompt")) {
      this.#pending.push({ ...input, delivery: "follow-up" });
      if (direct) this.#release([...this.#released, turnId]);
      await this.#hooks.publish();
      if (prunes || direct) void this.advance();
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
        await this.#hooks.send(prepared, input, []);
      } else {
        this.#hooks.onUnsentNotice?.(undefined);
        await this.#hooks.send({ input, signal });
      }
    } finally {
      this.#sending = false;
      if (this.#paused) {
        this.#endEmptyPause();
        if (!this.#paused) await this.#hooks.publish();
      }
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
    let batch: readonly IntegrationInput[] = [];
    try {
      if (this.#hooks.prepare) {
        const prepared = await this.#hooks.prepare(isStopped);
        if (isStopped()) throw new QueueStopped(`Stopped before ${this.#hooks.name} started`);
        if (!this.#hooks.hasActive()) next = this.#nextUp();
        if (next && !this.#asksToPrune(next)) {
          batch = this.#takeNext(next);
          this.#hooks.onUnsentNotice?.(undefined);
          await this.#hooks.send(prepared, batch.at(-1) ?? next, batch.slice(0, -1));
        }
      } else {
        next = this.#take(first.turnId);
        batch = [next];
        this.#hooks.onUnsentNotice?.(undefined);
        await this.#hooks.send({ input: next });
      }
    } catch (error) {
      if (!this.#closed) {
        const consumed = next ? await this.#hooks.isConsumed(next.turnId) : false;
        if (!consumed) {
          this.#pending.unshift(
            ...batch.filter(({ turnId }) => !this.#pending.some((item) => item.turnId === turnId)),
          );
          await this.failQueued(error, next, isStopped() || error instanceof QueueStopped);
        }
      }
      return;
    } finally {
      this.#sending = false;
    }
    if (this.#paused) {
      this.#endEmptyPause();
      if (!this.#paused) await this.#hooks.publish();
    }
    // The agent can finish a turn before `send` returns. Nothing else goes on with the queue then.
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
    this.#endEmptyPause();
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
    this.#released = new Set();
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

  /**
   * Puts unsaved human inputs back at the front of the queue; returns cross-session ones to fail.
   * They wait as `steer`, for what the user sends next. The agent may have read those that are
   * `unsure`, which the conversation then says.
   */
  putBack(inputs: readonly IntegrationInput[], unsure: ReadonlySet<string> = new Set()) {
    const human: IntegrationInput[] = [];
    const undelivered: IntegrationInput[] = [];
    for (const input of inputs) {
      if (isCrossSessionInput(input)) undelivered.push(input);
      else
        human.push({
          ...withReadUnknown(input, unsure.has(input.turnId) ? this.#hooks.name : undefined),
          delivery: "steer",
        });
    }
    // Behind those that were returned earlier, which are older.
    const older = this.#pending.findLastIndex((item) => item.delivery === "steer") + 1;
    this.#pending.splice(older, 0, ...human);
    if (human.length) {
      const next = this.#sentWhileStopping?.slice(0, 1) ?? [];
      if (this.#interrupting || this.#released.size) this.#release(this.#released);
      else if (next.length) this.#release(next);
      else this.#paused = true;
    }
    return { returned: human.length, undelivered };
  }

  /**
   * The agent finished a turn without reading this steering. Nobody stopped anything, so it goes
   * out next by itself, ahead of what the user queued and also while the user holds that.
   */
  sendUnread(inputs: readonly IntegrationInput[]) {
    // Behind those of the same turn. Older steering that the agent may have read keeps waiting.
    const at =
      this.#pending.findLastIndex(
        ({ turnId, delivery }) => delivery === "steer" && this.#released.has(turnId),
      ) + 1;
    this.#pending.splice(
      at,
      0,
      ...inputs.map((input) => ({ ...input, delivery: "steer" as const })),
    );
    this.#released = new Set([...this.#released, ...inputs.map(({ turnId }) => turnId)]);
  }

  /**
   * The user asked to stop after this step, and the turn has ended. Nothing starts the next one.
   * `unread` steering waits like after a stop, also that from other sessions, because it is not lost.
   */
  holdAfterStep(unread: readonly IntegrationInput[] = []) {
    const older = this.#pending.findLastIndex((item) => item.delivery === "steer") + 1;
    this.#pending.splice(
      older,
      0,
      ...unread.map((item) => ({ ...item, delivery: "steer" as const })),
    );
    this.#released = new Set();
    this.#paused = this.#pending.length > 0;
  }

  /** Whether steering among these waits for what the user sends next. */
  holdsUnread(turnIds: ReadonlySet<string>) {
    return this.#pending.some(
      ({ turnId, delivery }) =>
        delivery === "steer" && turnIds.has(turnId) && !this.#released.has(turnId),
    );
  }

  /** Call when an active turn fails: clears release and pauses if any human message is waiting. */
  onTurnFailed(): boolean {
    this.#released = new Set();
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
    this.#released = new Set();
    if (hadPending) this.#paused = true;
    else this.#sentWhileStopping = [];
    try {
      await this.#hooks.interrupt(reason, run);
    } catch (error) {
      this.#paused = wasPaused;
      this.#released = wasReleased;
      throw error;
    } finally {
      this.#sentWhileStopping = undefined;
    }
    if (this.#paused && !wasPaused) await this.#hooks.publish();
  }

  async receipt(turnId: string): Promise<InputReceipt | undefined> {
    if (this.#canceled.has(turnId)) return "canceled";
    if ([...this.#unread(), ...this.#pending].some((item) => item.turnId === turnId))
      return "pending";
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
        const unread = options.paused && input.delivery === "steer";
        this.#pending.push({ ...input, delivery: unread ? "steer" : "follow-up" });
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

/** What an agent calls a message that it gets for the nth time again. A restarted Cake finds it. */
function resentId(turnId: string, time: number) {
  const hex = createHash("sha256").update(`${turnId} again ${time}`).digest("hex");
  // Version and variant bits, because an agent may take only UUIDs.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
/** Ends the search for the latest one if an agent claims to know every ID. */
const maxResent = 50;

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
  /** What the agent was given and has not settled. After a restart the input can be unknown. */
  const active = new Map<string, IntegrationInput | undefined>();
  /**
   * What the agent calls messages that it gets again although it may have read them. It would
   * ignore an ID that it already knows.
   */
  const resent = new Map<string, number>();
  const cakeIds = new Map<string, string>();
  const nativeId = (turnId: string) => {
    const time = resent.get(turnId);
    return time === undefined ? turnId : resentId(turnId, time);
  };
  const cakeId = (id: string) => cakeIds.get(id) ?? id;
  const renew = (turnId: string) => {
    resent.set(turnId, (resent.get(turnId) ?? 0) + 1);
    cakeIds.set(nativeId(turnId), turnId);
  };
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

  const ownPart = (part: IntegrationPart): IntegrationPart =>
    part.kind === "text"
      ? {
          ...part,
          ...(part.turnId ? { turnId: cakeId(part.turnId) } : null),
          ...(part.responseToTurnIds
            ? { responseToTurnIds: part.responseToTurnIds.map(cakeId) }
            : null),
        }
      : part;
  /** The snapshot with the IDs that Cake knows the messages by. */
  const own = (snap: IntegrationSnapshot): IntegrationSnapshot =>
    cakeIds.size === 0
      ? snap
      : {
          ...snap,
          messages: snap.messages.map((message) =>
            message.turnId ? { ...message, turnId: cakeId(message.turnId) } : message,
          ),
          ...(snap.parts ? { parts: snap.parts.map(ownPart) } : null),
          ...(snap.activeTurnIds ? { activeTurnIds: snap.activeTurnIds.map(cakeId) } : null),
        };

  const decorate = (native: IntegrationSnapshot): IntegrationSnapshot => {
    const snap = own(native);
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
      activeTurnIds: snap.activeTurnIds ?? (snap.streaming ? [...active.keys()] : []),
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
    const { turnId } = input;
    const given = withReadUnknown(input, undefined);
    active.set(turnId, given);
    const before = snapshotsEmitted;
    try {
      await rawSession.submit({ ...given, turnId: nativeId(turnId) }, signal);
      if (snapshotsEmitted === before) await publish();
    } catch (error) {
      // A stop ended it in the meantime, and it already waits in the queue.
      if ((await engine.receipt(turnId)) === "pending") return;
      if ((await rawSession.receipt?.(nativeId(turnId)).catch(() => undefined)) !== "consumed")
        active.delete(turnId);
      throw error;
    }
  };

  const engine = new SessionQueue({
    name: options.name,
    hasActive: () => active.size > 0,
    // One that comes back from a stop starts a turn of its own.
    send: ({ input, signal }) =>
      dispatchRaw(input.delivery === "steer" ? { ...input, delivery: "follow-up" } : input, signal),
    canSteer: () => active.size > 0 && !stopping,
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
      void engine.advance();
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
      active.has(turnId) || (await rawSession.receipt?.(nativeId(turnId))) === "consumed",
    publish,
    emit,
    onUnsentNotice: (notice) => {
      unsentNotice = notice;
    },
  });

  /** The agent ended before it read this, or nobody can tell whether it did. */
  const takeBack = (
    input: IntegrationInput,
    { turnId, message = "The turn ended first." }: { turnId: string; message?: string },
    unsure: boolean,
  ) => {
    if (unsure) renew(turnId);
    const { undelivered } = engine.putBack([input], new Set(unsure ? [turnId] : []));
    if (undelivered.length)
      emit({
        type: "settled",
        turnId,
        outcome: "failed",
        message: (unsure ? readUnknownMessage : neverReadMessage)(options.name, message),
      });
  };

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
    if (event.type === "part-updated") return emit({ ...event, part: ownPart(event.part) });
    if (event.type === "settled") {
      const { read, ...settled } = { ...event, turnId: cakeId(event.turnId) };
      const input = active.get(settled.turnId);
      active.delete(settled.turnId);
      const complete = settled.outcome === "complete";
      const unread =
        input !== undefined &&
        (read === false || (read === undefined && !complete && input.delivery === "steer"));
      const newlyPaused = settled.outcome === "failed" && engine.onTurnFailed();
      // Only steering, so that an agent which never reads anything doesn't get it forever.
      if (unread && complete && !stopping && input.delivery === "steer") engine.sendUnread([input]);
      else if (unread) takeBack(input, settled, read === undefined);
      else emit(settled);
      if (newlyPaused || unread) void publish();
      notifyIdle();
      if (!stopping && active.size === 0) void engine.advance();
      return;
    }
    emit(event);
  };

  /** What the agent knows of a message, by the ID that it was given last. */
  const latestReceipt = async ({ turnId, delivery }: IntegrationInput) => {
    let receipt = await rawSession.receipt?.(turnId);
    // Only steering is ever given again under another ID.
    while (receipt !== undefined && delivery === "steer" && (resent.get(turnId) ?? 0) < maxResent) {
      const next = await rawSession.receipt?.(resentId(turnId, (resent.get(turnId) ?? 0) + 1));
      if (next === undefined) break;
      renew(turnId);
      receipt = next;
    }
    return receipt;
  };

  /** Not every agent says which turns it works on. It only ever has those of one run. */
  const worksOn = ({ activeTurnIds, streaming }: IntegrationSnapshot, turnId: string) =>
    activeTurnIds?.includes(turnId) ?? streaming;

  /**
   * Settles what the agent was given before a restart and no longer works on. What it still works
   * on keeps the queue waiting, until the agent settles it.
   */
  const reconcile = async (given: readonly IntegrationInput[], paused: boolean) => {
    // Set first, so that a turn which ends in the meantime takes itself out again.
    for (const input of given) active.set(input.turnId, input);
    const snap = await rawSession.snapshot().then(own, (error: unknown) => {
      for (const { turnId } of given) active.delete(turnId);
      throw error;
    });
    for (const { turnId } of given) {
      if (worksOn(snap, turnId) || !active.delete(turnId)) continue;
      const answer = completedReply(snap, turnId);
      emit(
        answer !== undefined
          ? { type: "settled", turnId, outcome: "complete", result: answer }
          : paused
            ? { type: "settled", turnId, outcome: "aborted" }
            : {
                type: "settled",
                turnId,
                outcome: "failed",
                message: `Cake restarted before ${options.name} finished this turn.`,
              },
      );
    }
    notifyIdle();
  };

  const recover = options.recover
    ? async (inputs: readonly IntegrationInput[], paused: boolean) => {
        const saved = new Set<string>();
        const remaining: IntegrationInput[] = [];
        const receipts = new Map<string, InputReceipt | undefined>();
        for (const input of inputs) receipts.set(input.turnId, await latestReceipt(input));
        const current = own(await rawSession.snapshot());
        for (const input of inputs) {
          const { turnId, delivery } = input;
          const status = receipts.get(turnId);
          // It waited after a stop, or Cake ended during one.
          const unsure =
            status === "consumed" &&
            paused &&
            delivery === "steer" &&
            !isCrossSessionInput(input) &&
            !worksOn(current, turnId) &&
            completedReply(current, turnId) === undefined;
          if (status === "canceled") emit({ type: "settled", turnId, outcome: "aborted" });
          else if (unsure) {
            renew(turnId);
            remaining.push(withReadUnknown(input, options.name));
          } else {
            if (status === "consumed") saved.add(turnId);
            remaining.push(input);
          }
        }
        const consumed = engine.queueRecovered(remaining, {
          paused,
          whole: true,
          isSaved: (id) => saved.has(id),
        });
        if (rawSession.recover) {
          const known = consumed.map((input) => ({ ...input, turnId: nativeId(input.turnId) }));
          await engine.hold(() => rawSession.recover!(known, paused));
          const snap = own(await rawSession.snapshot());
          for (const id of snap.activeTurnIds ?? [])
            active.set(
              id,
              inputs.find(({ turnId }) => turnId === id),
            );
        } else if (consumed.length > 0) await reconcile(consumed, paused);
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
      ...(rawSession.history
        ? { history: async (cursor: string) => own(await rawSession.history!(cursor)) }
        : null),
      ...(rawSession.backgroundJobOutput
        ? { backgroundJobOutput: rawSession.backgroundJobOutput.bind(rawSession) }
        : null),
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
