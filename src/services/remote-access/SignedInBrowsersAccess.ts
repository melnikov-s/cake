import type { Socket } from "node:net";
import { Context, type Effect, type Stream } from "effect";
import type { DesktopSharingError } from "../../contracts/desktop/desktop-sharing-data";
import type { SignedInBrowsers, SignOutInput } from "../../contracts/desktop/signed-in-browsers";

export interface SignedInBrowsersControl {
  /** Current first. `viewerId` is the sign-in that reads the list, if a browser does. */
  readonly observeSignedInBrowsers: (
    viewerId: string | undefined,
  ) => Stream.Stream<SignedInBrowsers>;
  readonly signOut: (input: SignOutInput) => Effect.Effect<void, DesktopSharingError>;
}

/** Listener-scoped. Every network connection has this, and gets the list only with a sign-in. */
export class SignedInBrowsersAccess extends Context.Service<
  SignedInBrowsersAccess,
  {
    readonly control: SignedInBrowsersControl | undefined;
    /** The sign-in behind a connection that just sent a request. */
    readonly signInOf: (socket: Socket) => string | undefined;
  }
>()("cake/services/remote-access/SignedInBrowsersAccess") {}
