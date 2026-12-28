import { Clock, Effect, Stream } from "effect";
import { CakeChatError } from "../../contracts/cake-chats/cake-chat-data";
import type { EphemeralInstructionControl } from "../../contracts/cake-chats/ephemeral-instruction-operations";
import {
  isActiveInstruction,
  type EphemeralInstructionChange,
} from "../../contracts/cake-chats/ephemeral-instructions";
import { ChatMemoryStorage, type ChatScope } from "../../services/storage/ChatMemoryStorage";
import { chatStorage } from "./chatForks";
import { chatScope } from "./chatTranscript";
import { withClosed, withEnd, type Items } from "./ephemeralInstructionItems";

/** The longest that one timer waits. Node ends a much longer one at once. */
const longestWait = 24 * 60 * 60_000;

/** What is active in a chat, now and after each change or end time. */
export const observe = Effect.fn("EphemeralInstructions.observe")(function* (sessionId: string) {
  const scope = chatScope(sessionId);
  const failed = (message: string) => new CakeChatError({ operation: "ephemeral", message });
  if (!scope) return yield* failed("Only a permanent chat has these");
  const memory = yield* chatStorage(scope.chatId).pipe(
    Effect.flatMap((storage) => Effect.provideContext(ChatMemoryStorage, storage)),
    Effect.mapError(({ message }) => failed(message)),
  );
  const current: Stream.Stream<Items, CakeChatError> = Stream.unwrap(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const items = (yield* memory.ephemeralInstructions(scope)).filter((item) =>
        isActiveInstruction(item, now),
      );
      const end = Math.min(...items.map(({ endsAt }) => endsAt ?? Infinity));
      return end === Infinity
        ? Stream.succeed(items)
        : Stream.concat(
            Stream.succeed(items),
            Stream.unwrap(Effect.as(Effect.sleep(Math.min(end - now, longestWait)), current)),
          );
    }).pipe(Effect.mapError(({ message }) => failed(message))),
  );
  return memory.changes(scope.chatId).pipe(
    Stream.switchMap(() => current),
    Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)),
  );
});

/** What the user does with them. */
export const change = Effect.fn("EphemeralInstructions.change")(
  function* (sessionId: string, wanted: EphemeralInstructionChange) {
    const scope = chatScope(sessionId);
    if (!scope) return yield* Effect.fail(new Error("Only a permanent chat has these"));
    const now = yield* Clock.currentTimeMillis;
    yield* Effect.flatMap(ChatMemoryStorage, (memory) =>
      memory.changeEphemeralInstructions(scope, (items) => {
        switch (wanted._tag) {
          case "Add":
            return [
              ...items,
              {
                id: crypto.randomUUID(),
                kind: "instruction",
                text: wanted.text,
                addedBy: "user",
                addedAt: now,
              },
            ];
          case "SetEnd":
            return withEnd(items, wanted.id, wanted.endsAt, now);
          case "Close":
            // It can have ended just before the click.
            return items.some(
              ({ id, ...item }) => id === wanted.id && isActiveInstruction(item, now),
            )
              ? withClosed(items, wanted.id, "user", now)
              : items;
        }
      }),
    ).pipe(Effect.provideContext(yield* chatStorage(scope.chatId)));
  },
  Effect.mapError(
    ({ message }) => new CakeChatError({ operation: "changeEphemeralInstructions", message }),
  ),
);

/** The same for the agent of one chat or side chat. */
export function makeEphemeralInstructionControl(
  scope: ChatScope,
  run: <A, E>(
    effect: Effect.Effect<A, E, ChatMemoryStorage>,
    options: { readonly signal: AbortSignal },
  ) => Promise<A>,
): EphemeralInstructionControl {
  const update = (next: (items: Items, now: number) => Items) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const memory = yield* ChatMemoryStorage;
      return yield* memory.changeEphemeralInstructions(scope, (items) => next(items, now));
    });
  return {
    list: (signal) =>
      run(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const items = yield* (yield* ChatMemoryStorage).ephemeralInstructions(scope);
          return items.filter((item) => isActiveInstruction(item, now));
        }),
        { signal },
      ),
    add: ({ text, endsAt }, signal) =>
      run(
        Effect.gen(function* () {
          const id = crypto.randomUUID();
          // The call has the text, so the agent has it already.
          const source = (yield* (yield* ChatMemoryStorage).sources(scope)).at(-1);
          yield* update((items, now) => {
            const added: Items = [
              ...items,
              {
                id,
                kind: "instruction",
                text,
                addedBy: "agent",
                addedAt: now,
                ...(source ? { sourceSessionId: source.sessionId } : null),
              },
            ];
            return endsAt === undefined ? added : withEnd(added, id, endsAt, now);
          });
          return id;
        }),
        { signal },
      ),
    setEnd: async ({ id, endsAt }, signal) =>
      void (await run(
        update((items, now) => withEnd(items, id, endsAt, now)),
        { signal },
      )),
    remove: async (id, signal) =>
      void (await run(
        update((items, now) => withClosed(items, id, "agent", now)),
        { signal },
      )),
  };
}
