import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect";
import { PlanOutage } from "../../contracts/triggers/plan-limits";
import { atomicWriteFile } from "./internal/atomicFile";

export class PlanLimitStorageError extends Schema.TaggedError<PlanLimitStorageError>()(
  "PlanLimitStorageError",
  { operation: Schema.String, message: Schema.String },
) {}

export class PlanLimitStorage extends Context.Service<
  PlanLimitStorage,
  {
    readonly load: () => Effect.Effect<readonly PlanOutage[], PlanLimitStorageError>;
    readonly save: (plans: readonly PlanOutage[]) => Effect.Effect<void, PlanLimitStorageError>;
  }
>()("cake/services/storage/PlanLimitStorage") {}

const StoredDocument = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), data: Schema.Array(PlanOutage) }),
);
const failure = (operation: string) => (cause: unknown) =>
  new PlanLimitStorageError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  });

/** Kept across restarts: a reset can pass while Cake is closed. */
export const makePlanLimitStorageLive = (stateDirectory: string) =>
  Layer.effect(
    PlanLimitStorage,
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = path.join(stateDirectory, "plan-limits.json");
      return PlanLimitStorage.of({
        load: Effect.fn("PlanLimitStorage.load")(
          function* () {
            if (!(yield* files.exists(file))) return [];
            const document = yield* Schema.decodeUnknownEffect(StoredDocument)(
              yield* files.readFileString(file),
            );
            return document.data;
          },
          Effect.mapError(failure("load")),
        ),
        save: Effect.fn("PlanLimitStorage.save")(function* (plans) {
          const content = yield* Schema.encodeEffect(StoredDocument)({
            version: 1,
            data: plans,
          }).pipe(Effect.mapError(failure("encode")));
          yield* atomicWriteFile(files, path, file, `${content}\n`, (stage, cause) =>
            failure(stage)(cause),
          );
        }),
      });
    }),
  );
