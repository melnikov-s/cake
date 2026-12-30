import { Effect } from "effect";
import { BrowserResponseRpc } from "../protocol/BrowserRpc";
import {
  RendererConnection,
  RendererConnectionMiddleware,
} from "../protocol/RendererConnectionMiddleware";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { BrowserError } from "../../contracts/browser/browser-errors";

export const browserResponseHandlers = BrowserResponseRpc.middleware(
  RendererConnectionMiddleware,
).of({
  "browser.acquire-browser-preview": Effect.fn("Rpc.browser.acquire-browser-preview")(function* ({
    sessionId,
    port,
  }) {
    const { connectionId } = yield* RendererConnection;
    const coordinator = yield* RendererRequestCoordinator;
    return yield* coordinator
      .acquirePreview(connectionId, sessionId, port)
      .pipe(
        Effect.mapError(
          (error) => new BrowserError({ operation: "acquirePreview", message: error.message }),
        ),
      );
  }),
  "browser.respond-browser-native": Effect.fn("Rpc.browser.respond-browser-native")(function* ({
    sessionId,
    requestId,
    result,
  }) {
    const { connectionId } = yield* RendererConnection;
    const coordinator = yield* RendererRequestCoordinator;
    yield* coordinator
      .respondBrowserNative(connectionId, sessionId, requestId, result)
      .pipe(
        Effect.mapError(
          (error) =>
            new BrowserError({ operation: "respondBrowserNative", message: error.message }),
        ),
      );
    return {};
  }),
});
