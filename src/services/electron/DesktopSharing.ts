import { Context, type Effect, type Stream } from "effect";
import type {
  DesktopSharingError,
  DesktopSharingHandoff,
  DesktopSharingRequest,
  DesktopSharingState,
  DesktopSharingUpdate,
} from "../../contracts/desktop/desktop-sharing-data";
import type {
  PasskeyError,
  PasskeyRemoval,
  PasskeyRename,
  Passkeys,
  PasskeySetup,
} from "../../contracts/desktop/passkeys";
import type { SignedInBrowsersControl } from "../remote-access/SignedInBrowsersAccess";

/** Desktop-local host capability. Never exposed by BackendRpc. No persisted opt-in: only a restart
 * that updates Cake turns sharing on again, with what `handoff` returned before it. */
export class DesktopSharing extends Context.Service<
  DesktopSharing,
  SignedInBrowsersControl & {
    readonly configure: (
      input: DesktopSharingRequest,
    ) => Effect.Effect<DesktopSharingState, DesktopSharingError>;
    readonly updatePreferences: (
      input: DesktopSharingUpdate,
    ) => Effect.Effect<DesktopSharingState, DesktopSharingError>;
    /** Undoes a sign-out that stopped new sign-ins. Only for this computer's own windows. */
    readonly allowNewSignIns: () => Effect.Effect<void, DesktopSharingError>;
    readonly observePasskeys: () => Stream.Stream<Passkeys>;
    /** Adding, renaming and removing passkeys is only for this computer's own windows: no browser
     * and no agent tool reaches it. The answer holds the setup code. */
    readonly startPasskeySetup: () => Effect.Effect<PasskeySetup, PasskeyError>;
    readonly cancelPasskeySetup: () => Effect.Effect<void>;
    readonly renamePasskey: (input: typeof PasskeyRename.Type) => Effect.Effect<void, PasskeyError>;
    /** Signs out every browser that signed in with it. */
    readonly removePasskey: (
      input: typeof PasskeyRemoval.Type,
    ) => Effect.Effect<void, PasskeyError>;
    readonly handoff: () => DesktopSharingHandoff | undefined;
    readonly resume: (handoff: DesktopSharingHandoff) => Effect.Effect<void, DesktopSharingError>;
    readonly changes: () => Stream.Stream<DesktopSharingState>;
    readonly keepsProcessAlive: () => boolean;
  }
>()("cake/services/electron/DesktopSharing") {}
