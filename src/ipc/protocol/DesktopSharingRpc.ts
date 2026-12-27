import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import {
  DesktopSharingError,
  DesktopSharingRequest,
  DesktopSharingState,
  DesktopSharingUpdate,
} from "../../contracts/desktop/desktop-sharing-data";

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
  Rpc.make("desktopSharing.observe", { success: DesktopSharingState, stream: true }),
);
