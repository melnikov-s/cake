import { Deferred, Effect, Equal, Option, Ref, Struct, type Semaphore } from "effect";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import {
  SessionRuntimeError,
  type SessionRuntimeTarget,
} from "../integrations/CakeSessionRuntimes";
import {
  canceledRequests,
  type RuntimeRecoveryInput,
  type RuntimeRecoveryRecord,
  type RuntimeRecoveryStorage,
} from "../storage/RuntimeRecoveryStorage";
import { findSessionFileById } from "../storage/session-files";
import { restartDecision } from "./runtime/restart-recovery";
import { openExisting } from "./runtime/session-history";
import { messageOf, runtimeOperation } from "./session-runtime-operations";
import type { makeSessionRuntimeRegistry, SharedRuntime } from "./session-runtime-registry";

const operation = "prepareResolution";
const failure = (sessionId: string, reason: string) =>
  new SessionRuntimeError({
    operation,
    reason: "resolution-blocked",
    message: `Session ${sessionId}: ${reason}`,
  });
const changed = (id: string) =>
  failure(id, "the runtime or its queue changed. Check the session and retry Resolve.");
const atSession = (id: string) =>
  Effect.mapError(
    (cause: unknown) =>
      new SessionRuntimeError({ operation, message: `Session ${id}: ${messageOf(cause)}` }),
  );

// Admission takes queueEdits before the family lock. Keep this order, and retain the
// existing lease until archive publication; never construct a cold runtime to stop it.
const reserve = (gate: Semaphore.Semaphore, sessionId: string) =>
  Effect.acquireRelease(
    gate.take(1).pipe(
      Effect.timeout("30 seconds"),
      Effect.mapError(() =>
        failure(
          sessionId,
          "an input or Stop is still being processed. Retry Resolve when it finishes.",
        ),
      ),
    ),
    () => gate.release(1),
    { interruptible: true },
  );

const joinRuns = (shared: SharedRuntime, pending: Set<string>) =>
  Effect.forEach(
    [...shared.runs],
    ([id, finished]) =>
      pending.has(id) ? Effect.void : Deferred.await(finished).pipe(Effect.ignore),
    { discard: true },
  );

const stop = Effect.fn("CakeSessionRuntimes.stopForResolution")(function* (shared: SharedRuntime) {
  const { runtime } = shared;
  const queued = () => new Set(runtime.pendingRecoveryInputs?.().map((input) => input.turnId));
  const pending = queued();
  const running =
    runtime.streaming ||
    runtime.writing?.() ||
    shared.executions.size ||
    runtime.executingTurnIds?.().length ||
    [...(yield* Ref.get(shared.activeTurns)).keys()].some(
      (id) => !pending.has(id) && !shared.settledInputIds.has(id),
    );
  if (running) {
    if (!runtime.waitForStop)
      return yield* failure(
        runtime.sessionId,
        "this runtime cannot confirm cancellation. Stop it before resolving.",
      );
    // Let Pi settle each accepted prompt normally. Claiming the turn as aborted here
    // would discard a real answer if completion won the race with the Stop signal.
    yield* runtimeOperation(operation, () => runtime.abort({ by: "user" })).pipe(
      atSession(runtime.sessionId),
    );
  }
  // Ordinary Stop hides streaming immediately; cleanup can still own tools and files.
  const join = runtime.waitForStop?.bind(runtime);
  if (join) yield* runtimeOperation(operation, join).pipe(atSession(runtime.sessionId));
  yield* Effect.promise(() => Promise.allSettled([...shared.executions]));
  yield* joinRuns(shared, queued());
  if (runtime.streaming || runtime.writing?.() || runtime.executingTurnIds?.().length)
    return yield* failure(
      runtime.sessionId,
      "Pi is still writing. Wait for cleanup to finish and retry Resolve.",
    );
});

