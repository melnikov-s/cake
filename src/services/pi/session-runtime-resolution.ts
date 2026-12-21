import { Deferred, Effect, Equal, Option, Struct, type Semaphore } from "effect";
import {
  SessionRuntimeError,
  type SessionResolutionTarget,
} from "../integrations/CakeSessionRuntimes";
import {
  canceledRequests,
  type RuntimeRecoveryInput,
  type RuntimeRecoveryStorage,
} from "../storage/RuntimeRecoveryStorage";
import { findSessionFileById } from "../storage/session-files";
import { restartDecision } from "./runtime/restart-recovery";
import { openExisting } from "./runtime/session-history";
import { messageOf, runtimeOperation } from "./session-runtime-operations";
import type { makeSessionRuntimeRegistry, SharedRuntime } from "./session-runtime-registry";

const operation = "prepareResolution";
const failure = (sessionId: string, reason: string) =>
  new SessionRuntimeError({ operation, message: `Session ${sessionId}: ${reason}` });
const active = (sessionId: string) =>
  new SessionRuntimeError({
    operation,
    reason: "resolution-blocked",
    message: `Session ${sessionId}: work is still active. Wait for it to finish before resolving.`,
  });
const changed = (id: string) => failure(id, "the runtime changed during Resolve. Retry Resolve.");
const atSession = (id: string) =>
  Effect.mapError((cause: unknown) => failure(id, messageOf(cause)));

// Admission takes queueEdits before the family lock. Keep this order, and retain the
// existing lease until archive publication. Never construct a cold Pi runtime here.
const reserve = (gate: Semaphore.Semaphore) =>
  Effect.acquireRelease(gate.take(1), () => gate.release(1), { interruptible: true });

const assertIdle = Effect.fn("CakeSessionRuntimes.assertIdleForResolution")(function* (
  shared: SharedRuntime,
) {
  const { runtime } = shared;
  if (
    runtime.streaming ||
    runtime.writing?.() ||
    runtime.executingTurnIds?.().length ||
    shared.executions.size ||
    shared.startingInputs.size
  )
    return yield* active(runtime.sessionId);
});

// Non-native adapters can expose a queue without the Pi controller's full payloads.
const fallbackQueue = Effect.fn("CakeSessionRuntimes.resolutionQueue")(function* (
  shared: SharedRuntime,
) {
  const { runtime } = shared;
  const { steering, followUp } = yield* runtimeOperation(operation, () =>
    runtime.listQueuedMessages(),
  ).pipe(atSession(runtime.sessionId));
  const identified = [...(runtime.pendingRecoveryInputs?.() ?? [])];
  return (
    [
      ["steer", steering],
      ["follow-up", followUp],
    ] as const
  ).flatMap(([delivery, texts]) =>
    texts.map((text): RuntimeRecoveryInput => {
      const index = identified.findIndex(
        (item) => item.delivery === delivery && item.text === text,
      );
      const item = index < 0 ? undefined : identified.splice(index, 1)[0];
      return {
        turnId: item?.turnId ?? crypto.randomUUID(),
        text,
        delivery,
        attachments: [],
        markdown: false,
        ...(item?.internal ? { internal: item.internal } : null),
      };
    }),
  );
});

const retainInputs = Effect.fn("CakeSessionRuntimes.retainResolutionInputs")(function* (
  target: SessionResolutionTarget,
  live: readonly RuntimeRecoveryInput[],
  storage: RuntimeRecoveryStorage["Service"],
  fullPayloads: boolean,
) {
  const { sessionId, workingDirectory, sessionDirectory, profile = "ProjectSession" } = target;
  const record = yield* storage.get(sessionId).pipe(atSession(sessionId));
  if (
    record &&
    (record.profile !== profile ||
      record.workingDirectory !== workingDirectory ||
      record.sessionDirectory !== sessionDirectory)
  )
    return yield* changed(sessionId);
  if (!record?.inputs.length && !live.length) return;

  // The journal may lag a persisted answer. Keep the actual transcript and do not
  // create a cancellation receipt for a turn already consumed by Pi.
  const branch = record?.inputs.length
    ? yield* runtimeOperation(operation, async () => {
        const file = await findSessionFileById(sessionId, {
          workingDirectory,
          root: sessionDirectory,
          direct: target.direct,
        });
        return file ? openExisting(file, workingDirectory, sessionId).getBranch() : [];
      }).pipe(atSession(sessionId))
    : [];
  const unfinished = (record?.inputs ?? []).filter(
    (input) => restartDecision(branch, input.turnId).kind !== "settled",
  );
  const withdrawn = [...(record?.withdrawnInputs ?? [])];
  const sameInput = (a: RuntimeRecoveryInput, b: RuntimeRecoveryInput) =>
    a.turnId === b.turnId && a.text === b.text;
  const snapshots = live.map((item) => {
    const saved =
      unfinished.find((input) => sameInput(input, item)) ??
      withdrawn.find((input) => sameInput(input, item));
    return !saved
      ? item
      : fullPayloads
        ? { ...saved, ...item }
        : { ...saved, delivery: item.delivery };
  });
  for (const item of [
    ...unfinished.filter((input) => !live.some((item) => sameInput(input, item))),
    ...snapshots,
  ]) {
    if (!withdrawn.some((previous) => Equal.equals(previous, item))) withdrawn.push(item);
  }
  const base = record ?? {
    sessionId,
    workingDirectory,
    sessionDirectory,
    profile,
    transcriptPersisted: true,
    state: "stopped" as const,
    inputs: [],
  };
  const canceled = [...unfinished, ...snapshots].filter(
    (item) => restartDecision(branch, item.turnId).kind === "pending",
  );
  yield* storage
    .update({
      ...Struct.omit(base, ["issue"]),
      state: "stopped",
      inputs: [],
      ...canceledRequests(base, [...new Map(canceled.map((item) => [item.turnId, item])).values()]),
      withdrawnInputs: withdrawn,
      canceledInputIds: [
        ...new Set([...(base.canceledInputIds ?? []), ...canceled.map((item) => item.turnId)]),
      ],
    })
    .pipe(atSession(sessionId));
});

