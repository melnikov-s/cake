import { Effect, Stream } from "effect";
import { DesktopSharing } from "../../services/electron/DesktopSharing";
import { DesktopSharingRpc } from "../protocol/DesktopSharingRpc";

export const desktopSharingHandlers = DesktopSharingRpc.of({
  "desktopSharing.configure": (input) =>
    Effect.flatMap(DesktopSharing, (sharing) => sharing.configure(input)),
  "desktopSharing.updatePreferences": (input) =>
    Effect.flatMap(DesktopSharing, (sharing) => sharing.updatePreferences(input)),
  "desktopSharing.allowNewSignIns": () =>
    Effect.flatMap(DesktopSharing, (sharing) => sharing.allowNewSignIns()),
  "desktopSharing.observePasskeys": () =>
    Stream.unwrap(Effect.map(DesktopSharing, (sharing) => sharing.observePasskeys())),
  "desktopSharing.startPasskeySetup": () =>
    Effect.flatMap(DesktopSharing, (sharing) => sharing.startPasskeySetup()),
  "desktopSharing.cancelPasskeySetup": () =>
    Effect.flatMap(DesktopSharing, (sharing) => sharing.cancelPasskeySetup()),
  "desktopSharing.renamePasskey": (input) =>
    Effect.flatMap(DesktopSharing, (sharing) => sharing.renamePasskey(input)),
  "desktopSharing.removePasskey": (input) =>
    Effect.flatMap(DesktopSharing, (sharing) => sharing.removePasskey(input)),
  "desktopSharing.observe": () =>
    Stream.unwrap(Effect.map(DesktopSharing, (sharing) => sharing.changes())),
});
