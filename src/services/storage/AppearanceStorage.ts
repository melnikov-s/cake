import { createHash } from "node:crypto";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  Schema,
  Semaphore,
  SubscriptionRef,
} from "effect";
import type { Stream } from "effect";
import {
  Appearance,
  AppearanceChangeError,
  changeAppearance,
  emptyAppearance,
  type AppearanceChange,
  type CakeAppearance,
} from "../../contracts/application/appearance";
import type { TodoListLayout } from "../../contracts/application/application-data";
import { atomicWriteFile } from "./internal/atomicFile";

const Imported = Schema.Struct({
  window: Schema.optionalKey(Schema.String),
  todoListLayout: Schema.optionalKey(Schema.String),
});
const StoredDocument = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    appearance: Appearance,
    /** What was taken over from builds that kept it elsewhere. If one of those runs again after a
     * failed update and changes it, the next start sees a difference and takes it over again. */
    imported: Imported,
  }),
);
type StoredDocument = typeof StoredDocument.Type;

/** Where builds before appearance.json kept it: the window state and application.json. */
export interface EarlierAppearance {
  readonly window?: Appearance;
  readonly todoListLayout?: TodoListLayout;
}

/** Cake's own appearance: what the Mac app shows, and what every other device follows. */
export class AppearanceStorage extends Context.Service<
  AppearanceStorage,
  {
    readonly importEarlier: (
      earlier: EarlierAppearance,
    ) => Effect.Effect<void, AppearanceChangeError>;
    readonly current: () => Effect.Effect<CakeAppearance>;
    readonly changes: () => Stream.Stream<CakeAppearance>;
    readonly change: (
      change: AppearanceChange,
    ) => Effect.Effect<CakeAppearance, AppearanceChangeError>;
  }
>()("cake/services/storage/AppearanceStorage") {}

const failure = (cause: unknown) =>
  new AppearanceChangeError({ message: cause instanceof Error ? cause.message : String(cause) });

const empty: StoredDocument = { version: 1, appearance: emptyAppearance, imported: {} };

function withEarlier(document: StoredDocument, earlier: EarlierAppearance): StoredDocument {
  let { appearance, imported } = document;
  if (earlier.window) {
    const window = createHash("sha256").update(JSON.stringify(earlier.window)).digest("hex");
    if (window !== imported.window) {
      const { todoListLayout } = appearance.values;
      appearance = changeAppearance(
        earlier.window,
        todoListLayout ? { values: { todoListLayout } } : {},
      );
      imported = { ...imported, window };
    }
  }
  const { todoListLayout } = earlier;
  if (todoListLayout && todoListLayout !== imported.todoListLayout) {
    appearance = changeAppearance(appearance, { values: { todoListLayout } });
    imported = { ...imported, todoListLayout };
  }
  return imported === document.imported ? document : { version: 1, appearance, imported };
}

export const makeAppearanceStorageLive = (stateDirectory: string) =>
  Layer.effect(
    AppearanceStorage,
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = path.join(stateDirectory, "appearance.json");
      const lock = yield* Semaphore.make(1);

      const loaded = yield* Effect.gen(function* () {
        if (!(yield* files.exists(file))) return empty;
        return yield* Schema.decodeUnknownEffect(StoredDocument)(yield* files.readFileString(file));
      }).pipe(
        Effect.map((document) => ({ document, problem: undefined })),
        Effect.catch((error) =>
          Effect.logError("Cake's appearance could not be read", error).pipe(
            // Nothing is written over a file that somebody can still repair.
            Effect.as({ document: empty, problem: failure(error).message }),
          ),
        ),
      );
      let { document } = loaded;
      const projection = yield* SubscriptionRef.make<CakeAppearance>({
        revision: 0,
        appearance: document.appearance,
      });

      const commit = Effect.fnUntraced(function* (next: StoredDocument) {
        if (next === document) return yield* SubscriptionRef.get(projection);
        if (loaded.problem !== undefined)
          return yield* new AppearanceChangeError({
            message: `${file} can't be read, so appearance changes are not saved: ${loaded.problem}`,
          });
        const content = yield* Schema.encodeEffect(StoredDocument)(next).pipe(
          Effect.mapError(failure),
        );
        yield* atomicWriteFile(files, path, file, `${content}\n`, (_stage, cause) =>
          failure(cause),
        );
        document = next;
        return yield* SubscriptionRef.updateAndGet(projection, ({ revision }) => ({
          revision: revision + 1,
          appearance: next.appearance,
        }));
      });

      return AppearanceStorage.of({
        importEarlier: Effect.fn("AppearanceStorage.importEarlier")(
          function* (earlier) {
            if (loaded.problem === undefined) yield* commit(withEarlier(document, earlier));
          },
          lock.withPermits(1),
          Effect.uninterruptible,
        ),
        current: Effect.fn("AppearanceStorage.current")(() => SubscriptionRef.get(projection)),
        changes: () => SubscriptionRef.changes(projection),
        change: Effect.fn("AppearanceStorage.change")(
          function* (change) {
            return yield* commit({
              ...document,
              appearance: changeAppearance(document.appearance, change),
            });
          },
          lock.withPermits(1),
          Effect.uninterruptible,
        ),
      });
    }),
  );
