import { Context, Deferred, Effect, Layer, Scope } from "effect";

/** Which permanent chats had their old dialogue imported by this process, or are having it. */
export class DurableChatImports extends Context.Service<
  DurableChatImports,
  {
    /** Runs the first import given for a chat, and waits until that one has ended. */
    readonly once: <R>(
      chatId: string,
      importChat: Effect.Effect<void, never, R>,
    ) => Effect.Effect<void, never, R>;
  }
>()("cake/services/cake-chats/DurableChatImports") {
  static readonly layer = Layer.effect(
    DurableChatImports,
    Effect.gen(function* () {
      const lifetime = yield* Scope.Scope;
      const imports = new Map<string, Deferred.Deferred<void>>();
      return DurableChatImports.of({
        once: Effect.fn("DurableChatImports.once")((chatId, importChat) =>
          Effect.uninterruptibleMask((restore) =>
            Effect.suspend(() => {
              const known = imports.get(chatId);
              if (known) return restore(Deferred.await(known));
              const ended = Deferred.makeUnsafe<void>();
              imports.set(chatId, ended);
              // Others may be waiting too, so the import outlives whoever asked first.
              return importChat.pipe(
                Effect.ensuring(Deferred.succeed(ended, undefined)),
                Effect.forkIn(lifetime),
                Effect.andThen(restore(Deferred.await(ended))),
              );
            }),
          ),
        ),
      });
    }),
  );
}
