import { Effect } from "effect";
import { WindowStateStorage } from "../../services/storage/WindowStateStorage";
import { WindowStateRpc } from "../protocol/WindowStateRpc";
import { RendererConnection } from "../protocol/RendererConnectionMiddleware";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";

export const windowStateHandlers = WindowStateRpc.of({
  "windowState.respondFlush": Effect.fn("Rpc.windowState.respondFlush")(function* ({
    requestId,
    ...answer
  }) {
    const { connectionId } = yield* RendererConnection;
    yield* (yield* RendererRequestCoordinator)
      .respondWindowStateFlush(connectionId, requestId, answer)
      .pipe(Effect.mapError((failure) => failure.message));
  }),
  "windowState.load": () => Effect.flatMap(WindowStateStorage, (storage) => storage.load()),
  // An accepted checkpoint belongs to main, even if a reload interrupts its
  // response. Protect waiting for the storage lock as well as the atomic write.
  "windowState.save": ({ snapshot }) =>
    Effect.flatMap(WindowStateStorage, (storage) => storage.save(snapshot)).pipe(
      Effect.uninterruptible,
    ),
});
