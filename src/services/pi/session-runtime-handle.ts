import { stat } from "node:fs/promises";
import type { Clock, Semaphore } from "effect";
import {
  Cause,
  Deferred,
  Effect,
  Option,
  Result,
  Exit,
  PubSub,
  Ref,
  Schedule,
  Scope,
  Stream,
  Struct,
  Schema,
} from "effect";
import type { ChatConfiguration } from "../../contracts/conversations/session-contract";
import type { SessionModelSwitchStatus } from "../../contracts/conversations/session-model-switch";
import {
  TurnId,
  type ConversationLifecycle,
} from "../../contracts/conversations/conversation-data";
import type { TurnStop } from "../../contracts/conversations/turn-stop";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { parseScheduledMessage } from "../../contracts/conversations/scheduled-message-envelope";
import { jsonValueSchema } from "../../contracts/serialization/json-contract";
import { subagentCompletionInput } from "../../contracts/subagents/subagent-report";
import type { Attachment } from "../../contracts/conversations/session-contract";
import type { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";
import type { ConversationResponseMode } from "../../contracts/conversations/response-mode-reminders";
import type {
  RuntimeRecoveryInput,
  RuntimeRecoveryStorage,
} from "../storage/RuntimeRecoveryStorage";
import { type CakeSessionRuntimesAdapter } from "./CakeSessionRuntimes";
import {
  SessionRuntimeError,
  type CakeSessionHandle,
  type CakeSessionRuntimeAcquireOptions,
  type SessionRuntimeLifecycleEvent,
  type SessionRuntimeUpdate,
} from "../integrations/CakeSessionRuntimes";
import type { CakeSessionRuntime } from "./runtime/cake-session-runtime";
import { TurnCanceledError, TurnDetachedError } from "./runtime/RuntimeTurnCompletion";
import type { SharedRuntime } from "./session-runtime-registry";
import {
  messageOf,
  sessionError,
  runtimeOperation,
  cancellableRuntimeOperation,
  stoppedSubagentParent,
} from "./session-runtime-operations";

type MutableModelSwitchReceipt = {
  -readonly [K in keyof SessionModelSwitchStatus]: SessionModelSwitchStatus[K];
};

/** Waiters only need outcomes of turns that just settled. */
function rememberOutcome(
  outcomes: SharedRuntime["settledOutcomes"],
  turnId: string,
  outcome: "complete" | "failed" | "aborted",
) {
  outcomes.delete(turnId);
  outcomes.set(turnId, outcome);
  for (const id of outcomes.keys()) {
    if (outcomes.size <= 64) break;
    outcomes.delete(id);
  }
}

export function createSessionRuntimeHandle(input: {
  readonly shared: SharedRuntime;
  readonly options: CakeSessionRuntimeAcquireOptions;
  readonly retain: () => Effect.Effect<SharedRuntime, unknown, Scope.Scope>;
  readonly layerScope: Scope.Scope;
  readonly clock: Clock.Clock;
  readonly recoveryStorage: RuntimeRecoveryStorage["Service"];
  readonly recoveryGate: Semaphore.Semaphore;
  readonly persistInput: (
    shared: SharedRuntime,
    input: RuntimeRecoveryInput,
    paused?: boolean,
  ) => Effect.Effect<void, unknown>;
  readonly removeRecoveryInput: (
    sessionId: string,
    turnId: string,
    outcome: "complete" | "failed" | "aborted",
    withdrawal?: "consumed" | "draft",
  ) => Effect.Effect<void, unknown>;
  readonly changelog: CakeSessionRuntimesAdapter["changelog"];
}): CakeSessionHandle {
  const {
    shared,
    options,
    retain,
    layerScope,
    clock,
    recoveryStorage,
    recoveryGate,
    persistInput,
    removeRecoveryInput,
    changelog,
  } = input;
  const call = <A>(operation: string, evaluate: (runtime: CakeSessionRuntime) => Promise<A>) =>
    runtimeOperation(operation, () => evaluate(shared.runtime));
  /** Upkeep outside a turn. The runtime reports no event when it ends. */
  const maintain: typeof call = (operation, evaluate) =>
    call(operation, evaluate).pipe(Effect.ensuring(Effect.sync(shared.workChanged)));
  const checkExecution = (options.checkExecution ?? Effect.void).pipe(
    sessionError("admitExecution"),
  );
  // Reserve only the start under queueEdits. Track the native promise so activity
  // stays visible to Resolve even after IPC disconnects.
  const execute = Effect.fn("CakeSessionRuntimes.execute")(function* <A>(
    operation: string,
    evaluate: (runtime: CakeSessionRuntime) => Promise<A>,
  ) {
    const pending = yield* shared.queueEdits.withPermit(
      checkExecution.pipe(
        Effect.andThen(
          Effect.try({
            try: () => {
              const promise = evaluate(shared.runtime);
              shared.executions.add(promise);
              const settled = () => {
                shared.executions.delete(promise);
                shared.workChanged();
              };
              void promise.then(settled, settled);
              return { promise };
            },
            catch: (cause) => new SessionRuntimeError({ operation, message: messageOf(cause) }),
          }),
        ),
      ),
    );
    return yield* runtimeOperation(operation, () => pending.promise);
  });
  const snapshot = Effect.fn("CakeSessionRuntimes.recoverySnapshot")(function* () {
    const value = yield* call("snapshot", (runtime) => runtime.snapshot());
    const recovered = yield* recoveryStorage.get(value.sessionId).pipe(Effect.result);
    const record = recovered._tag === "Success" ? recovered.success : undefined;
    const issue =
      recovered._tag === "Failure"
        ? recovered.failure.message
        : record?.state === "blocked"
          ? (record.issue ?? "Cannot resume this session")
          : undefined;
    if (!issue) return value;
    return {
      ...value,
      parts: [
        ...value.parts.filter((part) => part.id !== "restart-recovery"),
        {
          id: "restart-recovery",
          kind: "notice" as const,
          tone: "error" as const,
          title:
            recovered._tag === "Failure"
              ? "Recovery metadata needs repair"
              : "Cannot resume session",
          detail: issue,
        },
      ],
    };
  });
  // Whole-queue replacements from every acquired handle share one runtime gate.
  // Never hold this gate for an executing prompt or send-now's new turn.
  const editQueue = Effect.fn("CakeSessionRuntimes.editQueue")(function* <A>(
    operation: string,
    evaluate: (runtime: CakeSessionRuntime) => Promise<A>,
  ) {
    yield* checkExecution;
    const before = shared.runtime.pendingRecoveryInputs?.();
    const result = yield* call(operation, evaluate);
    const after = shared.runtime.pendingRecoveryInputs?.();
    if (before && after)
      yield* recoveryGate
        .withPermit(
          Effect.gen(function* () {
            const record = yield* recoveryStorage.get(shared.runtime.sessionId);
            if (!record) return;
            const cancelled = before
              .filter(
                (item) =>
                  !after.some((next) => next.turnId === item.turnId) &&
                  !shared.runtime.hasConsumedInput?.(item.turnId),
              )
              .map((item) => item.turnId);
            const retained = record.inputs.filter((item) => !cancelled.includes(item.turnId));
            const pendingIds = after.map((item) => item.turnId);
            const inputs = [
              ...retained.filter((item) => !pendingIds.includes(item.turnId)),
              ...after.flatMap((queued) => {
                const input = retained.find((item) => item.turnId === queued.turnId);
                return input
                  ? [
                      {
                        ...Struct.omit(input, ["internal"]),
                        delivery: queued.delivery,
                        text: queued.text,
                        ...(queued.internal === undefined ? null : { internal: queued.internal }),
                      },
                    ]
                  : [];
              }),
            ];
            yield* recoveryStorage.update({
              ...record,
              inputs,
              state: inputs.length === 0 && record.state === "active" ? "complete" : record.state,
              canceledInputIds: [...new Set([...(record.canceledInputIds ?? []), ...cancelled])],
            });
          }),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new SessionRuntimeError({
                operation,
                message: `The runtime queue edit was applied, but its recovery metadata could not be saved. The live queue may differ from the saved recovery record; check the current queue before making further changes. ${messageOf(cause)}`,
              }),
          ),
        );
    return result;
  }, shared.queueEdits.withPermit);
  const updates = Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before reading the snapshot. Runtime events produced
      // while Pi builds the snapshot are buffered by this subscription,
      // eliminating the initial snapshot/live-event gap.
      const subscription = yield* PubSub.subscribe(shared.events);
      const initial = yield* snapshot();
      return Stream.make({ _tag: "Snapshot" as const, snapshot: initial }).pipe(
        Stream.concat(
          Stream.fromEffect(PubSub.take(subscription)).pipe(
            Stream.repeat(Schedule.forever),
            // Durable captures and publications can overlap reconnect. Skip events
            // already covered by the initial read, with separate watermarks for
            // advisory accounting and the later transcript transaction.
            Stream.filter((event) => {
              if (!("projectionRevision" in event) || event.projectionRevision === undefined)
                return true;
              const covered =
                event.type === "usage-updated"
                  ? initial.usageProjectionRevision
                  : initial.projectionRevision;
              return covered === undefined || event.projectionRevision > covered;
            }),
            Stream.map((event): SessionRuntimeUpdate => ({ _tag: "Event", event })),
          ),
        ),
      );
    }),
  );

  const lifecycle = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(shared.lifecycleEvents);
      const sessionId = shared.runtime.sessionId;
      const active = yield* Ref.get(shared.activeTurns);
      const initial: ConversationLifecycle = {
        _tag: "Runtime",
        sessionId,
        ready: true,
        streaming: shared.runtime.streaming,
        activeTurnIds: [...active]
          .filter(([id, delivery]) => delivery !== "follow-up" && !shared.settledInputIds.has(id))
          .map(([id]) => TurnId.make(id)),
      };
      return Stream.succeed(initial).pipe(
        Stream.concat(
          Stream.fromSubscription(subscription).pipe(
            Stream.map((event): ConversationLifecycle => {
              switch (event.type) {
                case "streaming":
                  return {
                    _tag: "StreamingChanged",
                    sessionId,
                    streaming: event.streaming,
                  };
                case "turn-accepted":
                  return {
                    _tag: "TurnAccepted",
                    sessionId,
                    turnId: TurnId.make(event.turnId),
                    delivery: event.delivery,
                  };
                case "turn-settled":
                  return {
                    _tag: "TurnSettled",
                    sessionId,
                    turnId: TurnId.make(event.turnId),
                    outcome: event.outcome,
                    ...(event.stopped ? { stopped: true } : null),
                    ...(event.message === undefined ? null : { message: event.message }),
                  };
              }
            }),
          ),
        ),
      );
    }),
  );

  const publishTurnEvent = (runtime: SharedRuntime, event: SessionRuntimeLifecycleEvent) =>
    PubSub.publish(runtime.lifecycleEvents, event).pipe(
      Effect.andThen(PubSub.publish(runtime.events, event)),
    );

  const nativeReceipt = (turnId: string) =>
    shared.runtime.inputReceipt
      ? call("inputReceipt", async (runtime) => runtime.inputReceipt?.(turnId))
      : Effect.succeed(
          shared.runtime.hasConsumedInput?.(turnId) ? ("consumed" as const) : undefined,
        );

  const startTurnUnlocked = Effect.fn("CakeSessionRuntimes.startTurnUnlocked")(function* (
    delivery: "prompt" | "steer" | "follow-up",
    text: string,
    attachments: ReadonlyArray<Attachment>,
    markdown = false,
    presentationMode?: ProjectSessionPresentationMode,
    automaticTitle?: boolean,
    responseMode?: ConversationResponseMode,
    recovered?: RuntimeRecoveryInput,
    paused = false,
    admissionId?: string,
    internal = recovered?.internal,
    resumeQueue?: boolean,
    human = false,
  ) {
    const coordination = parseCrossSessionMessage(text);
    const turnId =
      recovered?.turnId ?? admissionId ?? coordination?.metadata.messageId ?? crypto.randomUUID();
    if (shared.profile === "ChatSourceSession") {
      // A stop makes a permanent chat take unread steering back. It gives the same message again
      // when its turn comes.
      const record = yield* recoveryStorage
        .get(shared.runtime.sessionId)
        .pipe(sessionError(delivery));
      if (record?.canceledInputIds?.includes(turnId) && !(yield* nativeReceipt(turnId))) {
        const canceledInputIds = record.canceledInputIds.filter((id) => id !== turnId);
        yield* recoveryStorage.update({ ...record, canceledInputIds }).pipe(sessionError(delivery));
        shared.settledInputIds.delete(turnId);
      }
    }
    if ((yield* Ref.get(shared.activeTurns)).has(turnId) || shared.settledInputIds.has(turnId))
      return turnId;
    if (!recovered && (coordination || admissionId)) {
      if (yield* nativeReceipt(turnId)) return turnId;
      const record = yield* recoveryStorage
        .get(shared.runtime.sessionId)
        .pipe(sessionError(delivery));
      if (
        record?.inputs.some((input) => input.turnId === turnId) ||
        record?.canceledInputIds?.includes(turnId)
      )
        return turnId;
      if (
        record?.state === "stopped" &&
        shared.profile === "ProjectSession" &&
        internal?._tag === "SubagentCompletion"
      )
        return yield* stoppedSubagentParent();
      // A stable admission id also belongs to human input carrying reminders.
      // Only automatic work must wait for a person to resume a stopped session.
      if (
        (!human || coordination) &&
        internal?._tag !== "UserWithReminders" &&
        (record?.state === "blocked" || (record?.state === "stopped" && record.inputs.length > 0))
      )
        return yield* new SessionRuntimeError({
          operation: delivery,
          message: "This session needs user input before accepting more automatic work",
        });
    }
    const turnScope = yield* Scope.make();
    const retained = yield* retain().pipe(
      Effect.provideService(Scope.Scope, turnScope),
      sessionError(delivery),
    );
    const settle = Effect.fn("CakeSessionRuntimes.settleTurn")(function* (
      outcome: "complete" | "failed" | "aborted",
      message?: string,
    ) {
      // Mark settling before leaving activeTurns so waiters never see a gap.
      retained.settledInputIds.add(turnId);
      const active = yield* Ref.modify(retained.activeTurns, (turns) => {
        if (!turns.has(turnId)) return [false, turns] as const;
        const next = new Map(turns);
        next.delete(turnId);
        return [true, next] as const;
      });
      retained.workChanged();
      // Clearing the queue can race Pi persisting the answer just before
      // agent_settled. The transcript wins over withdrawal in that narrow window.
      const resolution = retained.resolution;
      const result =
        retained.turnResults.get(turnId) ??
        (resolution && outcome === "aborted" ? retained.runtime.savedResult?.(turnId) : undefined);
      retained.turnResults.delete(turnId);
      // A run whose final response errored or was cut off at a token limit never
      // produced a final answer, even though Pi's prompt resolved normally.
      const unfinished = result?.stopReason === "error" || result?.stopReason === "length";
      const settledOutcome =
        outcome !== "complete" &&
        !(resolution && outcome === "aborted" && (result?.stopReason === "stop" || unfinished))
          ? outcome
          : unfinished
            ? "failed"
            : result?.stopReason === "aborted"
              ? "aborted"
              : "complete";
      const settledMessage =
        message ?? (outcome === "complete" && unfinished ? result.errorMessage : undefined);
      if (active) {
        const event: SessionRuntimeLifecycleEvent = {
          type: "turn-settled",
          sessionId: retained.runtime.sessionId,
          turnId,
          outcome: settledOutcome,
        };
        if (settledMessage !== undefined) Object.assign(event, { message: settledMessage });
        // Settle the authoritative journal before callbacks can wait on
        // report delivery while a newer turn runs and succeeds.
        const withdrawnByResolve = resolution !== undefined && settledOutcome === "aborted";
        yield* removeRecoveryInput(
          retained.runtime.sessionId,
          turnId,
          settledOutcome,
          withdrawnByResolve
            ? retained.runtime.hasConsumedInput?.(turnId)
              ? "consumed"
              : "draft"
            : undefined,
        ).pipe(
          Effect.catch((cause) => {
            if (!resolution) return Effect.die(cause);
            // Keep publishing the genuine turn result, but do not commit Resolve
            // or reconcile a provisional cancellation after a journal write failed.
            resolution.writeFailure = new SessionRuntimeError({
              operation: "prepareResolution",
              message: messageOf(cause),
            });
            return Effect.logWarning("Resolve could not persist queue settlement", {
              turnId,
              cause,
            });
          }),
        );
        yield* publishTurnEvent(retained, event);
        yield* options.onTurnActivityChanged ?? Effect.void;
        // Publish the outcome only after settlement hooks.
        const recordOutcome = Effect.sync(() =>
          rememberOutcome(retained.settledOutcomes, turnId, settledOutcome),
        );
        yield* (
          options.onTurnSettled?.({
            sessionId: retained.runtime.sessionId,
            turnId,
            outcome: settledOutcome,
            ...(result ? { result } : null),
            ...(withdrawnByResolve ? { withdrawnByResolve: true } : null),
            ...(settledMessage ? { message: settledMessage } : null),
          }) ?? Effect.void
        ).pipe(Effect.ensuring(recordOutcome));
      }
      retained.settledInputIds.delete(turnId);
    });
    // The runtime closed under durable input that has no outcome yet. Settling it
    // here would report a failure while another engine or restart recovery still
    // finishes it, so only this runtime's claim ends; the recovery input remains.
    const detach = Effect.fn("CakeSessionRuntimes.detachTurn")(function* (message: string) {
      yield* Ref.update(retained.activeTurns, (turns) => {
        const next = new Map(turns);
        next.delete(turnId);
        return next;
      });
      retained.workChanged();
      retained.turnResults.delete(turnId);
      yield* Effect.logWarning("Runtime closed before its accepted input settled", {
        sessionId: retained.runtime.sessionId,
        turnId,
        message,
      });
      yield* options.onTurnActivityChanged ?? Effect.void;
    });
    const finished = yield* Deferred.make<void, SessionRuntimeError>();
    // Input the user withdrew (abort, removed queue row, cleared queue) is a
    // cancellation of accepted work, not a failure of the session.
    const run = Effect.tryPromise({
      try: () => {
        retained.startingInputs.delete(turnId);
        return paused && retained.runtime.restoreInput
          ? retained.runtime.restoreInput(
              recovered ?? {
                turnId,
                text,
                delivery,
                attachments: [...attachments],
                markdown,
              },
            )
          : recovered && retained.runtime.recoverInput
            ? retained.runtime.recoverInput(recovered)
            : retained.runtime.prompt(
                text,
                delivery,
                [...attachments],
                markdown,
                turnId,
                presentationMode,
                automaticTitle,
                responseMode,
                internal,
                resumeQueue,
              );
      },
      catch: (cause) => cause,
    }).pipe(
      Effect.matchEffect({
        onSuccess: () => settle("complete"),
        onFailure: (cause) =>
          cause instanceof TurnDetachedError
            ? detach(cause.message)
            : (cause instanceof TurnCanceledError
                ? settle("aborted")
                : settle("failed", messageOf(cause))
              ).pipe(
                Effect.andThen(
                  Deferred.fail(
                    finished,
                    new SessionRuntimeError({ operation: delivery, message: messageOf(cause) }),
                  ),
                ),
              ),
      }),
      Effect.ensuring(Scope.close(turnScope, Exit.void)),
    );
    // Catalog/activity listeners must not hold admission: a slow one would stall every send.
    const announceActivity = (options.onTurnActivityChanged ?? Effect.void).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("Could not announce accepted turn activity", {
              sessionId: retained.runtime.sessionId,
              turnId,
              cause: Cause.pretty(cause),
            }),
      ),
      Effect.forkIn(layerScope),
    );
    // Saving the input and starting its run are one step: a send deadline must not leave an
    // input saved but never running. The caller's receipt check relies on this.
    const accept = Effect.uninterruptible(
      Effect.gen(function* () {
        yield* Effect.try({
          try: () => retained.runtime.assertModelAvailable?.(),
          catch: (cause) =>
            new SessionRuntimeError({ operation: delivery, message: messageOf(cause) }),
        });
        yield* persistInput(
          retained,
          {
            turnId,
            text,
            delivery,
            attachments: [...attachments],
            markdown,
            ...(internal === undefined ? null : { internal }),
            ...(presentationMode === undefined ? null : { presentationMode }),
            ...(responseMode === undefined ? null : { responseMode }),
            ...(automaticTitle === undefined ? null : { automaticTitle }),
          },
          paused,
        ).pipe(sessionError(delivery));
        if (delivery !== "follow-up") {
          const alreadyWorking =
            retained.runtime.streaming ||
            [...(yield* Ref.get(retained.activeTurns))].some(
              ([id, kind]) => kind !== "follow-up" && !retained.settledInputIds.has(id),
            );
          if (!alreadyWorking) retained.activityTiming.startedAt = clock.currentTimeMillisUnsafe();
        }
        yield* Ref.update(retained.activeTurns, (turns) => new Map(turns).set(turnId, delivery));
        retained.workChanged();
        yield* publishTurnEvent(retained, {
          type: "turn-accepted",
          sessionId: retained.runtime.sessionId,
          turnId,
          delivery,
        });
        retained.runs.set(turnId, finished);
        retained.startingInputs.add(turnId);
        yield* run.pipe(
          Effect.ensuring(Deferred.succeed(finished, undefined)),
          Effect.ensuring(
            Effect.sync(() => {
              retained.startingInputs.delete(turnId);
              retained.runs.delete(turnId);
            }),
          ),
          Effect.forkIn(layerScope),
        );
        yield* announceActivity;
      }),
    );
    yield* (
      options.admitTurn
        ? options.admitTurn(
            {
              turnId,
              text,
              delivery,
              ...(internal === undefined ? null : { internal }),
            },
            accept,
          )
        : accept
    ).pipe(
      sessionError(delivery),
      Effect.onExit((exit) =>
        Exit.isFailure(exit) ? Scope.close(turnScope, Exit.void) : Effect.void,
      ),
    );
    if (
      (options.profile._tag === "ProjectSession" || options.profile._tag === "AutomationSession") &&
      options.runtime.newSession
    ) {
      // A new identity becomes discoverable at the first durable message, not
      // turn acceptance. Handled commands can finish without a conversation;
      // failed preparation must fail creation rather than leave a ghost identity.
      yield* Deferred.await(retained.initialTranscriptPersisted).pipe(
        Effect.raceFirst(Deferred.await(finished)),
      );
    }
    const persisted = yield* Effect.promise(() =>
      stat(retained.runtime.sessionFile).then(
        () => true,
        () => false,
      ),
    );
    if (persisted)
      yield* recoveryGate
        .withPermit(
          Effect.gen(function* () {
            const record = yield* recoveryStorage.get(retained.runtime.sessionId);
            if (record && !record.transcriptPersisted)
              yield* recoveryStorage.update({ ...record, transcriptPersisted: true });
          }),
        )
        .pipe(sessionError(delivery));
    return turnId;
  });
  const startTurn = (...args: Parameters<typeof startTurnUnlocked>) =>
    shared.turnAdmissions.withPermit(startTurnUnlocked(...args));

  const claimAbortedTurns = Effect.fn("CakeSessionRuntimes.claimAbortedTurns")(function* (
    turnIds: ReadonlyArray<string>,
  ) {
    const claimed = yield* Ref.modify(shared.activeTurns, (turns) => {
      const claimed = turnIds.filter((turnId) => turns.has(turnId));
      const next = new Map(turns);
      for (const turnId of claimed) next.delete(turnId);
      return [claimed, next] as const;
    });
    shared.workChanged();
    for (const turnId of claimed) rememberOutcome(shared.settledOutcomes, turnId, "aborted");
    return claimed;
  });

  const settleAbortedTurns = Effect.fn("CakeSessionRuntimes.settleAbortedTurns")(function* (
    turnIds: ReadonlyArray<string>,
    stop: TurnStop | undefined,
  ) {
    yield* Effect.forEach(
      turnIds,
      (turnId) =>
        Effect.gen(function* () {
          shared.settledInputIds.delete(turnId);
          shared.turnResults.delete(turnId);
          yield* removeRecoveryInput(shared.runtime.sessionId, turnId, "aborted").pipe(
            sessionError("abort"),
          );
          yield* publishTurnEvent(shared, {
            type: "turn-settled",
            sessionId: shared.runtime.sessionId,
            turnId,
            outcome: "aborted",
            ...(stop ? { stopped: true } : null),
          });
          yield* options.onTurnActivityChanged ?? Effect.void;
          if (options.onTurnSettled)
            yield* options
              .onTurnSettled({
                sessionId: shared.runtime.sessionId,
                turnId,
                outcome: "aborted",
                ...(stop ? { stop } : null),
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SessionRuntimeError({ operation: "abort", message: String(cause) }),
                ),
              );
        }),
      { discard: true },
    );
  });

  const recoverInputs = Effect.fn("CakeSessionRuntimes.recoverInputs")(function* (
    inputs: ReadonlyArray<RuntimeRecoveryInput>,
    paused = false,
  ) {
    yield* checkExecution;
    const canceled = yield* recoveryGate
      .withPermit(
        Effect.gen(function* () {
          const record = yield* recoveryStorage.get(shared.runtime.sessionId);
          if (record?.state === "blocked")
            yield* recoveryStorage.update({
              ...Struct.omit(record, ["issue"]),
              state: paused ? "stopped" : "active",
            });
          return new Set(record?.canceledInputIds);
        }),
      )
      .pipe(sessionError("recover"));
    for (const input of inputs) {
      if (canceled.has(input.turnId)) continue;
      yield* startTurn(
        paused ? "follow-up" : input.delivery,
        input.text,
        input.attachments,
        input.markdown,
        input.presentationMode,
        input.automaticTitle,
        input.responseMode,
        input,
        paused,
      );
    }
  });

  const deliverInput = Effect.fn("CakeSessionRuntimes.deliverInput")(function* (
    delivery: "prompt" | "steer" | "follow-up",
    text: string,
    attachments: ReadonlyArray<Attachment>,
    markdown = false,
    presentationMode?: ProjectSessionPresentationMode,
    automaticTitle?: boolean,
    responseMode?: ConversationResponseMode,
    admissionId?: string,
    internal?: RuntimeRecoveryInput["internal"],
    resumeQueue?: boolean,
    human = false,
  ) {
    const record = yield* recoveryStorage
      .get(shared.runtime.sessionId)
      .pipe(sessionError(delivery));
    if (
      record?.state === "blocked" &&
      (!internal || internal._tag === "UserWithReminders") &&
      !parseCrossSessionMessage(text) &&
      !parseScheduledMessage(text)
    ) {
      // Continue the original turns and their reporting obligations. A
      // continuation is not a user stop and must not publish an abort.
      yield* recoverInputs(record.inputs);
    }
    return yield* startTurn(
      delivery,
      text,
      attachments,
      markdown,
      presentationMode,
      automaticTitle,
      responseMode,
      undefined,
      false,
      admissionId,
      internal,
      resumeQueue,
      human,
    );
  }, shared.queueEdits.withPermit);

  return {
    ...(options.runtime.sessionId === undefined ? { nativeRef: shared.runtime.sessionId } : null),
    modelSwitchStatus: () =>
      Effect.sync(() => (shared.modelSwitch ? { ...shared.modelSwitch } : undefined)),
    switchModel: Effect.fn("CakeSessionRuntimes.switchModel")(
      (configuration: ChatConfiguration, afterToolCallId?: string) =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            if (!shared.runtime.waitForStop)
              return yield* new SessionRuntimeError({
                operation: "switchModel",
                message: "This runtime cannot join cancellation cleanup; nothing was stopped",
              });
            if (
              shared.modelSwitch?.status === "accepted" ||
              shared.modelSwitch?.status === "switching"
            )
              return yield* new SessionRuntimeError({
                operation: "switchModel",
                message:
                  "A model handoff is already pending for this session; read sessions.model-switch-status",
              });
            const receipt: MutableModelSwitchReceipt = {
              operationId: crypto.randomUUID(),
              status: "accepted",
              stage: "receipt",
            };
            shared.modelSwitch = receipt;
            const runningAtRequest =
              shared.runtime.streaming ||
              (shared.runtime.executingTurnIds?.().length ?? 0) > 0 ||
              [...(yield* Ref.get(shared.activeTurns)).values()].some(
                (delivery) => delivery !== "follow-up",
              );
            const finished = yield* Deferred.make<typeof receipt>();
            const job = Effect.scoped(
              Effect.gen(function* () {
                yield* retain().pipe(sessionError("switchModel"));
                if (afterToolCallId) {
                  // The executor must return and Pi must record its result before we abort its run.
                  if (shared.runtime.waitForToolReceipt) {
                    yield* cancellableRuntimeOperation(
                      "switchModel.receipt",
                      (signal) =>
                        shared.runtime.waitForToolReceipt?.(afterToolCallId, signal) ??
                        Promise.reject(new Error("Tool receipt unavailable")),
                    ).pipe(Effect.timeout("1 minute"));
                  } else {
                    const result = yield* updates.pipe(
                      Stream.filterMap((update) =>
                        update._tag === "Snapshot"
                          ? Result.succeed(update.snapshot)
                          : update.event.type === "snapshot-updated"
                            ? Result.succeed(update.event.snapshot)
                            : Result.fail(undefined),
                      ),
                      Stream.filter(
                        (value) =>
                          !value.streaming ||
                          value.parts.some(
                            (part) =>
                              part.kind === "tool" &&
                              part.id === `tool-${afterToolCallId}` &&
                              part.state !== "running",
                          ),
                      ),
                      Stream.runHead,
                      Effect.timeout("1 minute"),
                      sessionError("switchModel"),
                    );
                    if (
                      Option.isNone(result) ||
                      !result.value.parts.some(
                        (part) =>
                          part.kind === "tool" &&
                          part.id === `tool-${afterToolCallId}` &&
                          part.state === "success",
                      )
                    )
                      return yield* new SessionRuntimeError({
                        operation: "switchModel",
                        message:
                          "The calling tool did not finish successfully; nothing was stopped",
                      });
                  }
                }
                yield* shared.queueEdits.withPermit(
                  shared.turnAdmissions.withPermit(
                    Effect.gen(function* () {
                      yield* checkExecution;
                      receipt.status = "switching";
                      const running =
                        runningAtRequest ||
                        shared.runtime.streaming ||
                        (shared.runtime.executingTurnIds?.().length ?? 0) > 0 ||
                        [...(yield* Ref.get(shared.activeTurns)).values()].some(
                          (delivery) => delivery !== "follow-up",
                        );
                      receipt.stage = "stop";
                      if (running) {
                        const stoppingTurnIds = shared.runtime.executingTurnIds?.() ?? [];
                        yield* call("switchModel.stop", (runtime) => runtime.abort());
                        yield* call(
                          "switchModel.join",
                          (runtime) =>
                            runtime.waitForStop?.() ??
                            Promise.reject(new Error("Cancellation join unavailable")),
                        );
                        // Do not relinquish accepted-turn ownership if abort/join fails.
                        const claimed = yield* claimAbortedTurns(stoppingTurnIds);
                        yield* settleAbortedTurns(claimed, undefined);
                      } else {
                        // A previous Stop may already hide streaming while cleanup still owns Pi.
                        yield* call(
                          "switchModel.join",
                          (runtime) =>
                            runtime.waitForStop?.() ??
                            Promise.reject(new Error("Cancellation join unavailable")),
                        );
                      }
                      receipt.stage = "configure";
                      yield* call("switchModel.configure", (runtime) =>
                        runtime.applyConfiguration(configuration),
                      );
                      receipt.stage = "continue";
                      if (running) {
                        receipt.turnId = yield* startTurnUnlocked("prompt", "Continue.", [], false);
                      }
                      yield* (options.onSessionChanged ?? Effect.void).pipe(
                        sessionError("switchModel.publish"),
                      );
                      receipt.stage = "complete";
                      receipt.status = running ? "continued" : "changed";
                    }),
                  ),
                );
              }),
            ).pipe(
              Effect.catch((error) =>
                Effect.sync(() => {
                  receipt.status = "failed";
                  receipt.error = messageOf(error);
                }),
              ),
              Effect.ensuring(Deferred.succeed(finished, receipt)),
            );
            // The handoff belongs to the backend, not the soon-to-be-aborted tool executor.
            yield* job.pipe(
              Effect.forkIn(layerScope, { startImmediately: true, uninterruptible: false }),
            );
            return afterToolCallId
              ? { ...receipt }
              : { ...(yield* restore(Deferred.await(finished))) };
          }),
        ),
    ),
    submit: (input) =>
      deliverInput(
        input.delivery,
        input.text,
        input.attachments,
        input.markdown,
        input.presentationMode,
        input.automaticTitle,
        input.responseMode,
        input.turnId,
        input.internal,
        input.resumeQueue,
        input.human,
      ),
    recover: (inputs, paused = false) =>
      recoverInputs(inputs, paused).pipe(shared.queueEdits.withPermit),
    currentTurnIds: () =>
      Ref.get(shared.activeTurns).pipe(Effect.map((turns) => [...turns.keys()])),
    profile: shared.profile,
    reviewChat:
      shared.profile === "DiscussionSession" && shared.acquireOptions.runtime.reportOnly === true,
    updates,
    lifecycle,
    snapshot,
    cancelScheduledInput: (turnId) =>
      Effect.gen(function* () {
        const receipt = yield* call("scheduledInputReceipt", async (runtime) =>
          runtime.scheduledInputReceipt?.(turnId),
        );
        if (receipt?.status === "consumed") return;
        yield* editQueue("cancelScheduledInput", async (runtime) => {
          if (!runtime.cancelScheduledInput)
            throw new Error("Target cannot withdraw scheduled input");
          await runtime.cancelScheduledInput(turnId);
        });
        yield* recoveryGate
          .withPermit(
            Effect.gen(function* () {
              const record = yield* recoveryStorage.get(shared.runtime.sessionId);
              if (!record) return;
              yield* recoveryStorage.update({
                ...record,
                inputs: record.inputs.filter((item) => item.turnId !== turnId),
                canceledInputIds: [...new Set([...(record.canceledInputIds ?? []), turnId])],
              });
            }),
          )
          .pipe(sessionError("cancelScheduledInput"));
      }),
    scheduledInputReceipt: (turnId) =>
      Effect.gen(function* () {
        const receipt = yield* call("scheduledInputReceipt", async (runtime) =>
          runtime.scheduledInputReceipt?.(turnId),
        );
        if (receipt) return receipt;
        const record = yield* recoveryStorage
          .get(shared.runtime.sessionId)
          .pipe(sessionError("scheduledInputReceipt"));
        if (record?.canceledInputIds?.includes(turnId)) return { status: "canceled" as const };
        if (record?.inputs.some((item) => item.turnId === turnId))
          return { status: "pending" as const };
        return undefined;
      }),
    inputReceipt: (turnId) =>
      Effect.gen(function* () {
        const record = yield* recoveryStorage
          .get(shared.runtime.sessionId)
          .pipe(sessionError("inputReceipt"));
        if (record?.canceledInputIds?.includes(turnId)) return "canceled" as const;
        const receipt = yield* nativeReceipt(turnId);
        if (receipt) return receipt;
        if (record?.inputs.some((item) => item.turnId === turnId)) return "pending" as const;
        return undefined;
      }),
    ...(shared.runtime.hasAdmittedInput
      ? {
          hasAdmittedInput: (turnId: string) =>
            call(
              "hasAdmittedInput",
              (runtime) => runtime.hasAdmittedInput?.(turnId) ?? Promise.resolve(false),
            ),
        }
      : null),
    admittedDigestIds:
      shared.profile === "CakeChatSession" || shared.profile === "ProjectSession"
        ? () =>
            recoveryStorage.get(shared.runtime.sessionId).pipe(
              Effect.map((record) => record?.deliveredDigestIds ?? []),
              sessionError("digestReceipts"),
            )
        : undefined,
    prompt: (
      text,
      attachments = [],
      markdown = false,
      presentationMode,
      automaticTitle,
      responseMode,
    ) =>
      deliverInput(
        "prompt",
        text,
        attachments,
        markdown,
        presentationMode,
        automaticTitle,
        responseMode,
      ),
    steer: (text, attachments = [], markdown = false, presentationMode, responseMode) =>
      deliverInput("steer", text, attachments, markdown, presentationMode, undefined, responseMode),
    followUp: (text, attachments = [], markdown = false, presentationMode, responseMode) =>
      deliverInput(
        "follow-up",
        text,
        attachments,
        markdown,
        presentationMode,
        undefined,
        responseMode,
      ),
    queueCommand: Effect.fn("CakeSessionRuntimes.queueCommand")(function* (command) {
      // Like accepted prompts, commands retain their runtime until completion or cancellation.
      const commandScope = yield* Scope.make();
      const completed = yield* Deferred.make<void>();
      const receipt = yield* retain().pipe(
        Effect.provideService(Scope.Scope, commandScope),
        Effect.flatMap((retained) =>
          shared.queueEdits.withPermit(
            checkExecution.pipe(
              Effect.andThen(
                runtimeOperation("queueCommand", () =>
                  retained.runtime.queueCommand(command, () => {
                    Deferred.doneUnsafe(completed, Effect.void);
                  }),
                ).pipe(Effect.uninterruptible),
              ),
            ),
          ),
        ),
        sessionError("queueCommand"),
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? Scope.close(commandScope, Exit.void) : Effect.void,
        ),
      );
      yield* Deferred.await(completed).pipe(
        Effect.ensuring(Scope.close(commandScope, Exit.void)),
        Effect.forkIn(layerScope),
      );
      return receipt;
    }),
    exportSideChatHistory: () =>
      call("exportSideChatHistory", (runtime) => {
        if (!runtime.exportSideChatHistory)
          throw new Error("This conversation cannot export side-chat history");
        return runtime.exportSideChatHistory();
      }),
    importSideChatHistory: (input) =>
      call("importSideChatHistory", (runtime) => {
        if (!runtime.importSideChatHistory)
          throw new Error("This conversation cannot import side-chat history");
        return runtime.importSideChatHistory(input);
      }),
    inspectSession: (query) =>
      cancellableRuntimeOperation("inspectSession", (signal) =>
        shared.runtime.inspectSession(query, signal),
      ),
    projectChatSections: () =>
      call("projectChatSections", (runtime) => {
        if (!runtime.projectChatSections) throw new Error("Not a Project Chat");
        return runtime.projectChatSections();
      }),
    history: (cursor) =>
      call("history", (runtime) => {
        if (!runtime.history) throw new Error("This conversation does not paginate history");
        return runtime.history(cursor);
      }),
    listQueuedMessages: () => call("listQueuedMessages", (runtime) => runtime.listQueuedMessages()),
    pendingMessages: (includeTransport) =>
      call("pendingMessages", (runtime) => runtime.pendingMessages(includeTransport)),
    reorderPendingMessage: (input) =>
      editQueue("reorderPendingMessage", (runtime) => runtime.reorderPendingMessage(input)),
    clearQueue: () => editQueue("clearQueue", (runtime) => runtime.clearQueue()),
    cancelSteering: () => editQueue("cancelSteering", (runtime) => runtime.cancelSteering()),
    updateQueuedMessage: (partId, text) =>
      editQueue("updateQueuedMessage", (runtime) => runtime.updateQueuedMessage(partId, text)),
    setQueuePaused: (paused) =>
      shared.queueEdits.withPermit(
        checkExecution.pipe(
          Effect.andThen(call("setQueuePaused", (runtime) => runtime.setQueuePaused(paused))),
        ),
      ),
    removeQueuedMessage: (partId) =>
      editQueue("removeQueuedMessage", (runtime) => runtime.removeQueuedMessage(partId)),
    steerQueuedMessage: (partId) =>
      editQueue("steerQueuedMessage", (runtime) => runtime.steerQueuedMessage(partId)),
    sendQueuedMessageNow: (partId) =>
      Effect.gen(function* () {
        // Pi validates the selection before aborting. Leave completion ownership
        // intact on rejection (and let prompt settlement clean up post-abort failures).
        const result = yield* execute("sendQueuedMessageNow", (runtime) =>
          runtime.sendQueuedMessageNow(partId),
        );
        const claimed = yield* claimAbortedTurns(result.abortedTurnIds);
        yield* settleAbortedTurns(claimed, undefined);
        return result.queued;
      }),
    editMessage: (
      entryId,
      text,
      attachments,
      renderUserMessageAsMarkdown,
      presentationMode,
      responseMode,
    ) =>
      shared.runtime.editMessage
        ? execute(
            "editMessage",
            (runtime) =>
              runtime.editMessage?.(
                entryId,
                text,
                [...attachments],
                renderUserMessageAsMarkdown,
                presentationMode,
                responseMode,
              ) ?? Promise.resolve(),
          )
        : Effect.fail(
            new SessionRuntimeError({
              operation: "editMessage",
              message: "Message editing is unavailable",
            }),
          ),
    convertTopic: (topic) =>
      call("convertTopic", (runtime) => {
        if (!runtime.convertTopic) throw new Error("Only available in Project Chat");
        return runtime.convertTopic(topic);
      }),
    setTopicState: shared.runtime.setTopicState
      ? (change) =>
          call("setTopicState", (runtime) => {
            if (!runtime.setTopicState) throw new Error("Only available in permanent Cake chats");
            return runtime.setTopicState(change);
          })
      : undefined,
    resolveProjectChatRecovery: shared.runtime.resolveProjectChatRecovery
      ? (request) =>
          call("resolveProjectChatRecovery", (runtime) => {
            if (!runtime.resolveProjectChatRecovery)
              throw new Error("Only available in Project Chat");
            return runtime.resolveProjectChatRecovery(request);
          })
      : undefined,
    setUserMessageMarkdown: (entryId, renderAsMarkdown) =>
      call("setUserMessageMarkdown", (runtime) =>
        runtime.setUserMessageMarkdown(entryId, renderAsMarkdown),
      ),
    abort: Effect.fn("CakeSessionRuntimes.abort")(function* (stop?: TurnStop) {
      const claimed = yield* claimAbortedTurns(shared.runtime.executingTurnIds?.() ?? []);
      // Cancellation must not queue behind recovery-file writes or turn admission.
      yield* call("abort", (runtime) => runtime.abort(stop));
      yield* recoveryGate
        .withPermit(
          Effect.gen(function* () {
            const record = yield* recoveryStorage.get(shared.runtime.sessionId);
            if (record) yield* recoveryStorage.update({ ...record, state: "stopped" });
          }),
        )
        .pipe(sessionError("abort"));
      // This settles accepted work, not provider/tool cleanup. The adapter fences
      // the stopped run and keeps the runtime reserved until cleanup actually ends.
      yield* settleAbortedTurns(claimed, stop);
    }, shared.stops.withPermit),
    executeCommand: (command, arguments_) =>
      command === "changelog"
        ? changelog().pipe(
            sessionError("executeCommand"),
            Effect.map((text) => text),
          )
        : execute("executeCommand", (runtime) =>
            runtime
              .prompt(
                `/${command}${arguments_.trim() ? ` ${arguments_.trim()}` : ""}`,
                "prompt",
                [],
              )
              .then(() => undefined),
          ),
    applyConfiguration: (configuration) =>
      shared.queueEdits.withPermit(
        call("applyConfiguration", (runtime) => runtime.applyConfiguration(configuration)),
      ),
    setModel: (provider, modelId) =>
      shared.queueEdits.withPermit(
        call("setModel", (runtime) => runtime.setModel(provider, modelId)),
      ),
    setFastMode: (enabled) =>
      shared.runtime.setFastMode
        ? call("setFastMode", (runtime) => runtime.setFastMode?.(enabled) ?? Promise.resolve())
        : Effect.fail(
            new SessionRuntimeError({
              operation: "setFastMode",
              message: "Fast mode is unavailable",
            }),
          ),
    setThinkingLevel: (level) =>
      call("setThinkingLevel", (runtime) => runtime.setThinkingLevel(level)),
    setPiSetting: (update) => call("setPiSetting", (runtime) => runtime.setPiSetting(update)),
    navigate: (entryId, options) =>
      execute("navigate", (runtime) => runtime.navigate(entryId, options)),
    compact: (instructions) => execute("compact", (runtime) => runtime.compact(instructions)),
    compactMemory: Effect.fn("CakeSessionRuntimes.compactMemory")(function* () {
      if ((yield* Ref.get(shared.activeTurns)).size > 0)
        return yield* new SessionRuntimeError({
          operation: "compactMemory",
          message: "Wait for this chat to finish before compacting.",
        });
      yield* maintain("compactMemory", (runtime) => {
        if (!runtime.compactMemory)
          throw new Error("Memory compaction is only available for permanent chats.");
        return runtime.compactMemory();
      });
    }),
    compactIfIdle: Effect.fn("CakeSessionRuntimes.compactIfIdle")(function* (instructions) {
      // Accepted work can precede the runtime's asynchronous preparation.
      if ((yield* Ref.get(shared.activeTurns)).size > 0) return { status: "busy" as const };
      // Explicit idle maintenance can operate on archived history without Restore.
      return yield* maintain("compactIfIdle", (runtime) => {
        if (!runtime.compactIfIdle)
          throw new Error("Idle-only compaction is unavailable for this runtime");
        return runtime.compactIfIdle(instructions);
      }).pipe(Effect.uninterruptible);
    }),
    toolPruneIfIdle: Effect.fn("CakeSessionRuntimes.toolPruneIfIdle")(function* () {
      if ((yield* Ref.get(shared.activeTurns)).size > 0) return { status: "busy" as const };
      return yield* maintain("toolPruneIfIdle", (runtime) => {
        if (!runtime.toolPruneIfIdle)
          throw new Error("Idle-only tool pruning is unavailable for this runtime");
        return runtime.toolPruneIfIdle();
      }).pipe(Effect.uninterruptible);
    }),
    rename: (name, onlyIfUnnamed) =>
      call("rename", (runtime) => runtime.rename(name, onlyIfUnnamed)),
    fork: (entryId, title) => call("fork", (runtime) => runtime.fork(entryId, title)),
    toolPrune: (entryId) => execute("toolPrune", (runtime) => runtime.toolPrune(entryId)),
    reviewParentContext: () =>
      Effect.try({
        try: () => shared.runtime.getReviewParentContext?.(),
        catch: (cause) => cause,
      }).pipe(
        sessionError("reviewParentContext"),
        Effect.flatMap((context) =>
          context
            ? Effect.succeed(context)
            : Effect.fail(
                new SessionRuntimeError({
                  operation: "reviewParentContext",
                  message: "The parent session context is unavailable",
                }),
              ),
        ),
      ),
    // A worker report joins the parent's one input queue exactly like a user message:
    // visible, steerable, removable, and kept when other queued items are edited.
    notifySubagentCompletion: (result, completionId) => {
      const json = Schema.decodeUnknownSync(jsonValueSchema)(result);
      if (shared.runtime.notifySubagentCompletion)
        return call(
          "notifySubagentCompletion",
          (runtime) => runtime.notifySubagentCompletion?.(json, completionId) ?? Promise.resolve(),
        );
      const input = subagentCompletionInput(json, completionId);
      return deliverInput(
        "follow-up",
        input.text,
        [],
        false,
        undefined,
        false,
        undefined,
        completionId,
        input.internal,
      ).pipe(Effect.asVoid);
    },
    reload: () =>
      shared.runtime.reload
        ? call("reload", (runtime) => runtime.reload?.() ?? Promise.resolve())
        : Effect.fail(
            new SessionRuntimeError({ operation: "reload", message: "Reload is unavailable" }),
          ),
    publishSessionChanged: () =>
      (options.onSessionChanged ?? Effect.void).pipe(sessionError("publishSessionChanged")),
    callCakeOperation: (command, input) =>
      shared.runtime.callCakeOperation
        ? cancellableRuntimeOperation(
            "callCakeOperation",
            (signal) =>
              shared.runtime.callCakeOperation?.(command, input, signal) ??
              Promise.reject(new Error("Cake operations are unavailable")),
          )
        : Effect.fail(
            new SessionRuntimeError({
              operation: "callCakeOperation",
              message: "Cake operations are unavailable",
            }),
          ),
    callCakeTool: (command, input) =>
      shared.runtime.callCakeTool
        ? cancellableRuntimeOperation(
            "callCakeTool",
            (signal) =>
              shared.runtime.callCakeTool?.(command, input, signal) ??
              Promise.reject(new Error("Cake tool is unavailable")),
          )
        : Effect.fail(
            new SessionRuntimeError({
              operation: "callCakeTool",
              message: "Cake tool is unavailable",
            }),
          ),
    dispatchExtensionCompanionAction: (id, action, value) =>
      shared.runtime.dispatchExtensionCompanionAction
        ? call(
            "dispatchExtensionCompanionAction",
            (runtime) =>
              runtime.dispatchExtensionCompanionAction?.(id, action, value) ?? Promise.resolve(),
          )
        : Effect.fail(
            new SessionRuntimeError({
              operation: "dispatchExtensionCompanionAction",
              message: "Extension companions are unavailable",
            }),
          ),
  } satisfies CakeSessionHandle;
}
