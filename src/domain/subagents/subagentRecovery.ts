import { Deferred, Effect, Struct } from "effect";
import { SubagentError } from "../../contracts/subagents/subagent-data";
import { SubagentCoordinator } from "../../services/subagents/SubagentCoordinator";
import {
  CakeSessionRuntimes,
  type CakeSessionRuntimeAcquireOptions,
} from "../../services/integrations/CakeSessionRuntimes";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import type { SubagentRecord } from "../../services/storage/SubagentStorage";
import { SubagentEnvironment } from "../../services/subagents/SubagentEnvironment";
import {
  RuntimeRecoveryStorage,
  type RuntimeRecoveryRecord,
} from "../../services/storage/RuntimeRecoveryStorage";
import { CakeChatConfiguration } from "../../services/cake-chats/CakeChatConfiguration";
import { locations } from "../project-sessions/projectSessionLocations";
import { acquireOptions as projectOptions } from "../project-sessions/projectSessionRuntime";
import { acquireOptions as chatOptions } from "../cake-chats/cakeChatRuntime";
import * as chatLocations from "../cake-chats/cakeChatLocations";
import { makeSubagentParent, type SubagentControlRequirements } from "./subagentControl";
import { completionReport, hasQuietReport, needsNoNotice } from "./subagentCompletion";
import { restore } from "./subagents";
import { readEarlierAnswers } from "./subagentAnswers";

/** A crash can leave the worker checkpoint behind a committed runtime stop/removal. */
export function recoverWorkerIntent(
  record: SubagentRecord,
  intent: RuntimeRecoveryRecord | undefined,
): SubagentRecord {
  if (!intent || (record.status !== "running" && record.status !== "queued")) return record;
  const pendingInputs = record.pendingInputs.filter(
    (input) => !intent.canceledInputIds?.includes(input.turnId),
  );
  if (intent.state === "stopped" || intent.state === "blocked" || pendingInputs.length === 0) {
    const blocked = intent.state === "blocked";
    return {
      ...record,
      status: blocked ? "error" : "aborted",
      error: blocked
        ? (intent.issue ?? "Review interrupted worker activity before continuing.")
        : "Worker input withdrawn",
      pendingInputs: [],
      // Nobody chose this end, so the parent still hears of it.
      ...(blocked ? null : { completionDisposition: "waited" as const }),
    };
  }
  return { ...record, pendingInputs };
}

/** A run that ended between restarts still owes its parent the answers of its finished turns. */
const keepFinishedAnswers = Effect.fn("SubagentRecovery.keepFinishedAnswers")(function* (
  record: SubagentRecord,
  recovered: SubagentRecord,
) {
  if (recovered.status === record.status || !record.notifyOnCompletion) return recovered;
  const answers = yield* readEarlierAnswers(record, recovered.status, { parts: [] });
  return answers.length
    ? { ...recovered, completionDisposition: record.completionDisposition }
    : recovered;
});

/** The worker's aborted checkpoint is the write-ahead Stop intent. On restart
 * there is no observer left to drain it. Retire the private runtime journal and
 * retain the outcome before replacing that checkpoint with settled metadata. */
