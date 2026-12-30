import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { WindowCloseAnswer } from "../../contracts/desktop/window-close-answer";
import {
  WindowStateEncodeError,
  WindowStateMalformedDocumentError,
  WindowStateReadError,
  WindowStateUnsupportedVersionError,
  WindowStateWriteError,
} from "../../contracts/storage/window-state-storage-errors";

/** Desktop-local presentation persistence, never shared backend state. */
export const WindowStateRpc = RpcGroup.make(
  Rpc.make("windowState.respondFlush", {
    payload: { requestId: Schema.String, ...WindowCloseAnswer.fields },
    error: Schema.String,
  }),
  Rpc.make("windowState.load", {
    success: Schema.Json,
    error: Schema.Union([
      WindowStateReadError,
      WindowStateMalformedDocumentError,
      WindowStateUnsupportedVersionError,
    ]),
  }),
  Rpc.make("windowState.save", {
    payload: { snapshot: Schema.Json },
    error: Schema.Union([WindowStateEncodeError, WindowStateWriteError]),
  }),
);
