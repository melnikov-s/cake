import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Effect, Layer, Schema } from "effect";

export class StateOwnershipError extends Schema.TaggedError<StateOwnershipError>()(
  "StateOwnershipError",
  { message: Schema.String },
) {}

/**
 * Lets one backend use a state directory at a time. Another one with the same `CAKE_HOME`, such as
 * a second desktop profile or a standalone backend, would overwrite its records and delete the
 * journals it appends to, so that one fails to start.
 *
 * An open SQLite transaction is a file lock which the system releases however the process ends, so
 * a crash leaves nothing to clean up. Nothing is ever written to the file.
 */
export const makeStateOwnershipLive = (stateDirectory: string) =>
  Layer.effectDiscard(
    Effect.acquireRelease(
      Effect.try({
        try: () => {
          mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
          const lock = new DatabaseSync(join(stateDirectory, "owner.sqlite"), { timeout: 0 });
          try {
            // In memory, so that the lock leaves no journal file.
            lock.exec("PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE");
          } catch (cause) {
            lock.close();
            throw cause;
          }
          return lock;
        },
        catch: (cause) =>
          new StateOwnershipError({
            message:
              cause instanceof Error && "errcode" in cause && cause.errcode === 5
                ? `Another Cake is already using ${stateDirectory}. Quit it, or set another CAKE_HOME.`
                : `Cake could not reserve ${stateDirectory} for itself: ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
      }),
      (lock) => Effect.sync(() => lock.close()),
    ),
  );
