import { Context, type Effect, type Stream } from "effect";
import type {
  DesktopSharingError,
  DesktopSharingHandoff,
  DesktopSharingInput,
  DesktopSharingPreferences,
  DesktopSharingState,
} from "../../contracts/desktop/desktop-sharing-data";

/** Desktop-local host capability. Never exposed by BackendRpc. No persisted opt-in: only a restart
 * that updates Cake turns sharing on again, with what `handoff` returned before it. */
export class DesktopSharing extends Context.Service<
  DesktopSharing,
  {
    readonly configure: (
      input: DesktopSharingInput,
    ) => Effect.Effect<DesktopSharingState, DesktopSharingError>;
    readonly updatePreferences: (
      input: DesktopSharingPreferences,
    ) => Effect.Effect<DesktopSharingState, DesktopSharingError>;
    readonly handoff: () => DesktopSharingHandoff | undefined;
    readonly resume: (handoff: DesktopSharingHandoff) => Effect.Effect<void, DesktopSharingError>;
    readonly changes: () => Stream.Stream<DesktopSharingState>;
    readonly keepsProcessAlive: () => boolean;
  }
>()("cake/services/electron/DesktopSharing") {}