const reconcileInterruptedAbort = Effect.fn("SubagentRecovery.reconcileInterruptedAbort")(
  function* (
    record: SubagentRecord,
    intent: RuntimeRecoveryRecord | undefined,
    parentOptions: CakeSessionRuntimeAcquireOptions,
  ) {
    if (record.status !== "aborted" || record.pendingInputs.length === 0) return record;
    if (intent) {
      const abortedIds = new Set(record.pendingInputs.map((input) => input.turnId));
      if (
        intent.sessionId !== record.privateSessionId ||
        intent.profile !== "SubagentSession" ||
        intent.workingDirectory !== record.workingDirectory ||
        (record.privateSessionDirectory !== undefined &&
          intent.sessionDirectory !== record.privateSessionDirectory) ||
        intent.inputs.some((input) => !abortedIds.has(input.turnId))
      )
        return yield* new SubagentError({
          operation: "recover",
          message: "The interrupted worker abort does not match its private runtime journal",
        });
      if (intent.inputs.length || intent.state === "active" || intent.state === "blocked")
        yield* (yield* RuntimeRecoveryStorage).update({
          ...Struct.omit(intent, ["issue"]),
          state: "stopped",
          inputs: [],
          canceledInputIds: [
            ...new Set([
              ...(intent.canceledInputIds ?? []),
              ...intent.inputs.map((input) => input.turnId),
            ]),
          ],
        });
    }

    const error = record.error ?? "Subagent aborted";
    const deliver =
      record.completionDisposition === "notifying" ||
      (record.completionDisposition === "pending" && record.notifyOnCompletion);
    if (deliver) {
      const families = yield* SessionFamilyStorage;
      const sessions = yield* CakeSessionRuntimes;
      yield* families.withNoticeDelivery(
        record.parentSessionId,
        "subagent.recover-abort",
        Effect.gen(function* () {
          if (yield* hasQuietReport(record)) return;
          // Older recovery could mark this intermediate checkpoint notifying and even
          // admit its report. Verify that receipt rather than duplicating it.
          if (record.completionDisposition === "notifying" && record.continuation !== "none") {
            const received = yield* Effect.scoped(
              Effect.gen(function* () {
                const parent = yield* sessions.acquire(parentOptions);
                if (!parent.inputReceipt)
                  return yield* new SubagentError({
                    operation: "recover",
                    message: "Cannot verify the interrupted abort's parent report receipt",
                  });
                return yield* parent.inputReceipt(record.completionId);
              }),
            );
            if (received) return;
          }
          const earlierAnswers = yield* readEarlierAnswers(record, "aborted", { parts: [] });
          if (needsNoNotice(record, { status: "aborted", earlierAnswers })) return;
          yield* families.deferReferenceNotice(
            completionReport(record, { status: "aborted", error, parts: [], earlierAnswers }),
          );
        }),
      );
    }

    const settled: SubagentRecord = {
      ...record,
      error,
      pendingInputs: [],
      completionDisposition:
        deliver || record.completionDisposition === "notified" ? "notified" : "waited",
    };
    yield* (yield* SubagentCoordinator).storage.update(settled);
    return settled;
  },
);

