import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Context, Effect, Exit, Fiber, FiberMap, Layer, Option, Semaphore } from "effect";
import type { MessageDelivery } from "../../contracts/conversations/conversation-data";

/** The sender's own ID for a message, and where it goes. Never its text. */
export interface MessageIdentity {
  readonly id: string;
  readonly operation: string;
  readonly sessionId: string;
}

/**
 * Remembers which messages Cake has taken in, by the sender's ID. A sender that lost the answer
 * sends the message again under the same ID and gets the first answer instead of a second turn.
 */
export class DeliveredMessages extends Context.Service<
  DeliveredMessages,
  {
    /**
     * Delivers a message once. It keeps going if its sender disconnects. A failed delivery is not
     * remembered, so the same ID can be tried again. Only the turn ID is recorded; `repeated`
     * answers a later copy from it.
     */
    readonly once: <A, E, R, R2>(
      message: MessageIdentity,
      options: {
        readonly withdrawn: () => E;
        readonly turnId: (result: A) => string;
        readonly repeated: (turnId: string) => Effect.Effect<A, E, R2>;
      },
      deliver: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R | R2>;
    /** Waits for a delivery that is still running, then says how it ended. */
    readonly check: (id: string) => Effect.Effect<MessageDelivery>;
    /** Stops a delivery that is still running. `check` may still find that it got through. */
    readonly stop: (id: string) => Effect.Effect<void>;
    /** Refuses this ID from now on, unless the message was already delivered. */
    readonly withdraw: (message: MessageIdentity) => Effect.Effect<MessageDelivery>;
    /**
     * Takes back a delivered message. `remove` says whether its chat still had it waiting. Every
     * cancel of the message gets the same answer, and a copy that arrives later is refused. Like a
     * delivery, it keeps going if its sender disconnects.
     */
    readonly retract: <E, R>(
      message: MessageIdentity,
      remove: Effect.Effect<boolean, E, R>,
    ) => Effect.Effect<MessageDelivery, E, R>;
  }
>()("cake/services/storage/DeliveredMessages") {}

/** Longer than a phone keeps a waiting message in an open tab. */
const RETENTION_DAYS = 60;

const open = async (stateDirectory: string) => {
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  return new DatabaseSync(join(stateDirectory, "delivered-messages.sqlite"));
};

export const makeDeliveredMessagesLive = (stateDirectory: string) =>
  makeDeliveredMessagesLayer(() => open(stateDirectory));

export const makeDeliveredMessagesLayer = (openDatabase: () => Promise<DatabaseSync>) =>
  Layer.effect(
    DeliveredMessages,
    Effect.gen(function* () {
      const db = yield* Effect.acquireRelease(
        Effect.tryPromise(openDatabase).pipe(
          // Repeats are then recognised until Cake restarts.
          Effect.catch((cause) =>
            Effect.logError("Delivered messages cannot be saved", cause).pipe(
              Effect.as(new DatabaseSync(":memory:")),
            ),
          ),
        ),
        (database) => Effect.sync(() => database.close()),
      );
      db.exec(`CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, operation TEXT NOT NULL,
        at INTEGER NOT NULL, turn_id TEXT
      );
      CREATE INDEX IF NOT EXISTS messages_at ON messages(at);`);
      db.prepare("DELETE FROM messages WHERE at < ?").run(
        Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000,
      );
      const select = db.prepare("SELECT turn_id FROM messages WHERE id = ?");
      const insert = db.prepare("INSERT OR IGNORE INTO messages VALUES (?, ?, ?, ?, ?)");
      const replace = db.prepare("INSERT OR REPLACE INTO messages VALUES (?, ?, ?, ?, ?)");
      /** Null marks a message its sender took back. */
      const recorded = (id: string): string | null | undefined => {
        const row = select.get(id);
        return row && (row.turn_id === null ? null : String(row.turn_id));
      };
      const save = ({ id, sessionId, operation }: MessageIdentity, turnId: string | null) =>
        insert.run(id, sessionId, operation, Date.now(), turnId);
      const running = yield* FiberMap.make<string, unknown, unknown>();
      const stopped = new Set<string>();
      const retracting = new Set<string>();
      // Looking an ID up and starting its delivery is one step, so it can never start twice.
      const admission = yield* Semaphore.make(1);
      /** Runs `decide` once no delivery of this message is running. */
      const whenSettled = Effect.fnUntraced(function* <A, E, R>(
        id: string,
        decide: Effect.Effect<A, E, R>,
      ) {
        for (;;) {
          const step = yield* admission.withPermit(
            Effect.gen(function* () {
              const fiber = yield* FiberMap.get(running, id);
              return Option.isSome(fiber)
                ? { _tag: "Running" as const, fiber: fiber.value }
                : { _tag: "Decided" as const, value: yield* decide };
            }),
          );
          if (step._tag === "Decided") return step.value;
          yield* Fiber.await(step.fiber);
        }
      });

      const once = Effect.fn("DeliveredMessages.once")(function* <A, E, R, R2>(
        message: MessageIdentity,
        options: {
          readonly withdrawn: () => E;
          readonly turnId: (result: A) => string;
          readonly repeated: (turnId: string) => Effect.Effect<A, E, R2>;
        },
        deliver: Effect.Effect<A, E, R>,
      ) {
        const outcome = yield* whenSettled(
          message.id,
          Effect.gen(function* () {
            const known = recorded(message.id);
            if (known !== undefined) return { _tag: "Repeated" as const, known };
            const delivery = deliver.pipe(
              Effect.tap((result) => Effect.sync(() => save(message, options.turnId(result)))),
            );
            return {
              _tag: "Started" as const,
              fiber: yield* FiberMap.run(running, message.id, delivery),
            };
          }),
        );
        if (outcome._tag === "Started") {
          const exit = yield* Fiber.await(outcome.fiber);
          return yield* Exit.hasInterrupts(exit) && stopped.has(message.id)
            ? Effect.fail(options.withdrawn())
            : exit;
        }
        yield* Effect.logInfo("Repeated message recognised", {
          messageId: message.id,
          sessionId: message.sessionId,
          operation: message.operation,
          first: outcome.known === null ? "withdrawn" : "delivered",
        });
        if (outcome.known === null) return yield* Effect.fail(options.withdrawn());
        return yield* options.repeated(outcome.known);
      });

      const status = (id: string): MessageDelivery => {
        const known = recorded(id);
        return known === undefined ? "unknown" : known === null ? "withdrawn" : "delivered";
      };
      const check = Effect.fn("DeliveredMessages.check")((id: string) =>
        whenSettled(
          id,
          Effect.sync(() => status(id)),
        ),
      );
      const stop = Effect.fn("DeliveredMessages.stop")(function* (id: string) {
        // A delivery that is just starting is registered once it has the permit.
        const started = yield* admission.withPermit(FiberMap.has(running, id));
        if (!started || retracting.has(id)) return;
        stopped.add(id);
        yield* FiberMap.remove(running, id);
      });
      const withdraw = Effect.fn("DeliveredMessages.withdraw")((message: MessageIdentity) =>
        whenSettled(
          message.id,
          Effect.sync(() => {
            save(message, null);
            return status(message.id);
          }),
        ),
      );

      const retract = Effect.fn("DeliveredMessages.retract")(function* <E, R>(
        message: MessageIdentity,
        remove: Effect.Effect<boolean, E, R>,
      ) {
        const { id, sessionId, operation } = message;
        const fiber = yield* whenSettled(
          id,
          Effect.suspend(() => {
            if (recorded(id) === null) return Effect.succeed(undefined);
            retracting.add(id);
            return FiberMap.run(
              running,
              id,
              remove.pipe(
                Effect.tap((removed) =>
                  Effect.sync(() => {
                    if (removed) replace.run(id, sessionId, operation, Date.now(), null);
                  }),
                ),
                Effect.ensuring(Effect.sync(() => retracting.delete(id))),
              ),
            );
          }),
        );
        if (!fiber) return "withdrawn" as const;
        return (yield* Fiber.join(fiber)) ? ("withdrawn" as const) : ("delivered" as const);
      });

      return DeliveredMessages.of({ once, check, stop, withdraw, retract });
    }),
  );
