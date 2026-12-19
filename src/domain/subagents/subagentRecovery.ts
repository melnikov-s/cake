import { Deferred, Effect } from "effect";
import { SubagentCoordinator } from "../../services/subagents/SubagentCoordinator";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import type { SubagentRecord } from "../../services/storage/SubagentStorage";
import {
  RuntimeRecoveryStorage,
  type RuntimeRecoveryRecord,
} from "../../services/storage/RuntimeRecoveryStorage";
import { CakeChatConfiguration } from "../../services/pi-durable/CakeChatConfiguration";
import { cakeChatControlTools } from "../../contracts/application/window-control-definitions";
import { locations } from "../project-sessions/projectSessionLocations";
import { acquireOptions as projectOptions } from "../project-sessions/projectSessionRuntime";
import { acquireOptions as chatOptions } from "../cake-chats/cakeChatRuntime";
import * as chatLocations from "../cake-chats/cakeChatLocations";
import { makeSubagentParent, type SubagentControlRequirements } from "./subagentControl";
import { restore } from "./subagents";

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
      completionDisposition: "waited",
    };
  }
  return { ...record, pendingInputs };
}

/** Restore handle metadata before continuations can refer to it. Settled handles hydrate on demand. */
export const initialize = Effect.fn("SubagentRecovery.initialize")(function* () {
  const coordinator = yield* SubagentCoordinator;
  const activated = yield* Deferred.make<void>();
  const recovery = yield* RuntimeRecoveryStorage;
  const availableLocations = yield* Effect.cached(locations());
  const context = yield* Effect.context<SubagentControlRequirements>();
  const run = Effect.runPromiseWith(context);
  for (const record of yield* coordinator.storage.list()) {
    const result = yield* Effect.result(
      Effect.gen(function* () {
        // A committed release wins over recovery records left by an interrupted close.
        if (yield* coordinator.storage.history.get(record.handleId)) {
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
                  target: { sessionId: record.parentSessionId, tools: cakeChatControlTools() },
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
                  return yield* Effect.fail(
                    new Error("The private worker's parent Working Directory is unavailable"),
                  );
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
        const intent = yield* recovery.get(record.privateSessionId);
        yield* restore(
          recoverWorkerIntent(record, intent),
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