const checkQueue = Effect.fn("CakeSessionRuntimes.checkResolutionQueue")(function* (
  shared: SharedRuntime,
  record: RuntimeRecoveryRecord | undefined,
) {
  const { runtime } = shared;
  const queued = yield* runtimeOperation(operation, () => runtime.listQueuedMessages()).pipe(
    atSession(runtime.sessionId),
  );
  const pending = runtime.pendingRecoveryInputs?.() ?? [];
  const count = queued.steering.length + queued.followUp.length;
  if (count !== pending.length) {
    // Native queued commands have a process-local identity, not a recovery turn ID.
    // Never infer that an unidentified slash-prefixed message is a command.
    const { items } = yield* runtimeOperation(operation, () => runtime.pendingMessages(true)).pipe(
      atSession(runtime.sessionId),
    );
    const unknown = items.find((item) => !item.inputId && item.state !== "command-queued");
    const commands = items.filter(
      (item) =>
        item.state === "command-queued" &&
        !item.inputId &&
        item.lane === "follow-up" &&
        item.queueText === queued.followUp[item.position - 1],
    );
    if (unknown || items.length !== count || pending.length + commands.length !== count)
      return yield* failure(
        runtime.sessionId,
        `cannot identify queued input ${unknown ? `${unknown.lane} #${unknown.position}` : "without a recovery receipt"}. Review the queue, save the text and remove the unmatched item before resolving.`,
      );
  }
  const unmatched = pending.find(
    (item) =>
      !record?.inputs.some((input) => input.turnId === item.turnId && input.text === item.text) &&
      !(
        record?.canceledInputIds?.includes(item.turnId) &&
        record.withdrawnInputs?.some(
          (input) => input.turnId === item.turnId && input.text === item.text,
        )
      ),
  );
  if (unmatched)
    return yield* failure(
      runtime.sessionId,
      `queued ${unmatched.delivery} ${unmatched.turnId} differs from its recovery record. Save the text and review or remove that item before resolving.`,
    );
  if (
    shared.executions.size ||
    runtime.streaming ||
    runtime.writing?.() ||
    runtime.executingTurnIds?.().length ||
    shared.settledInputIds.size ||
    [...(yield* Ref.get(shared.activeTurns)).keys()].some(
      (id) => !pending.some((item) => item.turnId === id),
    )
  )
    return yield* changed(runtime.sessionId);
  return count > 0;
});

/** An interrupted journal may lag Pi's final answer. Never turn such an answer into a cancellation. */
const draftsForWithdrawal = Effect.fn("CakeSessionRuntimes.draftsForWithdrawal")(function* (
  record: RuntimeRecoveryRecord,
) {
  const { sessionId, workingDirectory, sessionDirectory: root } = record;
  const branch = yield* runtimeOperation(operation, async () => {
    const file = await findSessionFileById(sessionId, { workingDirectory, root });
    return file ? openExisting(file, workingDirectory, sessionId).getBranch() : [];
  }).pipe(atSession(sessionId));
  const drafts = [];
  for (const input of record.inputs) {
    const decision = restartDecision(branch, input.turnId);
    if (decision.kind === "settled")
      return yield* failure(
        sessionId,
        "Pi saved an answer that has not settled. Recover its result before resolving.",
      );
    if (decision.kind === "pending") drafts.push(input);
  }
  return drafts;
});

