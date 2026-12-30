import { isIP } from "node:net";
import { Effect, Layer, Schedule, Schema, Scope, Semaphore, Stream, SubscriptionRef } from "effect";
import type { FileSystem, Path } from "effect";
import { PasskeyError } from "../contracts/desktop/passkeys";
import {
  DesktopSharingError,
  DesktopSharingInput,
  type DesktopSharingHandoff,
  type DesktopSharingPreferences,
  type DesktopSharingRequest,
  type DesktopSharingState,
  type DesktopSharingUpdate,
} from "../contracts/desktop/desktop-sharing-data";
import { ownerMustConfirm, signInRisks } from "../contracts/desktop/sign-in-protection";
import { openNetworkListener, type NetworkListenerOptions } from "../server/NetworkListener";
import { DesktopSharing } from "../services/electron/DesktopSharing";
import type {
  GoogleAccountBinding,
  GoogleSignInOptions,
} from "../services/remote-access/GoogleSignIn";
import { makePasskeyRegistry } from "../services/remote-access/PasskeyRegistry";
import type { RemoteAccess } from "../services/remote-access/RemoteAccess";
import type { SignedInBrowsersControl } from "../services/remote-access/SignedInBrowsersAccess";
import { makeSignInLog } from "../services/remote-access/SignInLog";
import {
  describeSignedInBrowsers,
  type LiveSignIn,
  withoutSignedOut,
} from "../domain/remote-access/signInHistory";
import { loadRemoteAccessBindings } from "../services/storage/remote-access-bindings";
import { bindGoogleAccount } from "../domain/remote-access/googleAccounts";
import {
  loadDesktopSharingPreferences,
  saveDesktopSharingPreferences,
  setDesktopSharingOnline,
} from "../services/storage/desktop-sharing-preferences";

/** While somebody looks at the list, "last active" is at most this old. */
const ACTIVITY_REFRESH = "15 seconds";
const RESTORE_RETRIES = 30;

type Backend = Exclude<Effect.Services<ReturnType<typeof openNetworkListener>>, Scope.Scope>;
/** Captures the acquired backend Context once; toggles own only listener resources.
 * Mutations serialize and, once started, finish independently of an IPC request cancellation.
 * The process Scope (not a renderer/request Scope) owns every attachment and accepted turn.
 */
