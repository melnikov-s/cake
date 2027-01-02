/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IconButton } from "../../../src/renderer/components/ui/icon-button";
import { TooltipLayer, useTooltip } from "../../../src/renderer/components/ui/tooltip";

/** jsdom has none. */
class PenOrFingerEvent extends MouseEvent {
  readonly pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerType = init.pointerType ?? "";
  }
}

let target: HTMLButtonElement;
beforeEach(() => {
  vi.stubGlobal("PointerEvent", PenOrFingerEvent);
  vi.useFakeTimers();
  target = document.createElement("button");
  document.body.append(target);
});
afterEach(() => {
  cleanup();
  target.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const dismissals = [
  ["ancestor scroll", () => document.body.dispatchEvent(new Event("scroll"))],
  ["window resize", () => window.dispatchEvent(new Event("resize"))],
  ["window blur", () => window.dispatchEvent(new Event("blur"))],
  ["Escape", () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))],
] as const;

for (const [name, dismiss] of dismissals) {
  it.each([false, true])(`dismisses ${name} while visible=%s without resurrection`, (visible) => {
    const hook = renderHook(() => useTooltip());
    act(() => hook.result.current.show(target));
    if (visible) {
      act(() => vi.advanceTimersByTime(120));
      expect(hook.result.current.anchor).toBe(target);
    }
    act(dismiss);
    expect(hook.result.current.anchor).toBeNull();
    act(() => vi.advanceTimersByTime(500));
    expect(hook.result.current.anchor).toBeNull();
    // Dismissal does not disable legitimate subsequent hover/focus reveals.
    act(() => hook.result.current.show(target));
    act(() => vi.advanceTimersByTime(120));
    expect(hook.result.current.anchor).toBe(target);
  });
}

it.each([false, true])(
  "dismisses removed anchors while visible=%s even when the hook survives",
  async (visible) => {
    const hook = renderHook(() => useTooltip());
    act(() => hook.result.current.show(target));
    if (visible) act(() => vi.advanceTimersByTime(120));
    await act(async () => {
      target.remove();
      await Promise.resolve();
    });
    expect(hook.result.current.anchor).toBeNull();
    act(() => vi.advanceTimersByTime(500));
    expect(hook.result.current.anchor).toBeNull();
  },
);

it("shows only the newest tooltip when the pointer rests on one button and another gets focus", () => {
  const hovered = renderHook(() => useTooltip());
  const focused = renderHook(() => useTooltip());
  act(() => hovered.result.current.show(target));
  act(() => vi.advanceTimersByTime(120));
  act(() => focused.result.current.show(target));
  expect(hovered.result.current.anchor).toBe(target);
  act(() => vi.advanceTimersByTime(120));
  expect(hovered.result.current.anchor).toBeNull();
  expect(focused.result.current.anchor).toBe(target);
  act(() => hovered.result.current.hide());
  expect(focused.result.current.anchor).toBe(target);
});

it("replaces a pending target without retaining the old target's timer or observer", async () => {
  const hook = renderHook(() => useTooltip());
  const replacement = document.createElement("button");
  document.body.append(replacement);
  try {
    act(() => hook.result.current.show(target));
    act(() => vi.advanceTimersByTime(60));
    act(() => hook.result.current.show(replacement));
    await act(async () => {
      target.remove();
      await Promise.resolve();
    });
    act(() => vi.advanceTimersByTime(60));
    expect(hook.result.current.anchor).toBeNull();
    act(() => vi.advanceTimersByTime(60));
    expect(hook.result.current.anchor).toBe(replacement);
  } finally {
    replacement.remove();
  }
});

it("cancels pending work and releases active listeners on disable and unmount", () => {
  const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
  const remove = vi.spyOn(window, "removeEventListener");
  const hook = renderHook(({ enabled }) => useTooltip(enabled), {
    initialProps: { enabled: true },
  });
  act(() => hook.result.current.show(target));
  hook.rerender({ enabled: false });
  act(() => vi.advanceTimersByTime(120));
  expect(hook.result.current.anchor).toBeNull();
  expect(disconnect).toHaveBeenCalledTimes(1);
  hook.rerender({ enabled: true });
  act(() => hook.result.current.show(target));
  hook.unmount();
  expect(vi.getTimerCount()).toBe(0);
  expect(disconnect).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenCalledWith("scroll", expect.any(Function), true);
  expect(remove).toHaveBeenCalledWith("blur", expect.any(Function));
});

const shown = () => {
  act(() => vi.advanceTimersByTime(200));
  return screen.queryAllByRole("tooltip").map((tooltip) => tooltip.textContent);
};
const point = (element: Element, pointerType = "pen", buttons = 0) =>
  fireEvent.pointerOver(element, { pointerType, buttons });

