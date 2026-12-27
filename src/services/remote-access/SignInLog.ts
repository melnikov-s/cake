import { Effect, Semaphore } from "effect";
import { DesktopSharingError } from "../../contracts/desktop/desktop-sharing-data";
import {
  recordSignInEvent,
  type SignInEvent,
  type SignInHistory,
} from "../../domain/remote-access/signInHistory";
import { makeChangeSignal } from "../change-feeds/ChangeSignal";
import { loadSignInHistory, saveSignInHistory } from "../storage/sign-in-history";

/** Owns the history of sign-ins and whether new ones are stopped, also while sharing is off. */
export const makeSignInLog = Effect.fn("SignInLog.make")(function* (directory: string) {
  const services = yield* Effect.context<Effect.Services<ReturnType<typeof saveSignInHistory>>>();
  const signal = yield* makeChangeSignal();
  const writes = yield* Semaphore.make(1);
  let history: SignInHistory = yield* loadSignInHistory(directory);
  const change = (next: SignInHistory) => {
    history = next;
    signal.notify();
  };
  const save = () =>
    Effect.suspend(() => saveSignInHistory(directory, history)).pipe(
      Effect.provideContext(services),
      writes.withPermits(1),
      Effect.uninterruptible,
    );
  // Quitting waits for the last write.
  yield* Effect.addFinalizer(() => writes.withPermits(1)(Effect.void));

  return {
    history: () => history,
    changes: signal.changes,
    /** For what is not in the history, such as a connection. */
    changed: signal.notify,
    record: (event: SignInEvent) => {
      change(recordSignInEvent(history, event));
      Effect.runForkWith(services)(
        save().pipe(Effect.catch((error) => Effect.logError(error.message))),
      );
    },
    stopNewSignIns: () => change({ ...history, newSignInsStopped: true }),
    /** Waits until everything above survives a restart. */
    saved: () =>
      save().pipe(
        Effect.mapError(
          () =>
            new DesktopSharingError({
              message: "This is in effect, but Cake couldn't save it. A restart may undo it.",
            }),
        ),
      ),
    allowNewSignIns: Effect.fn("SignInLog.allowNewSignIns")(function* () {
      change({ ...history, newSignInsStopped: false });
      yield* save();
    }),
  };
});