export const prepareSessionResolution = Effect.fn("CakeSessionRuntimes.prepareResolution")(
  function* (
    targets: readonly SessionRuntimeTarget[],
    registry: Effect.Success<ReturnType<typeof makeSessionRuntimeRegistry>>,
    storage: RuntimeRecoveryStorage["Service"],
    gate: Semaphore.Semaphore,
  ) {
    const queues: { sessionId: string; shared: SharedRuntime | undefined }[] = [];
    const records: RuntimeRecoveryRecord[] = [];
    const verifiedQueues = new Set<string>();
    const owner = (id: string) =>
      [...registry.activeRuntimes].filter((item) => item.runtime.sessionId === id);
    for (const target of targets) {
      const { sessionId } = target;
      const [shared, ...others] = owner(sessionId);
      const mismatch = (item: SharedRuntime | RuntimeRecoveryRecord) =>
        item.profile !== "ProjectSession" ||
        item.workingDirectory !== target.workingDirectory ||
        item.sessionDirectory !== target.sessionDirectory;
      if (others.length || (shared && mismatch(shared))) return yield* changed(sessionId);
      if (shared) {
        const retained = yield* registry.retainCurrent(shared).pipe(atSession(sessionId));
        if (Option.isNone(retained) || retained.value !== shared) return yield* changed(sessionId);
        yield* reserve(shared.queueEdits, sessionId);
        yield* reserve(shared.stops, sessionId);
      }
      const record = yield* storage.get(sessionId).pipe(atSession(sessionId));
      if (record && mismatch(record)) return yield* changed(sessionId);
      for (const input of record?.inputs ?? []) {
        const message = parseCrossSessionMessage(input.text)?.metadata;
        if (message?.replyToMessageId || message?.generatedNotice)
          return yield* failure(
            sessionId,
            "a reply is waiting in the queue. Deliver or review it before resolving.",
          );
      }
      queues.push({ sessionId, shared });
    }
    for (const { shared, sessionId } of queues) {
      if (shared) {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            shared.resolving = true;
          }),
          () =>
            Effect.sync(() => {
              shared.resolving = false;
            }),
        );
        yield* stop(shared).pipe(
          Effect.timeout("30 seconds"),
          Effect.catchTag("TimeoutError", () =>
            Effect.fail(
              failure(
                sessionId,
                "Stop has not finished. Check the running tool and retry Resolve.",
              ),
            ),
          ),
        );
      }
    }
    for (const { sessionId, shared } of queues) {
      const record = yield* storage.get(sessionId).pipe(atSession(sessionId));
      if (shared && (yield* checkQueue(shared, record))) verifiedQueues.add(sessionId);
      if (record) records.push(record);
    }
    const drafts = new Map<string, readonly RuntimeRecoveryInput[]>();
    for (const record of records)
      if (record.inputs.length) drafts.set(record.sessionId, yield* draftsForWithdrawal(record));

    const withdraw = Effect.fn("CakeSessionRuntimes.withdrawForResolution")(function* <E>(
      authorize: Effect.Effect<void, E>,
    ) {
      for (const { shared, sessionId } of queues) {
        const current = owner(sessionId);
        if (current.length > 1 || current[0] !== shared) return yield* changed(sessionId);
        if (shared)
          yield* checkQueue(
            shared,
            records.find((item) => item.sessionId === sessionId),
          );
      }
      // Save the exact pending text and cancellation receipts before clearing Pi: clearing
      // rejects the queued promises and their settlement hooks remove recovery inputs.
      yield* gate
        .withPermit(
          Effect.gen(function* () {
            for (const { sessionId } of queues) {
              const record = records.find((item) => item.sessionId === sessionId);
              const current = yield* storage.get(sessionId).pipe(atSession(sessionId));
              if (!Equal.equals(current, record)) return yield* changed(sessionId);
            }
            // The family write-ahead fence must commit before *any* member write.
            // Family obligations stay intact through journal writes and live queue cleanup.
            yield* authorize;
          }),
        )
        .pipe(Effect.uninterruptible);
      // Finish each durable→live pair before the next member. Never hold the
      // recovery gate while joining settlement hooks that acquire it themselves.
      for (const { sessionId, shared } of queues) {
        const record = records.find((item) => item.sessionId === sessionId);
        if (record?.inputs.length)
          yield* gate
            .withPermit(
              Effect.gen(function* () {
                if (!Equal.equals(yield* storage.get(sessionId).pipe(atSession(sessionId)), record))
                  return yield* changed(sessionId);
                yield* storage
                  .update({
                    ...Struct.omit(record, ["issue"]),
                    state: "stopped",
                    inputs: [],
                    ...canceledRequests(record, record.inputs),
                    withdrawnInputs: [
                      ...(record.withdrawnInputs ?? []),
                      ...(drafts.get(record.sessionId) ?? []),
                    ],
                    canceledInputIds: [
                      ...new Set([
                        ...(record.canceledInputIds ?? []),
                        ...record.inputs.map((item) => item.turnId),
                      ]),
                    ],
                  })
                  .pipe(atSession(record.sessionId));
              }),
            )
            .pipe(Effect.uninterruptible);
        if (!shared || !verifiedQueues.has(sessionId)) continue;
        yield* runtimeOperation(operation, () => shared.runtime.clearQueue()).pipe(
          atSession(sessionId),
        );
        yield* joinRuns(shared, new Set()).pipe(
          Effect.timeout("30 seconds"),
          Effect.catchTag("TimeoutError", () => Effect.fail(changed(sessionId))),
        );
        if (yield* checkQueue(shared, undefined)) return yield* changed(sessionId);
      }
    });
    return { records, verifiedQueues, withdraw };
  },
);