it("shows the tooltip of an element to a pencil and a mouse, but not to a finger or a drag", () => {
  render(
    <>
      <TooltipLayer />
      <span role="img" aria-label="Running" data-tooltip="Running">
        <svg />
      </span>
    </>,
  );
  const icon = screen.getByRole("img");
  point(icon, "touch");
  fireEvent.pointerDown(icon, { pointerType: "touch" });
  expect(shown()).toEqual([]);
  point(icon, "mouse", 1);
  expect(shown()).toEqual([]);
  for (const pointerType of ["pen", "mouse"]) {
    point(icon.querySelector("svg")!, pointerType);
    expect(shown()).toEqual(["Running"]);
    fireEvent.pointerOut(icon, { pointerType, relatedTarget: null });
    expect(shown()).toEqual([]);
  }
  point(icon);
  fireEvent.pointerDown(icon, { pointerType: "pen" });
  expect(shown()).toEqual([]);
});

it("shows a text in full only if something cuts it, and follows a change", async () => {
  render(
    <>
      <TooltipLayer />
      <div data-tooltip="A long title">
        <span style={{ overflow: "hidden" }}>A long title</span>
      </div>
    </>,
  );
  const words = screen.getByText("A long title");
  point(words);
  expect(shown()).toEqual([]);
  fireEvent.pointerOut(words, { relatedTarget: null });
  // jsdom has no layout.
  vi.spyOn(words, "scrollWidth", "get").mockReturnValue(200);
  point(words);
  expect(shown()).toEqual(["A long title"]);
  await act(async () => words.parentElement!.setAttribute("data-tooltip", "Another title"));
  expect(shown()).toEqual(["Another title"]);
});

it("shows the tooltip of a control inside a row, and of the row again beside it", () => {
  render(
    <>
      <TooltipLayer />
      <div data-tooltip="Waits until 9:00">
        <p>Message</p>
        <IconButton tooltip="Cancel">
          <i data-tooltip="Icon" />
        </IconButton>
      </div>
    </>,
  );
  const row = screen.getByText("Message");
  const button = screen.getByRole("button", { name: "Cancel" });
  const icon = button.firstElementChild!;
  // In the order in which browsers send them.
  const move = (from: Element, to: Element) => {
    point(to);
    fireEvent.mouseOut(from, { relatedTarget: to });
    fireEvent.mouseOver(to, { relatedTarget: from });
  };
  move(document.body, icon);
  expect(shown()).toEqual(["Cancel"]);
  move(icon, row);
  expect(shown()).toEqual(["Waits until 9:00"]);
  move(row, button);
  expect(shown()).toEqual(["Cancel"]);
  move(button, icon);
  expect(shown()).toEqual(["Cancel"]);
});

it("shows the tooltip with the keyboard focus, but not in a field that a finger tapped", () => {
  render(
    <>
      <TooltipLayer />
      <input data-tooltip="The base branch" />
    </>,
  );
  const field = screen.getByRole("textbox");
  fireEvent.keyDown(document.body, { key: "a" });
  fireEvent.pointerDown(field, { pointerType: "touch" });
  act(() => field.focus());
  expect(shown()).toEqual([]);
  act(() => field.blur());
  fireEvent.keyDown(document.body, { key: "Tab" });
  act(() => field.focus());
  expect(shown()).toEqual(["The base branch"]);
  act(() => field.blur());
  expect(shown()).toEqual([]);
});

it("takes over the native tooltips of libraries and keeps what screen readers say", () => {
  render(
    <>
      <TooltipLayer />
      <div
        dangerouslySetInnerHTML={{
          __html: `<button title="Copy table"><svg></svg></button><abbr title="Domain name">DNS</abbr>`,
        }}
      />
    </>,
  );
  const button = screen.getByRole("button", { name: "Copy table" });
  point(button);
  expect(shown()).toEqual(["Copy table"]);
  expect(button.hasAttribute("title")).toBe(false);
  expect(screen.getByRole("button", { name: "Copy table" })).toBe(button);
  const term = screen.getByText("DNS");
  point(term);
  expect(shown()).toEqual(["Domain name"]);
  expect(term.hasAttribute("title")).toBe(false);
  expect(term.getAttribute("aria-description")).toBe("Domain name");
});

it("puts a tooltip beside a trigger that has a native view below it and no room above", () => {
  render(
    <>
      <TooltipLayer />
      <div data-tooltip-placement="above">
        <button type="button" data-tooltip="VS Code">
          Code
        </button>
      </div>
    </>,
  );
  const button = screen.getByText("Code");
  const at = (y: number) =>
    vi.spyOn(button, "getBoundingClientRect").mockReturnValue(new DOMRect(0, y, 60, 24));
  at(5);
  point(button);
  expect(shown()).toEqual(["VS Code"]);
  expect(screen.getByRole("tooltip").style.left).toBe("66px");
  fireEvent.pointerOut(button, { relatedTarget: null });
  at(100);
  point(button);
  expect(shown()).toEqual(["VS Code"]);
  expect(screen.getByRole("tooltip").style.top).toBe("94px");
});
