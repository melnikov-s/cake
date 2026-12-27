import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Effect, Schema, Semaphore } from "effect";
import {
  PasskeyError,
  PasskeyName,
  type Passkeys,
  type PasskeySetup,
} from "../../contracts/desktop/passkeys";
import {
  availableName,
  counterAdvanced,
  describePasskeys,
  type StoredPasskey,
} from "../../domain/remote-access/passkeys";
import { makeChangeSignal } from "../change-feeds/ChangeSignal";
import { loadPasskeys, savePasskeys, setAsideUnreadablePasskeys } from "../storage/passkeys";

export const setupPath = "/auth/setup";
const SETUP_LIFETIME = 5 * 60 * 1000;
const hash = (code: string) => createHash("sha256").update(code).digest("base64url");

interface Setup {
  /** The code itself is only ever in the owner's window and in the scanned URL. */
  readonly codeHash: string;
  readonly origin: string;
  readonly expires: number;
  /** Tells whoever watches that it expired. */
  readonly timer: ReturnType<typeof setTimeout>;
}

export type NewPasskey = Pick<
  StoredPasskey,
  "credentialId" | "publicKey" | "counter" | "synced"
> & { readonly device: string };

/**
 * Owns the passkeys and the one setup code that can add another. Changes take effect in memory
 * first and at once, then on disk. `removed` runs in the same turn as the removal, so nothing can
 * sign in between.
 */
export const makePasskeyRegistry = Effect.fn("PasskeyRegistry.make")(function* (
  directory: string,
  options: { readonly removed?: () => void; readonly now?: () => number } = {},
) {
  const now = options.now ?? Date.now;
  const services = yield* Effect.context<Effect.Services<ReturnType<typeof savePasskeys>>>();
  const signal = yield* makeChangeSignal();
  const writes = yield* Semaphore.make(1);
  let unreadable = false;
  let passkeys: ReadonlyArray<StoredPasskey> = yield* loadPasskeys(directory).pipe(
    Effect.catch((error) =>
      Effect.logError(`${error.message} None of them can sign in.`).pipe(
        Effect.tap(() => Effect.sync(() => (unreadable = true))),
        Effect.as([]),
      ),
    ),
  );
  let setup: Setup | undefined;
  const endSetup = () => {
    clearTimeout(setup?.timer);
    setup = undefined;
  };
  yield* Effect.addFinalizer(() => Effect.sync(endSetup));

  const change = (next: ReadonlyArray<StoredPasskey>) => {
    passkeys = next;
    signal.notify();
  };
  const save = () =>
    Effect.gen(function* () {
      if (unreadable) yield* setAsideUnreadablePasskeys(directory);
      unreadable = false;
      yield* savePasskeys(directory, passkeys);
    }).pipe(Effect.provideContext(services), writes.withPermits(1), Effect.uninterruptible);
  // Quitting waits for the last write.
  yield* Effect.addFinalizer(() => writes.withPermits(1)(Effect.void));

  const pending = () => (setup && setup.expires > now() ? setup : undefined);
  const setupFor = (code: string, origin: string) => {
    const current = pending();
    // Hashes of a 256-bit code: how long comparing them takes says nothing about it.
    return current?.origin === origin && current.codeHash === hash(code) ? current : undefined;
  };
  const existing = Effect.fnUntraced(function* (id: string) {
    const passkey = passkeys.find((candidate) => candidate.id === id);
    return passkey ?? (yield* new PasskeyError({ message: "This passkey no longer exists." }));
  });

  return {
    changes: signal.changes,
    describe: (origin: string | undefined): Passkeys => {
      const current = pending();
      return {
        passkeys: describePasskeys(passkeys, origin),
        unreadable,
        ...(current ? { setupExpires: current.expires } : null),
      };
    },
    has: (id: string, origin: string) =>
      passkeys.some((passkey) => passkey.id === id && passkey.origin === origin),
    name: (id: string) => passkeys.find((passkey) => passkey.id === id)?.name,
    /** Those that can sign in at this address. */
    at: (origin: string) => passkeys.filter((passkey) => passkey.origin === origin),

    /** Replaces an earlier code. */
    startSetup: (origin: string): PasskeySetup => {
      endSetup();
      const code = randomBytes(32).toString("base64url");
      const expires = now() + SETUP_LIFETIME;
      const timer = setTimeout(() => {
        endSetup();
        signal.notify();
      }, SETUP_LIFETIME);
      timer.unref();
      setup = { codeHash: hash(code), origin, expires, timer };
      signal.notify();
      // Browsers keep what follows # to themselves: no server, proxy or other site gets it.
      return { url: `${origin}${setupPath}#${code}`, expires };
    },
    cancelSetup: () => {
      endSetup();
      signal.notify();
    },
    /** Identifies the setup that a code belongs to, or undefined if the code is no good. */
    setupId: (code: string, origin: string) => setupFor(code, origin)?.codeHash,
    /** Uses the code up. Undefined when it is no good, or when another device was first. */
    completeSetup: Effect.fn("PasskeyRegistry.completeSetup")(function* (
      code: string,
      origin: string,
      { device, ...credential }: NewPasskey,
    ) {
      if (!setupFor(code, origin)) return undefined;
      endSetup();
      const passkey: StoredPasskey = {
        ...credential,
        id: randomUUID(),
        name: availableName(device, passkeys),
        origin,
        addedAt: now(),
      };
      change([...passkeys, passkey]);
      yield* save().pipe(
        Effect.tapError(() =>
          Effect.sync(() => change(passkeys.filter(({ id }) => id !== passkey.id))),
        ),
      );
      // The owner may have removed it meanwhile.
      return passkeys.find(({ id }) => id === passkey.id);
    }, Effect.uninterruptible),
    /** False when it was removed, or used elsewhere, while its answer was being checked. */
    recordUse: (id: string, counter: number) => {
      const passkey = passkeys.find((candidate) => candidate.id === id);
      if (!passkey || !counterAdvanced(passkey, counter)) return false;
      change(
        passkeys.map((candidate) =>
          candidate.id === id ? { ...candidate, counter, lastUsedAt: now() } : candidate,
        ),
      );
      Effect.runForkWith(services)(
        save().pipe(Effect.catch((error) => Effect.logError(error.message))),
      );
      return true;
    },
    rename: Effect.fn("PasskeyRegistry.rename")(function* (id: string, input: string) {
      const name = yield* Schema.decodeUnknownEffect(PasskeyName)(input).pipe(
        Effect.mapError(() => new PasskeyError({ message: "Use a name of 1 to 64 characters." })),
      );
      yield* existing(id);
      change(passkeys.map((passkey) => (passkey.id === id ? { ...passkey, name } : passkey)));
      yield* save();
    }, Effect.uninterruptible),
    remove: Effect.fn("PasskeyRegistry.remove")(function* (id: string) {
      yield* existing(id);
      change(passkeys.filter((passkey) => passkey.id !== id));
      options.removed?.();
      yield* save().pipe(
        Effect.mapError(
          () =>
            new PasskeyError({
              message:
                "This passkey is removed, but Cake couldn't save that. A restart may bring it back.",
            }),
        ),
      );
    }, Effect.uninterruptible),
  };
});
export type PasskeyRegistry = Effect.Success<ReturnType<typeof makePasskeyRegistry>>;
