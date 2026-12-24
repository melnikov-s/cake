import { toolPruneCommand } from "../../contracts/project-sessions/session-compaction";
import type {
  InputReceipt,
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

const unsentNoticeId = "cake-host-queue-unsent";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const notDelivered = (count: number) =>
  count === 1
    ? "A message from another session wasn’t delivered, and won’t be sent later."
    : `${count} messages from other sessions weren’t delivered, and won’t be sent later.`;

const neverRead = (name: string, reason: string) =>
  `${name} never read this message, and Cake won’t send it again. ${reason}`;

export interface HostQueueOptions {
  /** Whether `rawSession.submit` supports `{ delivery: "steer" }` while a turn is active. */
  readonly steer: boolean;
  /** Whether the integration declared `capabilities.recover`. */
  readonly recover: boolean;
  /** Human-readable integration name used in notices when an automatic advance fails. */
  readonly name: string;
}

export interface HostedQueueSession {
  readonly session: IntegrationSession;
  /** Intercepts raw events from the integration before forwarding them to Cake's session stream. */
  readonly onRawEvent: (event: IntegrationObservation) => void;
}

type NoticePart = Extract<IntegrationPart, { kind: "notice" }>;

/**
 * Wraps a single-turn `IntegrationSession` (one without its own `queue`) in Cake's standard
 * host-managed queue: serialization, pause/resume, edit, move, remove, `sendNow`, mid-turn
 * `steer`, cross-session immediate-fail semantics, queued `/toolprune`, and restart recovery.
 */
export function withHostQueue(
  rawSession: IntegrationSession,
  emit: (event: IntegrationObservation) => void,
  options: HostQueueOptions,
): HostedQueueSession {
  const active = new Set<string>();
  const pending: IntegrationInput[] = [];
  const canceled = new Set<string>();
  let paused = false;
  let released: string | undefined;
  let sending = false;
  let stopping = false;
  let stops = 0;
  let pruningTurnId: string | undefined;
  let closed = false;
  let snapshotsEmitted = 0;
  let unsentNotice: NoticePart | undefined;
  const idleWaiters: (() => void)[] = [];

  const isBusy = () => active.size > 0 || pruningTurnId !== undefined;

  const notifyIdle = () => {
    if (isBusy()) return;
    for (const resolve of idleWaiters.splice(0)) resolve();
  };

  const waitIdle = () =>
    isBusy() && !closed
      ? new Promise<void>((resolve) => {
          idleWaiters.push(resolve);
        })
      : Promise.resolve();

  const decorateSnapshot = (snap: IntegrationSnapshot): IntegrationSnapshot => {
    const busy = snap.streaming || pruningTurnId !== undefined;
    const activeTurnIds =
      snap.activeTurnIds !== undefined
        ? pruningTurnId && !snap.activeTurnIds.includes(pruningTurnId)
          ? [...snap.activeTurnIds, pruningTurnId]
          : snap.activeTurnIds
        : busy
          ? [...new Set([...active, ...(pruningTurnId ? [pruningTurnId] : [])])]
          : [];
    const notice = unsentNotice;
    const parts =
      notice && snap.parts
        ? snap.parts.some((part) => part.id === notice.id)
          ? snap.parts
          : [...snap.parts, notice]
        : snap.parts;
    const diagnostics =
      notice && !snap.parts
        ? [...(snap.diagnostics ?? []), [notice.title, notice.detail].filter(Boolean).join(": ")]
        : snap.diagnostics;
    return {
      ...snap,
      streaming: busy,
      activeTurnIds,
      queuePaused: paused,
      ...(parts ? { parts } : null),
      ...(diagnostics ? { diagnostics } : null),
    };
  };

  const emitSnapshot = async () => {
    if (closed) return;
    try {
      const snap = await rawSession.snapshot();
      if (closed) return;
      snapshotsEmitted += 1;
      emit({ type: "snapshot", snapshot: decorateSnapshot(snap) });
    } catch {
      // If the raw session cannot snapshot right now, let the caller's next operation surface it.
    }
  };

  const take = (turnId: string): IntegrationInput => {
    const index = pending.findIndex((item) => item.turnId === turnId);
    const [item] = index < 0 ? [] : pending.splice(index, 1);
    if (!item) throw new Error("That message is no longer queued");
    return item;
  };

  const nextUp = (): IntegrationInput | undefined => {
    const [first] = pending;
    if (!first) return undefined;
    return paused && first.turnId !== released ? undefined : first;
  };

  const failCrossSessionQueued = (reason: string) => {
    const undelivered: IntegrationInput[] = [];
    for (let i = pending.length - 1; i >= 0; i -= 1) {
      const item = pending[i]!;
      if (isCrossSessionInput(item)) {
        pending.splice(i, 1);
        undelivered.unshift(item);
      }
    }
    for (const item of undelivered) {
      emit({
        type: "settled",
        turnId: item.turnId,
        outcome: "failed",
        message: neverRead(options.name, reason),
      });
    }
    return undelivered.length;
  };

  const runQueuedPrune = async (input: IntegrationInput) => {
    const prune = rawSession.pruneTools?.bind(rawSession);
    if (!prune) return;
    pruningTurnId = input.turnId;
    await emitSnapshot();
    let outcome: "complete" | "failed" = "complete";
    let errorMessage: string | undefined;
    try {
      await prune();
    } catch (error) {
      outcome = "failed";
      errorMessage = messageOf(error);
    } finally {
      pruningTurnId = undefined;
    }
    await emitSnapshot();
    if (!closed) {
      emit({
        type: "settled",
        turnId: input.turnId,
        outcome,
        ...(errorMessage ? { message: errorMessage } : null),
      });
    }
    notifyIdle();
    void advance();
  };

  const handleAdvanceFailure = async (
    error: unknown,
    next: IntegrationInput,
    wasStopped: boolean,
  ) => {
    if (closed) return;
    const reason = messageOf(error);
    released = undefined;
    if (wasStopped) {
      pending.unshift(next);
      paused = pending.length > 0;
      await emitSnapshot();
      return;
    }
    if (isCrossSessionInput(next)) {
      const hasHumanWaiting = pending.some((item) => !isCrossSessionInput(item));
      if (hasHumanWaiting) paused = true;
      unsentNotice = {
        kind: "notice",
        id: unsentNoticeId,
        tone: "error",
        title: "The next message wasn’t sent",
        detail: [
          reason,
          notDelivered(1),
          ...(hasHumanWaiting ? ["Your messages are still in the queue."] : []),
        ].join(" "),
      };
      await emitSnapshot();
      emit({
        type: "settled",
        turnId: next.turnId,
        outcome: "failed",
        message: neverRead(options.name, reason),
      });
      return;
    }
    pending.unshift(next);
    paused = true;
    unsentNotice = {
      kind: "notice",
      id: unsentNoticeId,
      tone: "error",
      title: "The next message wasn’t sent",
      detail: [reason, "Your messages are still in the queue."].join(" "),
    };
    await emitSnapshot();
  };

  const advance = async (): Promise<void> => {
    if (closed || sending || stopping || isBusy()) return;
    const candidate = nextUp();
    if (!candidate) return;
    if (candidate.text.trim() === toolPruneCommand && rawSession.pruneTools) {
      pending.shift();
      if (released === candidate.turnId) released = undefined;
      void runQueuedPrune(candidate);
      return;
    }
    sending = true;
    const stopToken = stops;
    pending.shift();
    if (released === candidate.turnId) released = undefined;
    unsentNotice = undefined;
    active.add(candidate.turnId);
    const snapshotsBefore = snapshotsEmitted;
    let submitted = false;
    try {
      await rawSession.submit(candidate);
      submitted = true;
    } catch (error) {
      const existing = await rawSession.receipt?.(candidate.turnId).catch(() => undefined);
      if (existing === "consumed") {
        submitted = true;
      } else {
        active.delete(candidate.turnId);
        await handleAdvanceFailure(error, candidate, stops !== stopToken);
      }
    } finally {
      sending = false;
    }
    if (submitted && snapshotsEmitted === snapshotsBefore) await emitSnapshot();
    if (!isBusy() && !paused) void advance();
  };

  const onRawEvent = (event: IntegrationObservation) => {
    if (event.type === "snapshot") {
      snapshotsEmitted += 1;
      emit({ type: "snapshot", snapshot: decorateSnapshot(event.snapshot) });
      return;
    }
    if (event.type === "snapshot-updated") {
      snapshotsEmitted += 1;
      emit({ ...event, snapshot: decorateSnapshot(event.snapshot) });
      return;
    }
    if (event.type === "disconnected") {
      closed = true;
      for (const resolve of idleWaiters.splice(0)) resolve();
      emit(event);
      return;
    }
    if (event.type === "settled") {
      active.delete(event.turnId);
      let newlyPaused = false;
      if (event.outcome === "failed") {
        released = undefined;
        if (!paused && pending.some((item) => !isCrossSessionInput(item))) {
          paused = true;
          newlyPaused = true;
        }
      }
      emit(event);
      if (newlyPaused) void emitSnapshot();
      notifyIdle();
      if (!stopping && !isBusy()) void advance();
      return;
    }
    emit(event);
  };

  const receipt = async (turnId: string): Promise<InputReceipt | undefined> => {
    if (canceled.has(turnId)) return "canceled";
    if (pending.some((item) => item.turnId === turnId)) return "pending";
    if (active.has(turnId) || pruningTurnId === turnId) return "consumed";
    return rawSession.receipt?.(turnId);
  };

  const submit = async (input: IntegrationInput, signal?: AbortSignal): Promise<void | string> => {
    if ((await receipt(input.turnId)) !== undefined) return;

    // Mid-turn steering goes straight to the running turn when supported.
    if (
      input.delivery === "steer" &&
      options.steer &&
      active.size > 0 &&
      !stopping &&
      !pruningTurnId
    ) {
      active.add(input.turnId);
      const snapshotsBefore = snapshotsEmitted;
      try {
        const result = await rawSession.submit(input, signal);
        if (snapshotsEmitted === snapshotsBefore) await emitSnapshot();
        return result;
      } catch (error) {
        const existing = await rawSession.receipt?.(input.turnId).catch(() => undefined);
        if (existing !== "consumed") active.delete(input.turnId);
        throw error;
      }
    }

    if (isBusy() || sending || stopping || (paused && input.delivery !== "prompt")) {
      pending.push({ ...input, delivery: "follow-up" });
      await emitSnapshot();
      return;
    }

    if (input.text.trim() === toolPruneCommand && rawSession.pruneTools) {
      void runQueuedPrune(input);
      return;
    }

    sending = true;
    const stopToken = stops;
    unsentNotice = undefined;
    active.add(input.turnId);
    const snapshotsBefore = snapshotsEmitted;
    try {
      const result = await rawSession.submit(input, signal);
      if (stops !== stopToken) return result;
      if (input.metadata?.resumeQueue === true && paused) {
        paused = false;
        await emitSnapshot();
      } else if (snapshotsEmitted === snapshotsBefore) {
        await emitSnapshot();
      }
      return result;
    } catch (error) {
      const existing = await rawSession.receipt?.(input.turnId).catch(() => undefined);
      if (existing !== "consumed") active.delete(input.turnId);
      throw error;
    } finally {
      sending = false;
      if (!isBusy()) void advance();
    }
  };

  const stop = async (reason?: Options, run?: Pick<IntegrationRun, "id">): Promise<void> => {
    const wasPaused = paused;
    const wasReleased = released;
    const hadPending = pending.length > 0;
    stops += 1;
    released = undefined;
    if (hadPending) paused = true;
    stopping = true;
    try {
      await (run ? rawSession.stop(reason, run) : rawSession.stop(reason));
    } catch (error) {
      paused = wasPaused;
      released = wasReleased;
      throw error;
    } finally {
      stopping = false;
    }
    if (hadPending && !wasPaused) await emitSnapshot();
  };

  const queue: IntegrationQueue = {
    list: async () => [...pending],
    remove: async (turnId) => {
      take(turnId);
      if (released === turnId) released = undefined;
      canceled.add(turnId);
      await emitSnapshot();
      emit({ type: "settled", turnId, outcome: "aborted" });
    },
    edit: async (turnId, text) => {
      const index = pending.findIndex((item) => item.turnId === turnId);
      const item = pending[index];
      if (!item) throw new Error("That message is no longer queued");
      pending[index] = { ...item, text, displayText: text };
    },
    move: async (turnId, beforeTurnId) => {
      const item = take(turnId);
      const index = pending.findIndex((other) => other.turnId === beforeTurnId);
      pending.splice(index < 0 ? pending.length : index, 0, item);
    },
    pause: async (nextPaused) => {
      paused = nextPaused;
      if (paused) released = undefined;
      await emitSnapshot();
      if (!paused) void advance();
    },
    ...(options.steer
      ? {
          steer: async (turnId: string) => {
            const index = pending.findIndex((item) => item.turnId === turnId);
            const item = pending[index];
            if (!item) throw new Error("That message is no longer queued");
            if (active.size === 0 || stopping || pruningTurnId)
              throw new Error(`${options.name} isn’t working now. The message is still queued.`);
            pending.splice(index, 1);
            if (released === turnId) released = undefined;
            active.add(turnId);
            const snapshotsBefore = snapshotsEmitted;
            try {
              await rawSession.submit({ ...item, delivery: "steer" });
              if (snapshotsEmitted === snapshotsBefore) await emitSnapshot();
            } catch (error) {
              const existing = await rawSession.receipt?.(turnId).catch(() => undefined);
              if (existing !== "consumed") {
                active.delete(turnId);
                pending.splice(Math.min(index, pending.length), 0, item);
              }
              throw error;
            }
          },
        }
      : null),
    sendNow: async (turnId, run) => {
      if (!pending.some((item) => item.turnId === turnId))
        throw new Error("That message is no longer queued");
      stops += 1;
      stopping = true;
      try {
        if (active.size > 0) {
          await (run ? rawSession.stop(undefined, run) : rawSession.stop(undefined));
          await waitIdle();
        }
        if (closed) return;
        const item = take(turnId);
        pending.unshift(item);
        released = turnId;
      } finally {
        stopping = false;
      }
      await advance();
    },
  };

  const recover = options.recover
    ? async (inputs: readonly IntegrationInput[], startPaused: boolean): Promise<void> => {
        const consumed: IntegrationInput[] = [];
        const unconsumed: IntegrationInput[] = [];
        for (const input of inputs) {
          const status = await rawSession.receipt?.(input.turnId);
          if (status === "canceled") {
            emit({ type: "settled", turnId: input.turnId, outcome: "aborted" });
            continue;
          }
          if (status === "consumed") consumed.push(input);
          else unconsumed.push(input);
        }
        for (const input of unconsumed) pending.push({ ...input, delivery: "follow-up" });
        paused = startPaused && pending.length > 0;

        if (rawSession.recover) {
          sending = true;
          try {
            await rawSession.recover(consumed, startPaused);
          } finally {
            sending = false;
          }
          const snap = await rawSession.snapshot();
          for (const id of snap.activeTurnIds ?? []) active.add(id);
          if (snap.queuePaused === true && pending.length > 0) {
            if (!startPaused)
              failCrossSessionQueued(
                `${options.name} couldn’t read the full conversation after a restart.`,
              );
            paused = pending.length > 0;
          }
        } else if (consumed.length > 0) {
          const snap = await rawSession.snapshot();
          for (const input of consumed) {
            const answer = completedReply(snap, input.turnId);
            if (answer !== undefined)
              emit({ type: "settled", turnId: input.turnId, outcome: "complete", result: answer });
            else if (startPaused)
              emit({ type: "settled", turnId: input.turnId, outcome: "aborted" });
            else
              emit({
                type: "settled",
                turnId: input.turnId,
                outcome: "failed",
                message: `Cake restarted before ${options.name} finished this turn.`,
              });
          }
        }

        await emitSnapshot();
        await advance();
      }
    : undefined;

  const pruneTools = rawSession.pruneTools
    ? async (): Promise<ToolPruneOutcome> => {
        if (isBusy() || sending || stopping) return "busy";
        return rawSession.pruneTools!();
      }
    : undefined;

  const session: IntegrationSession = {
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
    snapshot: async () => decorateSnapshot(await rawSession.snapshot()),
    submit,
    stop,
    close: async () => {
      closed = true;
      for (const resolve of idleWaiters.splice(0)) resolve();
      await rawSession.close();
    },
    queue,
    receipt,
    ...(recover ? { recover } : null),
  };

  return { session, onRawEvent };
}