export const prepareSessionResolution = Effect.fn("CakeSessionRuntimes.prepareResolution")(
  function* (
    targets: readonly SessionResolutionTarget[],
    registry: Effect.Success<ReturnType<typeof makeSessionRuntimeRegistry>>,
    storage: RuntimeRecoveryStorage["Service"],
    gate: Semaphore.Semaphore,
  ) {
    const owner = (id: string) =>
      [...registry.activeRuntimes].filter((item) => item.runtime.sessionId === id);
    const queues: {
      target: SessionResolutionTarget;
      shared?: SharedRuntime;
      frozen?: readonly RuntimeRecoveryInput[];
    }[] = [];
    for (const target of targets) {
      const { sessionId } = target;
      const [shared, ...others] = owner(sessionId);
      if (
        others.length ||
        (shared &&
          (shared.profile !== (target.profile ?? "ProjectSession") ||
            shared.workingDirectory !== target.workingDirectory ||
            shared.sessionDirectory !== target.sessionDirectory))
      )
        return yield* changed(sessionId);
      if (!shared) {
        queues.push({ target });
        continue;
      }
      // Don't wait behind a live command or signal Stop, even on the user path.
      yield* assertIdle(shared);
      const retained = yield* registry.retainCurrent(shared).pipe(atSession(sessionId));
      if (Option.isNone(retained) || retained.value !== shared) return yield* changed(sessionId);
      yield* reserve(shared.queueEdits);
      yield* reserve(shared.stops);
      yield* assertIdle(shared);
      const frozen = yield* Effect.acquireRelease(
        Effect.sync(() => shared.runtime.reserveResolutionQueue?.()),
        (reservation) => Effect.sync(() => reservation?.release()),
      );
      queues.push({ target, shared, ...(frozen ? { frozen: frozen.inputs } : null) });
    }

    return {
      withdraw: Effect.fn("CakeSessionRuntimes.withdrawForResolution")(function* <E>(
        authorize: Effect.Effect<void, E>,
      ) {
        const inputs: (readonly RuntimeRecoveryInput[])[] = [];
        for (const { target, shared, frozen } of queues) {
          const current = owner(target.sessionId);
          if (current.length > 1 || current[0] !== shared) return yield* changed(target.sessionId);
          const live = frozen ?? (shared ? yield* fallbackQueue(shared) : []);
          if (shared) yield* assertIdle(shared);
          inputs.push(live);
        }
        // Fence family admission and delivery before discarding any runnable copy.
        yield* authorize;
        for (const [index, { target, shared, frozen }] of queues.entries()) {
          const live = inputs[index] ?? [];
          yield* gate.withPermit(retainInputs(target, live, storage, frozen !== undefined));
          if (!shared || !live.length) continue;
          yield* Effect.gen(function* () {
            shared.resolving = true;
            const runs = live.flatMap(({ turnId }) => {
              const run = shared.runs.get(turnId);
              return run ? [run] : [];
            });
            yield* runtimeOperation(operation, () => shared.runtime.clearQueue()).pipe(
              atSession(target.sessionId),
            );
            // Join cancellations for this queue only, not unrelated result delivery.
            yield* Effect.forEach(runs, (run) => Deferred.await(run).pipe(Effect.ignore), {
              discard: true,
            });
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                shared.resolving = false;
              }),
            ),
          );
        }
      }, Effect.uninterruptible),
    };
  },
);
