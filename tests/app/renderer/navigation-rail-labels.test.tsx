/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NavigationRail } from "../../../src/renderer/components/ui/navigation-rail";
import { IconButton } from "../../../src/renderer/components/ui/icon-button";

let canHover = true;
let mediaChanged: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  canHover = true;
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return canHover;
    },
    addEventListener: (_: string, listener: () => void) => {
      mediaChanged = listener;
    },
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function rail(autoHide = false, revealed = false) {
  return (
    <NavigationRail
      label="Navigation"
      autoHide={autoHide}
      revealed={revealed}
      onOverlayRightChange={() => {}}
      header={
        <IconButton tooltip="Cake Chat" label="Cake Chat">
          icon
        </IconButton>
      }
      footer={
        <IconButton tooltip="Settings" label="Settings">
          icon
        </IconButton>
      }
    >
      <IconButton tooltip="Project" label="Project">
        icon
      </IconButton>
      <IconButton tooltip="Unlabeled utility">icon</IconButton>
    </NavigationRail>
  );
}

it("shares actual hover/focus disclosure, retaining expansion between child focus targets", () => {
  render(rail());
  const nav = screen.getByRole("navigation");
  expect(nav.dataset.labelsVisible).toBe("false");
  fireEvent.mouseEnter(nav);
  expect(nav.dataset.labelsVisible).toBe("true");
  fireEvent.focus(screen.getByRole("button", { name: "Cake Chat" }));
  fireEvent.mouseLeave(nav);
  expect(nav.dataset.labelsVisible).toBe("true");
  fireEvent.blur(screen.getByRole("button", { name: "Cake Chat" }), {
    relatedTarget: screen.getByRole("button", { name: "Settings" }),
  });
  expect(nav.dataset.labelsVisible).toBe("true");
  fireEvent.blur(screen.getByRole("button", { name: "Settings" }));
  expect(nav.dataset.labelsVisible).toBe("false");
});

it("collapses after a clicked rail action keeps focus and the pointer leaves", () => {
  render(rail());
  const nav = screen.getByRole("navigation");
  const action = screen.getByRole("button", { name: "Project" });
  fireEvent.mouseEnter(nav);
  // A press focuses the clicked button before its release, as Chromium does.
  fireEvent.pointerDown(action);
  fireEvent.focus(action);
  fireEvent.pointerUp(window);
  fireEvent.mouseLeave(nav);
  expect(nav.dataset.expanded).toBe("false");
  expect(nav.dataset.labelsVisible).toBe("false");
});

it("ends hover when the pointer enters outside content without a rail leave event", () => {
  // Activating a rail control can replace the hovered node; Chromium then sends the rail no
  // pointerleave/mouseleave, which left a Dynamic rail expanded over the conversation.
  render(
    <>
      {rail()}
      <main>Conversation</main>
    </>,
  );
  const nav = screen.getByRole("navigation");
  fireEvent.pointerEnter(nav);
  fireEvent.mouseEnter(nav);
  expect(nav.dataset.expanded).toBe("true");
  fireEvent.pointerOver(screen.getByRole("button", { name: "Project" }));
  expect(nav.dataset.expanded).toBe("true");
  fireEvent.pointerOver(screen.getByRole("main"));
  expect(nav.dataset.expanded).toBe("false");
});

it("keeps icon-only tooltips on non-hover input and cancels them when disclosure changes", () => {
  canHover = false;
  render(rail());
  const nav = screen.getByRole("navigation");
  const project = screen.getByRole("button", { name: "Project" });
  fireEvent.mouseEnter(project);
  act(() => vi.advanceTimersByTime(120));
  expect(nav.dataset.labelsVisible).toBe("false");
  expect(screen.getByRole("tooltip").textContent).toBe("Project");
  act(() => {
    canHover = true;
    mediaChanged();
  });
  expect(nav.dataset.labelsVisible).toBe("true");
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.mouseEnter(screen.getByRole("button", { name: "Unlabeled utility" }));
  act(() => vi.advanceTimersByTime(120));
  expect(screen.getByRole("tooltip").textContent).toBe("Unlabeled utility");
});

it("recognizes edge-revealed auto-hide rails without any fullscreen dependency", () => {
  const view = render(rail(true));
  expect(screen.getByRole("navigation").dataset.labelsVisible).toBe("false");
  view.rerender(rail(true, true));
  expect(screen.getByRole("navigation").dataset.labelsVisible).toBe("true");
});

/** jsdom has no PointerEvent, and React takes a plain event without `relatedTarget` for an entry. */
const moveBetweenControls = () =>
  act(() => {
    screen.getByRole("button", { name: "Project" }).dispatchEvent(
      new MouseEvent("pointerover", {
        bubbles: true,
        relatedTarget: screen.getByRole("button", { name: "Cake Chat" }),
      }),
    );
  });

it("expands again under a pointer that stayed on the rail while the window lost focus", () => {
  render(rail());
  const nav = screen.getByRole("navigation");
  fireEvent.pointerEnter(nav);
  expect(nav.dataset.labelsVisible).toBe("true");
  fireEvent.blur(window);
  expect(nav.dataset.labelsVisible).toBe("false");
  // The pointer never left, so the browser reports a move between controls and no new entry.
  moveBetweenControls();
  expect(nav.dataset.labelsVisible).toBe("true");
});

it("stays collapsed after Escape until the pointer leaves the rail", () => {
  render(
    <>
      {rail()}
      <main />
    </>,
  );
  const nav = screen.getByRole("navigation");
  fireEvent.pointerEnter(nav);
  fireEvent.keyDown(document, { key: "Escape" });
  moveBetweenControls();
  expect(nav.dataset.labelsVisible).toBe("false");
  fireEvent.pointerOver(screen.getByRole("main"));
  fireEvent.pointerOver(screen.getByRole("button", { name: "Project" }));
  expect(nav.dataset.labelsVisible).toBe("true");
});
