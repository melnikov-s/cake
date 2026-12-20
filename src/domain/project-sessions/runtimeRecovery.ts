import { Effect, Option } from "effect";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { startupDiagnostics } from "../../services/diagnostics/startup-diagnostics";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { RuntimeRecoveryStorage } from "../../services/storage/RuntimeRecoveryStorage";
import { acquireTarget } from "./projectSessionOperations";
import { locations } from "./projectSessionLocations";
import * as cakeChatTargets from "../cake-chats/cakeChatTargets";

/** Reconcile unfinished intents, including earlier failed recovery; observing a chat is not admission. */
export const initialize = Effect.fn("RuntimeRecovery.initialize")(function* () {
  const storage = yield* RuntimeRecoveryStorage;
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  const pending = new Set((yield* (yield* SessionFamilyStorage).state()).pendingWithdrawals);
  const availableLocations = yield* Effect.cached(locations());
  for (const record of yield* storage.list()) {
    // Resolve was interrupted between member writes. Only another explicit Resolve
    // may reconcile these journals; a blocked record would otherwise run unpaused.
    if (pending.has(record.sessionId)) continue;
    // Private workers and automations are restored by their owning workflow.
    if (record.profile === "SubagentSession" || record.profile === "AutomationSession") continue;
    if (!["active", "blocked", "stopped"].includes(record.state) || record.inputs.length === 0)
      continue;
    // Durable owns stopped coordinator queues and does not need a new admission.
    if (record.profile === "CakeChatSession" && record.state === "stopped") continue;
    // Without durable evidence, a previously rejected admission needs a user
    // decision. Only fresh active intents can recover before the first write.
    if (record.state === "blocked" && !record.transcriptPersisted) continue;
    const recovered = yield* Effect.result(
      Effect.scoped(
        Effect.gen(function* () {
          // Permanent chat recovery belongs to Durable, not the selectable-session binding table.
          if (record.profile === "CakeChatSession") {
            const handle = yield* cakeChatTargets.acquireAvailable(record.sessionId);
            yield* handle.recover(record.inputs);
            return;
          }
          // The journal represents Pi handoffs only. Never submit a historical intent
          // to another queue owner. Named integrations reconnect on explicit open.
          if (Option.isSome(bindings)) {
            const binding = yield* bindings.value.get(record.sessionId);
            if (binding && (binding.deleted || binding.integration !== "pi")) return;
          }
          const location = (yield* availableLocations).find(
            (item) =>
              item.workingDirectory === record.workingDirectory &&
              item.sessionDirectory === record.sessionDirectory,
          );
          if (!location)
            return yield* Effect.fail(
              new Error(
                "The interrupted session's Working Directory is unavailable. Restore it before continuing.",
              ),
            );
          const sessions = yield* CakeSessionRuntimes;
          const persisted = yield* startupDiagnostics.measure(
            "runtime-recovery-transcript-check",
            sessions.hasTranscript({
              workingDirectory: record.workingDirectory,
              sessionDirectory: record.sessionDirectory,
              sessionId: record.sessionId,
            }),
          );
          if (!persisted && record.transcriptPersisted)
            return yield* Effect.fail(
              new Error(
                "The saved Pi transcript is missing. Restore it before continuing; the original task will not be replayed.",
              ),
            );
          const handle = yield* startupDiagnostics.measure(
            "runtime-recovery-acquire",
            acquireTarget(location, record.sessionId, !persisted),
          );
          yield* startupDiagnostics.measure(
            "runtime-recovery-replay",
            handle.recover(record.inputs, record.state === "stopped"),
          );
        }),
      ),
    );
    if (recovered._tag === "Failure") {
      yield* storage.update({
        ...record,
        state: record.state === "stopped" ? "stopped" : "blocked",
        issue: String(recovered.failure),
      });
      yield* Effect.logWarning(
        "Session restart recovery needs attention",
        record.sessionId,
        recovered.failure,
      );
    }
  }
});
