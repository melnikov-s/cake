import { Effect, Option, Stream } from "effect";
import { DesktopSharingError } from "../../contracts/desktop/desktop-sharing-data";
import type { SignOutInput } from "../../contracts/desktop/signed-in-browsers";
import { DesktopSharing } from "../../services/electron/DesktopSharing";
import { SignedInBrowsersAccess } from "../../services/remote-access/SignedInBrowsersAccess";

/** The owner's own windows, or a browser that signed in. A listener without Google sign-in can't
 * tell its clients apart, so none of them get this. */
const authorized = Effect.fn("SignedInBrowsers.authorized")(function* (
  viewerId: string | undefined,
) {
  const network = yield* Effect.serviceOption(SignedInBrowsersAccess);
  if (Option.isSome(network)) return viewerId === undefined ? undefined : network.value.control;
  const sharing = yield* Effect.serviceOption(DesktopSharing);
  return Option.isSome(sharing) ? sharing.value : undefined;
});

/** `null` for a client that may not see them. */
export const observe = Effect.fn("SignedInBrowsers.observe")(function* (
  viewerId: string | undefined,
) {
  const control = yield* authorized(viewerId);
  return control
    ? control.observeSignedInBrowsers(viewerId)
    : Stream.concat(Stream.succeed(null), Stream.never);
});

export const signOut = Effect.fn("SignedInBrowsers.signOut")(function* (
  viewerId: string | undefined,
  input: SignOutInput,
) {
  const control = yield* authorized(viewerId);
  if (!control)
    return yield* new DesktopSharingError({
      message: "Only the desktop app and signed-in browsers can sign browsers out.",
    });
  yield* control.signOut(input);
});
