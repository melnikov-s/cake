/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type { WidgetAttachment } from "../../../src/contracts/widgets/widget-attachment";
import type { Client } from "../../../src/renderer/client/Client";
import { widgetInstance } from "../helpers/widget-instance";
import {
  editorLease,
  editorSessionId,
  renderEmbeddedEditor,
} from "./embedded-editor-workflow-fixture";

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  // Every element fills the window, so a zone exists for each pane that is in the document.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ width: 800, height: 600 }),
  );
  Object.defineProperty(SVGElement.prototype, "getBBox", {
    configurable: true,
    value: () => ({ x: 0, y: 0, width: 24, height: 24 }),
  });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(SVGElement.prototype, "getBBox");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["Browser", "VS Code"])(
  "offers a dragged widget the chat edges and the Workspace beside %s",
  async (mode) => {
    const { revision, detail } = widgetInstance();
    const browserState = {
      sessionId: editorSessionId,
      url: "https://example.com/",
      title: "Example",
      loading: false,
      canGoBack: false,
      canGoForward: false,
      inspecting: false,
    };
    const attachWidget = vi.fn<Client["application"]["attachWidget"]>(async () => undefined);
    using fixture = renderEmbeddedEditor({
      vscode: { open: async () => editorLease("a") },
      browser: { open: async () => browserState, updateBounds: async () => browserState },
      application: { attachWidget },
      artifacts: { detail: async () => detail, readExact: async () => revision },
      inlineWidgets: {
        open: async () => ({ token: "token", url: "cake-widget://document/token" }),
      },
      widgetUpdates: { events: () => () => undefined, poll: () => () => undefined },
    });
    const widget: WidgetAttachment = {
      id: "monitor",
      lineageId: revision.lineageId,
      target: { kind: "global" },
      slot: "tab",
      order: 0,
      hidden: false,
    };
    act(() =>
      fixture.root.widgetAttachmentStore.applyApplicationState(1, {
        ...defaultApplicationState(),
        widgetAttachments: [widget],
      }),
    );
    await fixture.user.click(screen.getByRole("button", { name: mode }));
    act(() => fixture.root.workspaceNavigatorStore.showWidget(widget.id));
    const handle = await screen.findByRole("button", { name: "Move Fixture widget" });

    fireEvent.pointerDown(handle.querySelector("svg")!, { button: 0, clientX: 400, clientY: 10 });
    fireEvent.pointerMove(window, { buttons: 1, clientX: 790, clientY: 300 });
    const zones = [...document.querySelectorAll("[data-widget-drop-target]")];
    expect(zones.map((zone) => zone.textContent)).toEqual([
      "Chat, top",
      "Chat, bottom",
      "Chat, left",
      "Chat, right",
      "Workspace",
    ]);
    fireEvent.pointerUp(window, { clientX: 790, clientY: 300 });
    await waitFor(() =>
      expect(attachWidget.mock.calls[0]?.[0]).toMatchObject({ id: "monitor", slot: "right" }),
    );
  },
);
