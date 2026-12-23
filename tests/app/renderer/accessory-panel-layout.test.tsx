// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AccessoryPanelLayout } from "../../../src/renderer/components/ui/accessory-panel-layout";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shows the replacement header only while covering the parent, without remounting the panel", () => {
  let width = 1200;
  let resize = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(update: () => void) {
        resize = update;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, width, 600),
  );
  vi.stubGlobal(
    "DOMRect",
    globalThis.DOMRect ??
      class {
        constructor(
          readonly x: number,
          readonly y: number,
          readonly width: number,
          readonly height: number,
        ) {}
      },
  );
  render(
    <AccessoryPanelLayout
      open
      width={400}
      resizeLabel="Resize"
      replacementHeader={<span>Project title</span>}
      panel={<input aria-label="Reply" />}
      onWidthChange={() => {}}
    >
      Parent
    </AccessoryPanelLayout>,
  );
  const reply = screen.getByRole("textbox", { name: "Reply" });
  expect(screen.queryByText("Project title")).toBeNull();

  width = 400;
  act(() => resize());
  expect(screen.getByText("Project title")).toBeDefined();
  expect(screen.getByRole("textbox", { name: "Reply" })).toBe(reply);

  width = 1200;
  act(() => resize());
  expect(screen.queryByText("Project title")).toBeNull();
  expect(screen.getByRole("textbox", { name: "Reply" })).toBe(reply);
});
