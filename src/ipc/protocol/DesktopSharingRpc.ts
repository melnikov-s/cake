import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import {
  DesktopSharingError,
  DesktopSharingRequest,
  DesktopSharingState,
  DesktopSharingUpdate,
} from "../../contracts/desktop/desktop-sharing-data";
import {
  PasskeyError,
  PasskeyRemoval,
  PasskeyRename,
  Passkeys,
  PasskeySetup,
} from "../../contracts/desktop/passkeys";

/** For this computer's own windows. It is not in BackendRpc, so no browser reaches it. */
export const DesktopSharingRpc = RpcGroup.make(
  Rpc.make("desktopSharing.configure", {
    payload: DesktopSharingRequest,
    success: DesktopSharingState,
    error: DesktopSharingError,
  }),
  Rpc.make("desktopSharing.updatePreferences", {
    payload: DesktopSharingUpdate,
    success: DesktopSharingState,
    error: DesktopSharingError,
  }),
  Rpc.make("desktopSharing.allowNewSignIns", {
    success: Schema.Void,
    error: DesktopSharingError,
  }),
  Rpc.make("desktopSharing.observePasskeys", { success: Passkeys, stream: true }),
  Rpc.make("desktopSharing.startPasskeySetup", { success: PasskeySetup, error: PasskeyError }),
  Rpc.make("desktopSharing.cancelPasskeySetup", { success: Schema.Void }),
  Rpc.make("desktopSharing.renamePasskey", {
    payload: PasskeyRename,
    success: Schema.Void,
    error: PasskeyError,
  }),
  Rpc.make("desktopSharing.removePasskey", {
    payload: PasskeyRemoval,
    success: Schema.Void,
    error: PasskeyError,
  }),
  Rpc.make("desktopSharing.observe", { success: DesktopSharingState, stream: true }),
);
