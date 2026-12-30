import { Effect, Option, Schema, Struct } from "effect";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { startupDiagnostics } from "../../services/diagnostics/startup-diagnostics";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { RuntimeRecoveryStorage } from "../../services/storage/RuntimeRecoveryStorage";
import { acquireTarget } from "./projectSessionOperations";
import { locations } from "./projectSessionLocations";
import { isResolved } from "./projectSessionResolution";
import * as cakeChatTargets from "../cake-chats/cakeChatTargets";

/** Something the session needs is gone. It can go on once the user restores that. */
class RecoveryBlocked extends Schema.TaggedError<RecoveryBlocked>()("RecoveryBlocked", {
  missing: Schema.Literals(["working-directory", "transcript"]),
  message: Schema.String,
}) {}

/** Reconcile unfinished intents, including earlier failed recovery; observing a chat is not admission. */
export const initialize = Effect.fn("RuntimeRecovery.initialize")(function* () {
  const storage = yield* RuntimeRecoveryStorage;
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  const pending = new Set((yield* (yield* SessionFamilyStorage).state()).pendingWithdrawals);
  const availableLocations = yield* Effect.cached(locations());
  const findLocation = (target: { workingDirectory: string; sessionDirectory: string }) =>
    availableLocations.pipe(
      Effect.map((items) =>
        items.find(
          (item) =>
            item.workingDirectory === target.workingDirectory &&
            item.sessionDirectory === target.sessionDirectory,
        ),
      ),
    );
  /** Custom-integration sessions already reopened from their journal. */
  const reconnected = new Set<string>();
  for (const record of yield* storage.list()) {
    // Resolve was interrupted between member writes. Only another explicit Resolve
    // may reconcile these journals; a blocked record would otherwise run unpaused.
    if (pending.has(record.sessionId)) continue;
    // Private workers and automations are restored by their owning workflow.
    if (record.profile === "SubagentSession" || record.profile === "AutomationSession") continue;
    // The chat that runs on it recovers these inputs from its own record.
    if (record.profile === "ChatSourceSession") continue;
    // Opening a session that lost its background work is enough: it then says so.
    if (
      record.background !== "running" &&
      (!["active", "blocked", "stopped"].includes(record.state) || record.inputs.length === 0)
    )
      continue;
    // Left by the old engine of permanent chats, which kept a stopped chat's queue itself.
    if (
      record.profile === "CakeChatSession" &&
      record.state === "stopped" &&
      record.integration === undefined
    )
      continue;
    // Without durable evidence, a previously rejected admission needs a user
    // decision. Only fresh active intents can recover before the first write.
    if (record.state === "blocked" && !record.transcriptPersisted) continue;
    const identity = { sessionId: record.sessionId, integration: record.integration ?? "pi" };
    yield* Effect.logInfo("Session recovery started", {
      ...identity,
      status: record.state,
      pending: record.inputs.length,
    });
    const recovered = yield* Effect.result(
      Effect.scoped(
        Effect.gen(function* () {
          // A permanent chat is not in the selectable-session binding table.
          if (record.profile === "CakeChatSession") {
            const handle = yield* cakeChatTargets.acquireAvailable(record.sessionId);
            yield* handle.recover(record.inputs, record.state === "stopped");
            return yield* Effect.logInfo("Session recovery finished", identity);
          }
          // A resolved session is over. An older Cake kept its open inputs; withdraw them, as
          // Resolve does now, so that a restored session does not replay them either.
          if (yield* isResolved(record.sessionId)) {
            yield* storage.update({
              ...Struct.omit(record, ["issue", "background"]),
              state: "stopped",
              inputs: [],
              withdrawnInputs: [...(record.withdrawnInputs ?? []), ...record.inputs],
            });
            return yield* Effect.logInfo("Session recovery skipped", {
              ...identity,
              reason: "resolved",
            });
          }
          const binding = Option.isSome(bindings)
            ? yield* bindings.value.get(record.sessionId)
            : undefined;
          if (binding?.deleted)
            return yield* Effect.logInfo("Session recovery skipped", {
              ...identity,
              reason: "deleted",
            });
          // Never submit a historical intent to another queue owner.
          const owner = binding?.integration ?? "pi";
          if ((record.integration ?? "pi") !== owner)
            return yield* Effect.logWarning("Session recovery skipped", {
              sessionId: record.sessionId,
              reason: "owner-changed",
            });
          const location = yield* findLocation(record);
          if (!location)
            return yield* new RecoveryBlocked({
              missing: "working-directory",
              message:
                "The interrupted session's Working Directory is unavailable. Restore it before continuing.",
            });
          if (owner !== "pi") {
            // The integration owns its transcript; Cake does not need history to reconnect.
            // Reopening also reconciles saved receipts before the owner replays its inputs.
            reconnected.add(record.sessionId);
            const handle = yield* startupDiagnostics.measure(
              "runtime-recovery-acquire",
              acquireTarget(location, record.sessionId, false),
            );
            yield* startupDiagnostics.measure(
              "runtime-recovery-replay",
              handle.recover(record.inputs, record.state === "stopped"),
            );
            return yield* Effect.logInfo("Session recovery finished", identity);
          }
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
            return yield* new RecoveryBlocked({
              missing: "transcript",
              message:
                "The saved Pi transcript is missing. Restore it before continuing; the original task will not be replayed.",
            });
          const handle = yield* startupDiagnostics.measure(
            "runtime-recovery-acquire",
            acquireTarget(location, record.sessionId, !persisted),
          );
          yield* startupDiagnostics.measure(
            "runtime-recovery-replay",
            handle.recover(record.inputs, record.state === "stopped"),
          );
          yield* Effect.logInfo("Session recovery finished", identity);
        }),
      ),
    );
    if (recovered._tag === "Failure") {
      // An integration may settle reconnected turns before its replay fails.
      const latest = record.integration
        ? ((yield* storage.get(record.sessionId)) ?? record)
        : record;
      yield* storage.update({
        ...latest,
        state: record.state === "stopped" ? "stopped" : "blocked",
        issue:
          recovered.failure._tag === "RecoveryBlocked"
            ? `Error: ${recovered.failure.message}`
            : String(recovered.failure),
      });
      yield* Effect.logWarning(
        "Session restart recovery needs attention",
        {
          sessionId: record.sessionId,
          reason:
            recovered.failure._tag === "RecoveryBlocked" ? recovered.failure.missing : "failed",
        },
        recovered.failure,
      );
    }
  }
  if (Option.isNone(bindings)) return;
  // A custom integration without a replay journal still owes settlement for turns it
  // accepted. Reopening reconciles native receipts and keeps the owner until each settles.
  const rows = yield* Effect.result(bindings.value.list());
  if (rows._tag === "Failure")
    return yield* Effect.logWarning("Integration session reconnect skipped", rows.failure);
  for (const binding of rows.success) {
    const { sessionId } = binding;
    if (binding.deleted || binding.integration === "pi" || !binding.pendingTurns?.length) continue;
    if (reconnected.has(sessionId) || pending.has(sessionId)) continue;
    const reopened = yield* Effect.result(
      Effect.scoped(
        Effect.gen(function* () {
          if (yield* isResolved(sessionId)) return;
          // Private workers, automations and side chats live elsewhere; their owners restore them.
          const location = yield* findLocation(binding);
          if (location) yield* acquireTarget(location, sessionId, false);
        }),
      ),
    );
    if (reopened._tag === "Failure")
      yield* Effect.logWarning(
        "Integration session reconnect needs attention",
        { sessionId },
        reopened.failure,
      );
  }
});