/** Restore handle metadata before continuations can refer to it. Settled handles hydrate on demand. */
export const initialize = Effect.fn("SubagentRecovery.initialize")(function* () {
  const coordinator = yield* SubagentCoordinator;
  const activated = yield* Deferred.make<void>();
  const recovery = yield* RuntimeRecoveryStorage;
  const availableLocations = yield* Effect.cached(locations());
  const context = yield* Effect.context<SubagentControlRequirements>();
  const run = Effect.runPromiseWith(context);
  const records = yield* coordinator.storage.list();
  const retiredParents = new Set((yield* (yield* SessionFamilyStorage).state()).pendingWithdrawals);
  for (const parent of retiredParents)
    for (const record of records)
      if (record.parentSessionId === parent) retiredParents.add(record.privateSessionId);
  for (const record of records) {
    const result = yield* Effect.result(
      Effect.gen(function* () {
        // A committed release wins over recovery records left by an interrupted close.
        if (yield* coordinator.storage.history.get(record.handleId)) {
          yield* (yield* CakeSessionRuntimes).forgetRecovery(record.privateSessionId);
          yield* coordinator.storage.remove(record.handleId);
          return;
        }
        if (retiredParents.has(record.parentSessionId)) {
          // A failed parent Resolve fenced these inputs before writing the worker
          // history. Preserve the saved checkpoint without starting a worker.
          const intent = yield* recovery.get(record.privateSessionId);
          const sessionDirectory =
            record.privateSessionDirectory ??
            (yield* (yield* SubagentEnvironment).location(record.workingDirectory))
              .sessionDirectory;
          const drafts = new Map(
            [
              ...record.pendingInputs,
              ...(intent?.inputs ?? []),
              ...(intent?.withdrawnInputs ?? []),
            ].map((input) => [input.turnId, input]),
          );
          const {
            handleId,
            privateSessionId,
            parentSessionId,
            parentWorkingDirectory,
            anchorPartId,
            workingDirectory,
            projectPath,
            task,
            title,
            status,
            resolvedModel,
            fastMode,
            error,
            failurePhase,
          } = record;
          yield* coordinator.storage.history.update({
            handleId,
            privateSessionId,
            parentSessionId,
            parentWorkingDirectory,
            anchorPartId,
            workingDirectory,
            sessionDirectory,
            task,
            resolvedModel,
            fastMode,
            status: status === "queued" || status === "running" ? "aborted" : status,
            ...(projectPath === undefined ? null : { projectPath }),
            ...(title === undefined ? null : { title }),
            ...(error === undefined ? null : { error }),
            ...(failurePhase === undefined ? null : { failurePhase }),
            ...(drafts.size ? { withdrawnInputs: [...drafts.values()] } : null),
            ...(record.lookup ? { fromMemory: true as const } : null),
            ...(record.widgetBuild ? { builtWidget: true as const } : null),
          });
          yield* (yield* CakeSessionRuntimes).forgetRecovery(record.privateSessionId);
          yield* coordinator.storage.remove(record.handleId);
          return;
        }
        const options =
          record.parentProfile === "CakeChatSession"
            ? yield* Effect.gen(function* () {
                const configuration = yield* CakeChatConfiguration;
                // Rebuild the same scoped target that opening the chat would acquire.
                const location = yield* chatLocations.resolve(
                  configuration.location,
                  record.parentSessionId,
                );
                return yield* chatOptions({
                  configuration: { ...configuration, location },
                  target: { sessionId: record.parentSessionId },
                  newSession: false,
                });
              })
            : yield* Effect.gen(function* () {
                const location = (yield* availableLocations).find(
                  (item) =>
                    item.workingDirectory === record.parentWorkingDirectory &&
                    item.sessionDirectory === record.parentSessionDirectory,
                );
                if (!location)
                  return yield* new SubagentError({
                    operation: "recover",
                    message: "The private worker's parent Working Directory is unavailable",
                  });
                return yield* projectOptions({
                  location,
                  sessionId: record.parentSessionId,
                  newSession: false,
                });
              });
        const parent = makeSubagentParent(
          options,
          record.parentSessionId,
          record.parentWorkingDirectory,
          (effect, signal) => run(effect, { signal }),
        );
        if (record.widgetBuild) {
          // Its private session never goes on by itself, so nothing of it is left to recover.
          yield* (yield* CakeSessionRuntimes).forgetRecovery(record.privateSessionId);
          yield* restore(record, parent, false, Deferred.await(activated));
          return;
        }
        const intent = yield* recovery.get(record.privateSessionId);
        const reconciled = yield* reconcileInterruptedAbort(
          // The runtime took the task, also if the process ended before the worker recorded that.
          intent ? Struct.omit(record, ["unstartedTask"]) : record,
          intent,
          options,
        );
        yield* restore(
          yield* keepFinishedAnswers(reconciled, recoverWorkerIntent(reconciled, intent)),
          parent,
          intent?.transcriptPersisted === true ||
            (record.status !== "queued" && record.status !== "running"),
          Deferred.await(activated),
        );
      }),
    );
    if (result._tag === "Failure") {
      // Retain the record for a future retry after the unavailable dependency is restored.
      yield* Effect.logWarning(
        "Private worker restart recovery needs attention",
        record.handleId,
        result.failure,
      );
    }
  }
  return Deferred.succeed(activated, undefined).pipe(Effect.asVoid);
});
