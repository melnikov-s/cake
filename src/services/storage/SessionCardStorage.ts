import { Context, Effect, Layer, Path, Schema, Semaphore } from "effect";
import { SessionCard } from "../../contracts/conversations/session-card";
import { makeRecoveryRecordFiles } from "./internal/recoveryRecordFiles";

/** One session whose integration owns the transcript. Pi keeps its own cards in Pi history. */
export const SessionCardRecord = Schema.Struct({
  sessionId: Schema.NonEmptyString,
  cards: Schema.Array(SessionCard),
});
export interface SessionCardRecord extends Schema.Schema.Type<typeof SessionCardRecord> {}

export class SessionCardError extends Schema.TaggedError<SessionCardError>()("SessionCardError", {
  operation: Schema.String,
  message: Schema.String,
}) {}

export class SessionCardStorage extends Context.Service<
  SessionCardStorage,
  {
    readonly get: (sessionId: string) => Effect.Effect<readonly SessionCard[], SessionCardError>;
    readonly list: () => Effect.Effect<readonly SessionCardRecord[], SessionCardError>;
    /** Adds cards, replacing any already recorded for the same tool call. */
    readonly put: (
      sessionId: string,
      cards: readonly SessionCard[],
    ) => Effect.Effect<void, SessionCardError>;
    /** For a deleted session only. A damaged record goes with it. */
    readonly remove: (sessionId: string) => Effect.Effect<void, SessionCardError>;
  }
>()("cake/services/storage/SessionCardStorage") {}

const document = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), data: SessionCardRecord }),
);

export const makeSessionCardStorageLive = (stateDirectory: string) =>
  Layer.effect(
    SessionCardStorage,
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const records = yield* makeRecoveryRecordFiles({
        directory: path.join(stateDirectory, "session-cards"),
        idOf: (record: SessionCardRecord) => record.sessionId,
        decode: (content) =>
          Schema.decodeUnknownEffect(document)(content).pipe(Effect.map(({ data }) => data)),
        encode: (data) => Schema.encodeEffect(document)({ version: 1, data }),
        onError: (operation, file, cause) =>
          new SessionCardError({
            operation,
            message: `Cannot ${operation} session cards at ${file}: ${String(cause)}`,
          }),
      });
      const writes = yield* Semaphore.make(1);
      const get = Effect.fn("SessionCardStorage.get")(function* (sessionId: string) {
        return (yield* records.get(sessionId))?.cards ?? [];
      });
      return SessionCardStorage.of({
        get,
        list: records.list,
        put: Effect.fn("SessionCardStorage.put")(function* (sessionId, cards) {
          if (!cards.length) return;
          const replaced = new Set(cards.map((card) => card.callId));
          yield* records.update({
            sessionId,
            cards: [
              ...(yield* get(sessionId)).filter((card) => !replaced.has(card.callId)),
              ...cards,
            ],
          });
        }, writes.withPermit),
        remove: (sessionId) => writes.withPermit(records.discard(sessionId)),
      });
    }),
  );
