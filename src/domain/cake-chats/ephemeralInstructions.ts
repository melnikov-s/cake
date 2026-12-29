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
import { withClosed, withUntilCompaction, type Items } from "./ephemeralInstructionItems";

/** What is active in a chat, now and after each change. */
export const observe = Effect.fn("EphemeralInstructions.observe")(function* (sessionId: string) {
  const scope = chatScope(sessionId);
  const failed = (message: string) => new CakeChatError({ operation: "ephemeral", message });
  if (!scope) return yield* failed("Only a permanent chat has these");
  const memory = yield* chatStorage(scope.chatId).pipe(
    Effect.flatMap((storage) => Effect.provideContext(ChatMemoryStorage, storage)),
    Effect.mapError(({ message }) => failed(message)),
  );
  const current = memory.ephemeralInstructions(scope).pipe(
    Effect.map((items) => items.filter(isActiveInstruction)),
    Effect.mapError(({ message }) => failed(message)),
  );
  return memory.changes(scope.chatId).pipe(
    Stream.mapEffect(() => current),
    Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)),
  );
});

const changeFailed = (message: string) =>
  new CakeChatError({ operation: "changeEphemeralInstructions", message });

/** What the user does with them. */
export const change = Effect.fn("EphemeralInstructions.change")(
  function* (sessionId: string, wanted: EphemeralInstructionChange) {
    const scope = chatScope(sessionId);
    if (!scope) return yield* changeFailed("Only a permanent chat has these");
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
          case "SetUntilCompaction":
            return withUntilCompaction(items, wanted.id, wanted.untilCompaction);
          case "Close":
            // It can have left the list just before the click.
            return items.some((item) => item.id === wanted.id && isActiveInstruction(item))
              ? withClosed(items, wanted.id, "user")
              : items;
        }
      }),
    ).pipe(Effect.provideContext(yield* chatStorage(scope.chatId)));
  },
  Effect.mapError(({ message }) => changeFailed(message)),
);

/** The same for the agent of one chat or side chat. */
export function makeEphemeralInstructionControl(
  scope: ChatScope,
  run: <A, E>(
    effect: Effect.Effect<A, E, ChatMemoryStorage>,
    options: { readonly signal: AbortSignal },
  ) => Promise<A>,
): EphemeralInstructionControl {
  const update = (next: (items: Items) => Items) =>
    Effect.flatMap(ChatMemoryStorage, (memory) => memory.changeEphemeralInstructions(scope, next));
  return {
    list: (signal) =>
      run(
        Effect.flatMap(ChatMemoryStorage, (memory) => memory.ephemeralInstructions(scope)).pipe(
          Effect.map((items) => items.filter(isActiveInstruction)),
        ),
        { signal },
      ),
    add: ({ text, untilCompaction }, signal) =>
      run(
        Effect.gen(function* () {
          const id = crypto.randomUUID();
          const addedAt = yield* Clock.currentTimeMillis;
          // The call has the text, so the agent has it already.
          const source = (yield* (yield* ChatMemoryStorage).sources(scope)).at(-1);
          yield* update((items) => [
            ...items,
            {
              id,
              kind: "instruction",
              text,
              addedBy: "agent",
              addedAt,
              ...(untilCompaction ? { untilCompaction } : null),
              ...(source ? { sourceSessionId: source.sessionId } : null),
            },
          ]);
          return id;
        }),
        { signal },
      ),
    setUntilCompaction: async ({ id, untilCompaction }, signal) =>
      void (await run(
        update((items) => withUntilCompaction(items, id, untilCompaction)),
        { signal },
      )),
    remove: async (id, signal) =>
      void (await run(
        update((items) => withClosed(items, id, "agent")),
        { signal },
      )),
  };
}
