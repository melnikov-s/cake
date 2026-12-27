import { Effect, Option } from "effect";
import { AutomationRecords } from "../../services/automations/AutomationRecords";
import { ScheduledMessages } from "../../services/scheduled-messages/ScheduledMessages";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { closesLoop, wakeLinks } from "../triggers/loops";
import { watchedSessions } from "../triggers/sessionFacts";
import { automationError } from "./automationDefinitions";

/** The run that started this session, itself or through sessions that it started. */
const runBehind = Effect.fn("Automations.runBehind")(function* (
  sessionId: string,
  runs: ReadonlyMap<string, { readonly id: string }>,
) {
  const families = yield* Effect.serviceOption(SessionFamilyStorage);
  if (!runs.size || Option.isNone(families)) return undefined;
  const parents = new Map(
    ((yield* families.value.state()).sessionParents ?? []).map((item) => [
      item.sessionId,
      item.parentSessionId,
    ]),
  );
  const seen = new Set<string>();
  for (let id: string | undefined = sessionId; id !== undefined && !seen.has(id);) {
    const run = runs.get(id);
    if (run) return run.id;
    seen.add(id);
    id = parents.get(id);
  }
  return undefined;
});

/**
 * Refuses a message from an automation's work that would set the same automation off again, and
 * remembers every other one, because the next message can close the loop.
 */
export const admitMessage = Effect.fn("Automations.admitMessage")(function* (
  senderSessionId: string,
  targetSessionId: string,
) {
  const records = yield* Effect.serviceOption(AutomationRecords);
  if (Option.isNone(records)) return;
  const runId = yield* runBehind(
    senderSessionId,
    new Map(records.value.snapshot().runs.map((run) => [run.sessionId, run])),
  );
  if (runId === undefined) return;
  const messages = yield* Effect.serviceOption(ScheduledMessages);
  const waiting = Option.isSome(messages) ? messages.value.snapshot().messages : [];
  yield* records.value.transact((ledger) =>
    Effect.gen(function* () {
      const run = ledger.runs.find(({ id }) => id === runId);
      const automation = ledger.automations.find(({ id }) => id === run?.automationId);
      if (!run || !automation) return { ledger, result: undefined };
      const { trigger } = automation.definition;
      if (
        automation.state._tag === "active" &&
        trigger._tag === "Condition" &&
        closesLoop(
          {
            after: watchedSessions(trigger.condition).map(({ sessionId }) => sessionId),
            wakes: [targetSessionId],
          },
          wakeLinks(waiting, ledger),
        )
      )
        return yield* automationError(
          "message",
          `The automation “${automation.definition.name}” started this work and waits for that chat, so the message would keep setting it off`,
          "invalid-state",
        );
      const woke = run.woke ?? [];
      if (woke.includes(targetSessionId)) return { ledger, result: undefined };
      return {
        ledger: {
          ...ledger,
          runs: ledger.runs.map((item) =>
            item.id === runId ? { ...item, woke: [...woke, targetSessionId] } : item,
          ),
        },
        result: undefined,
      };
    }),
  );
});
