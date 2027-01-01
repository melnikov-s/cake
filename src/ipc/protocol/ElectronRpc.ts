import { Rpc, RpcGroup } from "effect/rpc";
import { ElectronError } from "../../contracts/desktop/electron-errors";
import {
  cakeRpcPayloadSchemas,
  cakeRpcSuccessSchemas,
  surfaceEventSchema,
} from "../../contracts/application/cake-rpc-contract";

type ElectronOperation = keyof Pick<
  typeof cakeRpcPayloadSchemas,
  | "configure-screen-capture"
  | "configure-cake-chat-overlay"
  | "show-cake-chat-overlay"
  | "hide-cake-chat-overlay"
  | "resize-cake-chat-overlay"
  | "show-main-window"
  | "open-artifact-window"
  | "start-screen-capture"
  | "screen-capture-state"
  | "copy-screen-capture"
  | "copy-image"
  | "finish-screen-capture"
  | "respond-screen-capture-attachment"
  | "choose-project"
  | "open-external-url"
  | "open-linked-file"
  | "show-notification"
  | "show-transcript-selection-context-menu"
  | "show-composer-context-menu"
  | "show-session-context-menu"
  | "show-project-context-menu"
  | "show-browser-menu"
  | "set-fullscreen-surface-open"
>;

const electronRpc = <Type extends ElectronOperation>(type: Type) =>
  Rpc.make(`electron.${type}` as const, {
    payload: cakeRpcPayloadSchemas[type],
    success: cakeRpcSuccessSchemas[type],
    error: ElectronError,
  });

export const ElectronRpc = RpcGroup.make(
  electronRpc("configure-screen-capture"),
  electronRpc("configure-cake-chat-overlay"),
  electronRpc("show-cake-chat-overlay"),
  electronRpc("hide-cake-chat-overlay"),
  electronRpc("resize-cake-chat-overlay"),
  electronRpc("show-main-window"),
  electronRpc("open-artifact-window"),
  electronRpc("start-screen-capture"),
  electronRpc("screen-capture-state"),
  electronRpc("copy-screen-capture"),
  electronRpc("copy-image"),
  electronRpc("finish-screen-capture"),
  electronRpc("respond-screen-capture-attachment"),
  electronRpc("choose-project"),
  electronRpc("open-external-url"),
  electronRpc("open-linked-file"),
  electronRpc("show-notification"),
  electronRpc("show-transcript-selection-context-menu"),
  electronRpc("show-composer-context-menu"),
  electronRpc("show-session-context-menu"),
  electronRpc("show-project-context-menu"),
  electronRpc("show-browser-menu"),
  electronRpc("set-fullscreen-surface-open"),
  Rpc.make("electron.observeSurfaceEvents", { success: surfaceEventSchema, stream: true }),
);
