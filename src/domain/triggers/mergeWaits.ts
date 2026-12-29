import { Effect, Option } from "effect";
import type { ScheduledMessage } from "../../contracts/scheduled-messages/scheduled-message-data";
import type { SessionMergeWait } from "../../contracts/worktrees/worktree-operation-data";
import { ScheduledMessages } from "../../services/scheduled-messages/ScheduledMessages";

/** The messages that wake a session once another one's work merges, until they are read. */
const mergeWakes = (messages: readonly ScheduledMessage[]) =>
  messages.flatMap((message) =>
    message.trigger?.condition._tag === "SessionMerged" &&
    // Without a text it wakes nobody.
    message.text !== undefined &&
    !message.cancelRequested &&
    !message.attempt?.read
      ? [{ message, waitsFor: message.trigger.condition.session }]
      : [],
  );

/** What each session waits for. Once that happened, its message only has to arrive. */
export const mergeWaits = (messages: readonly ScheduledMessage[]): readonly SessionMergeWait[] =>
  mergeWakes(messages).flatMap(({ message: { targetSessionId, sendAt }, waitsFor }) =>
    sendAt === undefined ? [{ sessionId: targetSessionId, waitsFor }] : [],
  );

/** Sessions with a turn to come that belongs to the task they have now. */
export const sessionsToWake = Effect.fn("MergeWaits.sessionsToWake")(function* () {
  const messages = yield* Effect.serviceOption(ScheduledMessages);
  const wakes = Option.isSome(messages) ? mergeWakes(messages.value.snapshot().messages) : [];
  return new Set(wakes.map(({ message }) => message.targetSessionId));
});

/** What a session waits for now, for whoever asks about it. */
export const currentMergeWaits = Effect.fn("MergeWaits.current")(function* () {
  const messages = yield* Effect.serviceOption(ScheduledMessages);
  const waits = Option.isSome(messages) ? mergeWaits(messages.value.snapshot().messages) : [];
  return new Map(waits.map(({ sessionId, waitsFor }) => [sessionId, waitsFor]));
});

/** Whether `wait` would close a circle, in which every session waits for good. */
export function waitsForItself(wait: SessionMergeWait, waits: readonly SessionMergeWait[]) {
  const reached = new Set([wait.waitsFor.sessionId]);
  for (const id of reached)
    for (const { sessionId, waitsFor } of waits)
      if (sessionId === id) reached.add(waitsFor.sessionId);
  return reached.has(wait.sessionId);
}
