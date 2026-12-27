import { Context, type Effect, type Stream } from "effect";
import type {
  DesktopSharingError,
  DesktopSharingHandoff,
  DesktopSharingInput,
  DesktopSharingPreferences,
  DesktopSharingState,
} from "../../contracts/desktop/desktop-sharing-data";
import type { SignedInBrowsersControl } from "../remote-access/SignedInBrowsersAccess";

/** Desktop-local host capability. Never exposed by BackendRpc. No persisted opt-in: only a restart
 * that updates Cake turns sharing on again, with what `handoff` returned before it. */
export class DesktopSharing extends Context.Service<
  DesktopSharing,
  SignedInBrowsersControl & {
    readonly configure: (
      input: DesktopSharingInput,
    ) => Effect.Effect<DesktopSharingState, DesktopSharingError>;
    readonly updatePreferences: (
      input: DesktopSharingPreferences,
    ) => Effect.Effect<DesktopSharingState, DesktopSharingError>;
    /** Undoes a sign-out that stopped new sign-ins. Only for this computer's own windows. */
    readonly allowNewSignIns: () => Effect.Effect<void, DesktopSharingError>;
    readonly handoff: () => DesktopSharingHandoff | undefined;
    readonly resume: (handoff: DesktopSharingHandoff) => Effect.Effect<void, DesktopSharingError>;
    readonly changes: () => Stream.Stream<DesktopSharingState>;
    readonly keepsProcessAlive: () => boolean;
  }
>()("cake/services/electron/DesktopSharing") {}