export const makeDesktopSharingLive = (
  configuration: Parameters<typeof openNetworkListener>[1],
  browserAssetsDirectory: string,
  userDataDirectory: string,
  /** Tests sign in without Google. */
  verifyIdentity?: GoogleSignInOptions["verifyIdentity"],
) =>
  Layer.effect(
    DesktopSharing,
    Effect.gen(function* () {
      const backend = yield* Effect.context<Backend>();
      const lifetime = yield* Effect.scope;
      const storage = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
      const lock = yield* Semaphore.make(1);
      const runStorage = Effect.runPromiseWith(storage);
      const saved = yield* loadDesktopSharingPreferences(userDataDirectory);
      let { preferences, onlineId } = saved;
      let startup = true;
      const markOnline = (id?: string) =>
        setDesktopSharingOnline(userDataDirectory, id).pipe(Effect.provide(storage));
      let state: DesktopSharingState = { status: "disabled", ...preferences, preferences };
      const updates = yield* SubscriptionRef.make(state);
      let listener: Effect.Success<ReturnType<typeof openNetworkListener>> | undefined;
      let authentication: RemoteAccess | undefined;
      let bindings = yield* loadRemoteAccessBindings(userDataDirectory);
      const signIns = yield* makeSignInLog(userDataDirectory);
      // Listener teardown disposes authentication after a failed bind. Keep the
      // accepted session IDs revocable through the wait, including on rollback.
      let waiting: DesktopSharingHandoff["sessions"] | undefined;
      const passkeys = yield* makePasskeyRegistry(userDataDirectory, {
        removed: () => authentication?.passkeyRemoved(),
      });
      // The listener is gone between attempts, but its accepted browsers can
      // still reconnect. Keep them visible and individually revocable.
      const browsers = (): ReadonlyArray<LiveSignIn> => {
        if (authentication) return authentication.browsers();
        if (!waiting) return [];
        const now = Date.now();
        return waiting.flatMap<LiveSignIn>(({ details, expires, email, passkeyId }) => {
          if (!details || expires <= now) return [];
          const account = passkeyId === undefined ? email : passkeys.name(passkeyId);
          if (!account) return [];
          return [
            {
              ...details,
              account,
              connected: false,
              ...(passkeyId ? { passkey: true as const } : null),
            },
          ];
        });
      };
      const signedInBrowsers: SignedInBrowsersControl = {
        observeSignedInBrowsers: (viewerId) =>
          Stream.merge(signIns.changes(), Stream.tick(ACTIVITY_REFRESH)).pipe(
            Stream.merge(passkeys.changes()),
            Stream.map(() => describeSignedInBrowsers(signIns.history(), browsers(), viewerId)),
            Stream.changes,
          ),
        signOut: Effect.fn("DesktopSharing.signOut")(function* ({ browserId, stopNewSignIns }) {
          // Stopped first, so that nobody signs in between. Neither waits for the disk.
          if (stopNewSignIns) {
            signIns.stopNewSignIns();
            passkeys.cancelSetup();
          }
          authentication?.signOut(browserId);
          if (waiting) {
            const at = Date.now();
            for (const { details, expires } of withoutSignedOut(signIns.history(), waiting)) {
              if (details && (browserId === undefined || details.id === browserId))
                signIns.record({
                  type: "ended",
                  id: details.id,
                  at,
                  expires,
                  reason: "signed-out",
                });
            }
            waiting = withoutSignedOut(signIns.history(), waiting);
          }
          yield* signIns.saved();
        }, Effect.uninterruptible),
      };
      const bindAccount = (account: GoogleAccountBinding) =>
        runStorage(
          Effect.gen(function* () {
            bindings = yield* bindGoogleAccount(
              userDataDirectory,
              bindings,
              preferences.google?.allowedEmails ?? [],
              account,
            );
          }).pipe((effect) => Effect.uninterruptible(lock.withPermits(1)(effect))),
        );
      const publish = Effect.fn("DesktopSharing.publish")(function* (next: DesktopSharingState) {
        state = next;
        yield* SubscriptionRef.set(updates, next);
        signIns.changed();
      });
      /** The owner's confirmation counts for everything that Settings asked about. */
      const checkOwner = Effect.fnUntraced(function* (
        input: DesktopSharingPreferences,
        ownerConfirmed: boolean | undefined,
      ) {
        const saved = passkeys.describe(undefined).passkeys;
        if (!ownerConfirmed && signInRisks(preferences, input, saved).length > 0)
          return yield* new DesktopSharingError({ message: ownerMustConfirm });
      });
      const persist = Effect.fn("DesktopSharing.persistPreferences")(function* (
        input: DesktopSharingPreferences,
        id?: string,
      ) {
        preferences = yield* saveDesktopSharingPreferences(userDataDirectory, input, id).pipe(
          Effect.provide(storage),
        );
      });
      const updatePreferences = Effect.fn("DesktopSharing.updatePreferences")(
        function* ({ ownerConfirmed, ...input }: DesktopSharingUpdate) {
          const connection = (value: DesktopSharingPreferences) =>
            JSON.stringify({
              bind: value.bind,
              port: value.port,
              publicOrigin: value.publicOrigin,
              googleClientId: value.google?.clientId,
            });
          if (listener && connection(input) !== connection(preferences))
            return yield* new DesktopSharingError({
              message: "Disable browser sharing before changing connection preferences.",
            });
          yield* checkOwner(input, ownerConfirmed);
          yield* persist(input, listener ? onlineId : undefined);
          startup = false;
          waiting = undefined;
          if (!listener) onlineId = undefined;
          authentication?.setAllowedEmails(preferences.google?.allowedEmails ?? []);
          yield* publish(
            listener
              ? { ...state, preferences }
              : { status: "disabled", ...preferences, preferences },
          );
          return state;
        },
        (effect) => Effect.uninterruptible(lock.withPermits(1)(effect)),
      );
      const configure = Effect.fn("DesktopSharing.configure")(
        function* (
          { ownerConfirmed, ...input }: DesktopSharingRequest,
          restore?: {
            handoff: DesktopSharingHandoff | undefined;
            retryable: boolean;
            attempts: number;
          },
        ) {
          // An explicit change wins even if the startup fiber was asleep or queued.
          if (restore && !startup) return state;
          // Do not roll an update back to a version with weaker sign-in rules.
          // Keep the new build offline and show the reason on the desktop.
          if (
            restore &&
            (saved.changed ||
              (saved.legacy &&
                preferences.publicOrigin &&
                !preferences.google &&
                passkeys.at(preferences.publicOrigin).length === 0))
          ) {
            startup = false;
            yield* publish({
              status: "failed",
              ...preferences,
              preferences,
              error: saved.changed
                ? "Sharing stayed offline because the saved connection or sign-in requirements changed. Review Remote access before going online."
                : "Sharing stayed offline because this internet address has no Google account or passkey. Set up sign-in in Remote access.",
            });
            return state;
          }
          const resumed = restore?.handoff;
          const settings = yield* Schema.decodeUnknownEffect(DesktopSharingInput)(input).pipe(
            Effect.mapError((error) => new DesktopSharingError({ message: error.message })),
          );
          if (settings.enabled && listener) return state;
          if (!settings.enabled) {
            waiting = undefined;
            startup = false;
            onlineId = undefined;
            yield* publish({ ...state, preferences, status: "stopping" });
            passkeys.cancelSetup();
            authentication?.signOut(undefined, "sharing-off");
            if (listener) yield* listener.close();
            listener = undefined;
            authentication = undefined;
            // Stop serving even if the device can't record the change.
            yield* markOnline().pipe(
              Effect.tapError((error) =>
                publish({
                  status: "failed",
                  ...preferences,
                  preferences,
                  restorePending: true,
                  error: error.message,
                }),
              ),
            );
            yield* publish({ status: "disabled", ...preferences, preferences });
            return state;
          }
          const { publicOrigin, google } = settings;
          if (publicOrigin && settings.bind !== "127.0.0.1")
            return yield* new DesktopSharingError({
              message: "With an internet address, Cake must listen on 127.0.0.1.",
            });
          // After an update, Cake goes on at the port that it had.
          if (publicOrigin && settings.port === 0 && !resumed)
            return yield* new DesktopSharingError({
              message: "An internet address needs a fixed port, such as 4317.",
            });
          if (google && (!publicOrigin || google.allowedEmails.length === 0))
            return yield* new DesktopSharingError({
              message:
                "Google sign-in needs an internet address and at least one allowed Google account.",
            });
          yield* checkOwner(settings, ownerConfirmed);
          const id = restore && onlineId ? onlineId : crypto.randomUUID();
          if (!restore || !onlineId) {
            yield* persist(settings, id);
            onlineId = undefined;
            if (!restore) {
              startup = false;
              waiting = undefined;
            }
          }
          yield* publish({ status: "starting", ...preferences, preferences });
          // An HTTPS address never goes without it, whatever is set up for signing in.
          authentication = publicOrigin
            ? (yield* Effect.tryPromise({
                try: () => import("../services/remote-access/RemoteAccess"),
                catch: () =>
                  new DesktopSharingError({ message: "Could not load the sign-in for browsers." }),
              }).pipe(
                Effect.tapError((error) =>
                  publish({
                    ...state,
                    status: "failed",
                    error: error.message,
                    restorePending: !!onlineId,
                  }),
                ),
              )).makeRemoteAccess({
                origin: publicOrigin,
                passkeys,
                ...(google
                  ? {
                      google: { ...google, bindAccount, ...(verifyIdentity && { verifyIdentity }) },
                    }
                  : null),
                signIns: {
                  newSignInsStopped: () => signIns.history().newSignInsStopped,
                  record: signIns.record,
                  changed: signIns.changed,
                },
                ...(resumed
                  ? {
                      sessions: waiting
                        ? withoutSignedOut(signIns.history(), waiting)
                        : signIns.resumable(resumed.sessions),
                    }
                  : null),
              })
            : undefined;
          if (resumed) waiting = authentication?.sessions();
          const options: NetworkListenerOptions = {
            bind: settings.bind,
            // Port 0 chose one. Pages that are open know only that one.
            port: resumed?.port ?? settings.port,
            browserAssetsDirectory,
          };
          if (settings.publicOrigin)
            Object.assign(options, {
              allowedHosts: [new URL(settings.publicOrigin).host],
              allowedOrigins: [settings.publicOrigin],
            });
          const opened = yield* openNetworkListener(
            options,
            configuration,
            undefined,
            authentication,
            authentication ? signedInBrowsers : undefined,
          ).pipe(
            Effect.provide(backend),
            Scope.provide(lifetime),
            Effect.tapError((error) =>
              Effect.sync(() => {
                if (restore)
                  restore.retryable =
                    error._tag === "NetworkListenerError" &&
                    !!error.retryableBind &&
                    restore.attempts <= RESTORE_RETRIES;
                authentication = undefined;
              }),
            ),
            Effect.mapError(
              (error) =>
                new DesktopSharingError({
                  message: `${error.message} Check the bind address and whether the port is in use. If browser assets are missing, build them with pnpm build:browser.`,
                }),
            ),
            Effect.tapError((error) =>
              publish({
                ...state,
                status: "failed",
                error: restore?.retryable
                  ? "Cake can’t listen on this address yet. Retrying every two seconds for up to a minute."
                  : error.message,
                restorePending: !!onlineId || !!restore?.retryable,
              }),
            ),
          );
          if (onlineId !== id)
            yield* markOnline(id).pipe(
              Effect.tapError((error) =>
                Effect.gen(function* () {
                  yield* opened.close();
                  authentication = undefined;
                  yield* publish({ ...state, status: "failed", error: error.message });
                }),
              ),
            );
          onlineId = id;
          waiting = undefined;
          startup = false;
          listener = opened;
          if (opened.address._tag === "UnixPathAddress")
            return yield* Effect.die("Expected TCP listener");
          const serving: DesktopSharingState = {
            status: "serving",
            preferences,
            bind: settings.bind,
            port: opened.address.port,
            url: settings.publicOrigin
              ? `${settings.publicOrigin}/`
              : `http://${settings.bind}:${opened.address.port}/`,
          };
          if (opened.editorPort !== undefined)
            Object.assign(serving, { editorPort: opened.editorPort });
          if (settings.publicOrigin)
            Object.assign(serving, { publicOrigin: settings.publicOrigin });
          yield* publish(serving);
          return state;
        },
        (effect) => Effect.uninterruptible(lock.withPermits(1)(effect)),
      );
      const startPasskeySetup = Effect.fn("DesktopSharing.startPasskeySetup")(
        function* () {
          const origin = authentication && listener ? preferences.publicOrigin : undefined;
          if (!origin)
            return yield* new PasskeyError({
              message: "Turn on browser sharing with an internet address first.",
            });
          // The WebAuthn standard has none for bare IP addresses.
          if (isIP(new URL(origin).hostname.replace(/^\[|\]$/g, "")))
            return yield* new PasskeyError({
              message: "Passkeys need an address with a name, not only numbers.",
            });
          if (signIns.history().newSignInsStopped)
            return yield* new PasskeyError({
              message: "New sign-ins are stopped. Allow them again first.",
            });
          return passkeys.startSetup(origin);
        },
        (effect) => Effect.uninterruptible(lock.withPermits(1)(effect)),
      );
      return DesktopSharing.of({
        // Whether one works depends on the address too.
        observePasskeys: () =>
          Stream.merge(passkeys.changes(), SubscriptionRef.changes(updates)).pipe(
            Stream.map(() => passkeys.describe(preferences.publicOrigin)),
            Stream.changes,
          ),
        startPasskeySetup,
        cancelPasskeySetup: () => Effect.sync(passkeys.cancelSetup),
        renamePasskey: ({ id, name }) => passkeys.rename(id, name),
        removePasskey: ({ id }) => passkeys.remove(id),
        configure: (input) => configure(input),
        updatePreferences,
        ...signedInBrowsers,
        allowNewSignIns: signIns.allowNewSignIns,
        handoff: () =>
          state.status === "serving"
            ? {
                port: state.port,
                sessions: authentication?.sessions() ?? [],
                ...(onlineId ? { onlineId } : null),
              }
            : undefined,
        resume: Effect.fn("DesktopSharing.resume")(function* (handoff) {
          // A running pre-opt-in build can hand off once. A stale update cannot
          // revive a disabled listener or carry cookies into another enablement.
          if (!saved.changed && !saved.onlineId && !(saved.legacy && handoff && !handoff.onlineId))
            return;
          const matching =
            handoff &&
            handoff.onlineId === saved.onlineId &&
            (!saved.preferences.port || saved.preferences.port === handoff.port)
              ? handoff
              : undefined;
          const restore = { handoff: matching, retryable: false, attempts: 0 };
          yield* Effect.suspend(() => {
            ++restore.attempts;
            restore.retryable = false;
            return configure({ ...saved.preferences, enabled: true }, restore);
          }).pipe(
            Effect.retry({
              schedule: Schedule.spaced("2 seconds"),
              while: () => restore.retryable,
            }),
            Effect.ensuring(
              Effect.sync(() => {
                waiting = undefined;
                signIns.changed();
              }),
            ),
          );
        }),
        changes: () => SubscriptionRef.changes(updates),
        keepsProcessAlive: () =>
          state.status === "starting" || state.status === "serving" || state.status === "stopping",
      });
    }),
  );
