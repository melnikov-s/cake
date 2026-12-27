import { Effect, Stream } from "effect";
import * as signedInBrowsers from "../../domain/remote-access/signedInBrowsers";
import { RendererConnection } from "../protocol/RendererConnectionMiddleware";
import { SignedInBrowsersRpc } from "../protocol/SignedInBrowsersRpc";

export const signedInBrowsersHandlers = SignedInBrowsersRpc.of({
  "signedInBrowsers.observe": () =>
    Stream.unwrap(
      Effect.flatMap(RendererConnection, ({ signInId }) => signedInBrowsers.observe(signInId)),
    ),
  "signedInBrowsers.signOut": (input) =>
    Effect.flatMap(RendererConnection, ({ signInId }) => signedInBrowsers.signOut(signInId, input)),
});
