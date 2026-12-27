import { Effect, Layer, Schema, Scope, Semaphore, Stream, SubscriptionRef } from "effect";
import type { FileSystem, Path } from "effect";
import {
  DesktopSharingError,
  DesktopSharingInput,
  type DesktopSharingHandoff,
  type DesktopSharingPreferences,
  type DesktopSharingRequest,
  type DesktopSharingState,
  type DesktopSharingUpdate,
} from "../contracts/desktop/desktop-sharing-data";
import { ownerMustConfirm, signInRisk } from "../contracts/desktop/sign-in-protection";
import { openNetworkListener, type NetworkListenerOptions } from "../server/NetworkListener";
import { DesktopSharing } from "../services/electron/DesktopSharing";
import type {
  GoogleRemoteAccess,
  GoogleAccountBinding,
  GoogleRemoteAccessOptions,
} from "../services/remote-access/GoogleRemoteAccess";
import type { SignedInBrowsersControl } from "../services/remote-access/SignedInBrowsersAccess";
import { makeSignInLog } from "../services/remote-access/SignInLog";
import { describeSignedInBrowsers, withoutSignedOut } from "../domain/remote-access/signInHistory";
import { loadRemoteAccessBindings } from "../services/storage/remote-access-bindings";
import { bindGoogleAccount } from "../domain/remote-access/googleAccounts";
import {
  loadDesktopSharingPreferences,
  saveDesktopSharingPreferences,
} from "../services/storage/desktop-sharing-preferences";

/** While somebody looks at the list, "last active" is at most this old. */
const ACTIVITY_REFRESH = "15 seconds";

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
  verifyIdentity?: GoogleRemoteAccessOptions["verifyIdentity"],
) =>
  Layer.effect(
    DesktopSharing,
    Effect.gen(function* () {
      const backend = yield* Effect.context<Backend>();
      const lifetime = yield* Effect.scope;
      const storage = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
      const lock = yield* Semaphore.make(1);
      const runStorage = Effect.runPromiseWith(storage);
      let preferences = yield* loadDesktopSharingPreferences(userDataDirectory);
      let state: DesktopSharingState = { status: "disabled", ...preferences, preferences };
      const updates = yield* SubscriptionRef.make(state);
      let listener: Effect.Success<ReturnType<typeof openNetworkListener>> | undefined;
      let authentication: GoogleRemoteAccess | undefined;
      let bindings = yield* loadRemoteAccessBindings(userDataDirectory);
      const signIns = yield* makeSignInLog(userDataDirectory);
      const signedInBrowsers: SignedInBrowsersControl = {
        observeSignedInBrowsers: (viewerId) =>
          Stream.merge(signIns.changes(), Stream.tick(ACTIVITY_REFRESH)).pipe(
            Stream.map(() =>
              describeSignedInBrowsers(
                signIns.history(),
                authentication?.browsers() ?? [],
                viewerId,
              ),
            ),
            Stream.changes,
          ),
        signOut: Effect.fn("DesktopSharing.signOut")(function* ({ browserId, stopNewSignIns }) {
          // Stopped first, so that nobody signs in between. Neither waits for the disk.
          if (stopNewSignIns) signIns.stopNewSignIns();
          authentication?.signOut(browserId);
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
      const publish = (next: DesktopSharingState) =>
        Effect.gen(function* () {
          state = next;
          yield* SubscriptionRef.set(updates, next);
        });
      const persist = Effect.fn("DesktopSharing.persistPreferences")(function* (
        input: DesktopSharingPreferences,
      ) {
        preferences = yield* saveDesktopSharingPreferences(userDataDirectory, input).pipe(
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
          if (!ownerConfirmed && signInRisk(preferences, input, "save"))
            return yield* new DesktopSharingError({ message: ownerMustConfirm });
          yield* persist(input);
          authentication?.setAllowedEmails(preferences.google?.allowedEmails ?? []);
          yield* publish({ ...state, ...preferences, preferences });
          return state;
        },
        (effect) => Effect.uninterruptible(lock.withPermits(1)(effect)),
      );
      const configure = Effect.fn("DesktopSharing.configure")(
        function* (
          { ownerConfirmed, ...input }: DesktopSharingRequest,
          resumed?: DesktopSharingHandoff,
        ) {
          const settings = yield* Schema.decodeUnknownEffect(DesktopSharingInput)(input).pipe(
            Effect.mapError((error) => new DesktopSharingError({ message: error.message })),
          );
          if (settings.enabled && listener) return state;
          if (!settings.enabled) {
            yield* publish({ ...state, preferences, status: "stopping" });
            authentication?.signOut(undefined, "sharing-off");
            if (listener) yield* listener.close();
            listener = undefined;
            authentication = undefined;
            // Only switches off: neither the disk nor other settings in the request can get in the way.
            yield* publish({ status: "disabled", ...preferences, preferences });
            return state;
          }
          if (
            settings.google &&
            (!settings.publicOrigin ||
              settings.bind !== "127.0.0.1" ||
              settings.port === 0 ||
              settings.google.allowedEmails.length === 0)
          )
            return yield* new DesktopSharingError({
              message:
                "Google remote access needs an exact HTTPS origin, loopback bind, a fixed port, and at least one allowed Google account.",
            });
          // An update restarts what was on. The listener refuses public requests either way.
          if (!resumed && !ownerConfirmed && signInRisk(preferences, settings, "enable"))
            return yield* new DesktopSharingError({ message: ownerMustConfirm });
          yield* persist(settings);
          yield* publish({ status: "starting", ...preferences, preferences });
          authentication =
            settings.google && settings.publicOrigin
              ? (yield* Effect.tryPromise({
                  try: () => import("../services/remote-access/GoogleRemoteAccess"),
                  catch: () =>
                    new DesktopSharingError({ message: "Could not load Google remote access." }),
                }).pipe(
                  Effect.tapError((error) =>
                    publish({ ...state, status: "failed", error: error.message }),
                  ),
                )).makeGoogleRemoteAccess({
                  clientId: settings.google.clientId,
                  origin: settings.publicOrigin,
                  allowedEmails: settings.google.allowedEmails,
                  bindAccount,
                  signIns: {
                    newSignInsStopped: () => signIns.history().newSignInsStopped,
                    record: signIns.record,
                    changed: signIns.changed,
                  },
                  ...(verifyIdentity ? { verifyIdentity } : null),
                  ...(resumed
                    ? { sessions: withoutSignedOut(signIns.history(), resumed.sessions) }
                    : null),
                })
              : undefined;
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
            Effect.mapError(
              (error) =>
                new DesktopSharingError({
                  message: `${error.message} Check the bind address and whether the port is in use. If browser assets are missing, build them with pnpm build:browser.`,
                }),
            ),
            Effect.tapError((error) =>
              publish({ ...state, status: "failed", error: error.message }),
            ),
          );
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
      return DesktopSharing.of({
        configure: (input) => configure(input),
        updatePreferences,
        ...signedInBrowsers,
        allowNewSignIns: signIns.allowNewSignIns,
        handoff: () =>
          state.status === "serving"
            ? { port: state.port, sessions: authentication?.sessions() ?? [] }
            : undefined,
        resume: (handoff) =>
          configure({ ...preferences, enabled: true }, handoff).pipe(Effect.asVoid),
        changes: () => SubscriptionRef.changes(updates),
        keepsProcessAlive: () =>
          state.status === "starting" || state.status === "serving" || state.status === "stopping",
      });
    }),
  );
