import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { DesktopSharingError } from "../../contracts/desktop/desktop-sharing-data";
import { SignedInBrowsers, SignOutInput } from "../../contracts/desktop/signed-in-browsers";

/** For the desktop app and signed-in browsers. Allowing new sign-ins again is in
 * DesktopSharingRpc, which no browser reaches. */
export const SignedInBrowsersRpc = RpcGroup.make(
  Rpc.make("signedInBrowsers.observe", { success: Schema.NullOr(SignedInBrowsers), stream: true }),
  Rpc.make("signedInBrowsers.signOut", {
    payload: SignOutInput,
    success: Schema.Void,
    error: DesktopSharingError,
  }),
);
