import { Option, Schema } from "effect";
import { useLayoutEffect, type RefObject } from "react";
import {
  decodeWidgetActions,
  decodeWidgetChatMessage,
  decodeWidgetViewTools,
  WidgetViewMessage,
  widgetViewInputError,
} from "../../contracts/widgets/widget-view";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import type { WidgetViewStore } from "../stores/WidgetViewStore";

const decodeMessage = Schema.decodeUnknownOption(WidgetViewMessage);

/** Connects one widget frame's buttons, tools, dictation and messages to its view. */
export function useWidgetView(
  frame: RefObject<HTMLIFrameElement | null>,
  token: string | undefined,
  view: WidgetViewStore | undefined,
) {
  useLayoutEffect(() => {
    const element = frame.current;
    if (!token || !view || !element) return;
    const post = (type: string, value: JsonValue) =>
      element.contentWindow?.postMessage({ source: "cake-artifact-host", token, type, value }, "*");
    const answer = async (id: string, run: () => JsonValue | void | Promise<JsonValue | void>) => {
      try {
        post("call-result", { id, ok: true, result: (await run()) ?? null });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        post("call-result", { id, ok: false, error: message });
      }
    };
    // Every document of this frame announces itself before it loads. One that did not is not ours.
    let announced = false;
    const loaded = () => {
      if (!announced) view.documentGone();
      announced = false;
    };
    const receive = (event: MessageEvent) => {
      if (!event.source || event.source !== element.contentWindow) return;
      const parsed = decodeMessage(event.data);
      if (Option.isNone(parsed) || parsed.value.token !== token) return;
      const message = parsed.value;
      switch (message.type) {
        case "view-opened":
          announced = true;
          view.documentOpened();
          return;
        case "view-action-failed":
          view.actionFailed(message.value.id, message.value.error);
          return;
        case "view-actions": {
          const { id, actions } = message.value;
          const decoded = decodeWidgetActions(actions);
          void answer(id, () => {
            if (decoded._tag === "Failure")
              throw new Error(widgetViewInputError("actions", decoded.failure));
            view.setActions(decoded.success);
          });
          return;
        }
        case "view-tools": {
          const { id, tools } = message.value;
          const decoded = decodeWidgetViewTools(tools);
          void answer(id, () => {
            if (decoded._tag === "Failure")
              throw new Error(widgetViewInputError("tools", decoded.failure));
            view.setTools(decoded.success);
          });
          return;
        }
        case "view-tool-result":
          view.toolAnswered(message.value);
          return;
        case "view-dictation": {
          const { id, action } = message.value;
          void answer(id, () => view.control(action));
          return;
        }
        case "view-voice-mode":
          void answer(message.value.id, () => view.startConversation());
          return;
        case "view-voice-mode-hold":
          view.conversation?.hold(message.value);
          return;
        case "view-voice-mode-turn":
          view.conversation?.turnAnswered(message.value);
          return;
        case "view-fullscreen":
          void answer(message.value.id, () => view.openFullscreen());
          return;
        case "view-send": {
          const decoded = decodeWidgetChatMessage(message.value.message);
          void answer(message.value.id, () => {
            if (decoded._tag === "Failure")
              throw new Error(widgetViewInputError("message", decoded.failure));
            return view.send(decoded.success);
          });
        }
      }
    };
    const disconnect = view.connect(post);
    window.addEventListener("message", receive);
    element.addEventListener("load", loaded);
    return () => {
      window.removeEventListener("message", receive);
      element.removeEventListener("load", loaded);
      disconnect();
    };
  }, [frame, token, view]);
}
