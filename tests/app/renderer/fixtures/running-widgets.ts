import { createRequire } from "node:module";
import { act, waitFor } from "@testing-library/react";
import { openedWidgetDocument } from "../../../../src/services/widgets/inline-widget-document-registry";
import {
  compileInlineWidget,
  type CompiledInlineWidgetDocument,
} from "../../../../src/services/widgets/inline-widget-service";

interface WidgetWindow extends Window {
  MessageEvent: typeof MessageEvent;
}
// SAFETY: jsdom's documented public constructor; the package has no installed declarations.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    html: string,
    options: { runScripts: "dangerously"; beforeParse(window: WidgetWindow): void },
  ) => { window: WidgetWindow };
};

/** The document of a frame has its own time origin. */
const FRAME_ORIGIN = 4_321;

/**
 * Runs the compiled page of a widget with Cake's real bridge, and carries messages between it and
 * the frame that Cake mounted for it. jsdom does not load the frame's address by itself.
 */
export function runningWidgets(widget: string | (() => Promise<CompiledInlineWidgetDocument>)) {
  const documents = new Map<string, string>();
  const windows: WidgetWindow[] = [];
  const open = async () => {
    const compiled =
      typeof widget === "string"
        ? await compileInlineWidget("html", widget, "artifact")
        : await widget();
    const { token } = compiled;
    documents.set(token, openedWidgetDocument(compiled));
    return { token, url: `cake-widget://document/${token}` };
  };
  /** Loads the page in its frame, also a second time as after a reload. */
  const load = async (frame: HTMLIFrameElement) => {
    const token = /[0-9a-f-]{36}/.exec(frame.src)![0];
    const target = frame.contentWindow!;
    const { window } = new JSDOM(documents.get(token)!, {
      runScripts: "dangerously",
      beforeParse(page) {
        Object.assign(page, {
          Blob,
          File,
          CSS: { supports: () => true },
          ResizeObserver: class {
            observe() {}
            disconnect() {}
          },
          postMessage: (data: unknown) =>
            void act(() => {
              globalThis.window.dispatchEvent(
                new MessageEvent("message", { source: target, data }),
              );
            }),
        });
        Object.defineProperty(page, "performance", {
          value: { now: () => performance.now() + FRAME_ORIGIN },
        });
      },
    });
    windows.push(window);
    target.postMessage = (data: unknown) => {
      window.dispatchEvent(
        new window.MessageEvent("message", { source: window, data: structuredClone(data) }),
      );
    };
    await act(async () => {
      frame.dispatchEvent(new Event("load"));
    });
    return window;
  };
  return {
    open,
    load,
    /** The page in the frame that Cake shows inside `container`. */
    async within(container: HTMLElement) {
      const frame = await waitFor(() => {
        const found = container.querySelector<HTMLIFrameElement>("iframe");
        if (!found?.src) throw new Error("Cake shows no widget yet");
        return found;
      });
      return { frame, page: await load(frame) };
    },
    close: () => windows.splice(0).forEach((window) => window.close()),
  };
}
