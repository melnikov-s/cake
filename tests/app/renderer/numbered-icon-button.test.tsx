/**
 * @vitest-environment jsdom
 */
import { act, createRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NumberedIconButton } from "../../../src/renderer/components/ui/numbered-icon-button";
import { ArtifactIcon } from "../../../src/renderer/components/ui/icons";
import {
  Popover,
  PopoverContent,
  PopoverNumberedIconTrigger,
} from "../../../src/renderer/components/ui/popover";

afterEach(cleanup);

describe("NumberedIconButton", () => {
  it.each([
    [1, "1"],
    [99, "99"],
    [100, "99+"],
  ])("shows count %i as %s without changing the accessible name", (count, shown) => {
    render(
      <NumberedIconButton count={count} tooltip={`${count} artifacts`}>
        <ArtifactIcon />
      </NumberedIconButton>,
    );
    const button = screen.getByRole("button", { name: `${count} artifacts` });
    expect(button.textContent).toBe(shown);
    expect(screen.getByText(shown).closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it.each([
    [0, ""],
    [1, "1"],
    [100, "99+"],
  ])("shows inline count %s as %j without changing the accessible name", (count, shown) => {
    render(
      <NumberedIconButton
        count={count}
        countPlacement="inline"
        tooltip={`Review changes · ${count} commits`}
      >
        <ArtifactIcon />
      </NumberedIconButton>,
    );
    const button = screen.getByRole("button", { name: `Review changes · ${count} commits` });
    expect(button.textContent).toBe(shown);
    if (shown) expect(screen.getByText(shown).closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it("shows the plain icon for zero", () => {
    render(
      <NumberedIconButton count={0} tooltip="0 artifacts">
        <ArtifactIcon />
      </NumberedIconButton>,
    );
    const button = screen.getByRole("button", { name: "0 artifacts" });
    expect(button.textContent).toBe("");
  });

  it("omits an unknown count, forwards refs and retains disabled and pressed behavior", () => {
    const ref = createRef<HTMLButtonElement>();
    const click = vi.fn();
    render(
      <NumberedIconButton
        ref={ref}
        tooltip="Review changes"
        disabled
        aria-pressed
        pressedAppearance="subtle"
        onClick={click}
      >
        <ArtifactIcon />
      </NumberedIconButton>,
    );
    const button = screen.getByRole("button", { name: "Review changes" });
    expect(button.textContent).toBe("");
    expect(ref.current).toBe(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(click).not.toHaveBeenCalled();
  });

  it("preserves count meaning supplied as an accessible description", () => {
    render(
      <NumberedIconButton count={3} tooltip="To-do" aria-description="3 open to-dos">
        <ArtifactIcon />
      </NumberedIconButton>,
    );
    const button = screen.getByRole("button", { name: "To-do" });
    expect(button.getAttribute("aria-description")).toBe("3 open to-dos");
    expect(screen.getByText("3").closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it("retains tooltip text and click handling", () => {
    vi.useFakeTimers();
    try {
      const click = vi.fn();
      render(
        <NumberedIconButton count={4} tooltip="Artifacts" ariaLabel="4 artifacts" onClick={click}>
          <ArtifactIcon />
        </NumberedIconButton>,
      );
      const button = screen.getByRole("button", { name: "4 artifacts" });
      fireEvent.click(button);
      expect(click).toHaveBeenCalledOnce();
      fireEvent.mouseOver(button);
      act(() => vi.advanceTimersByTime(120));
      expect(screen.getByRole("tooltip").textContent).toBe("Artifacts");
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves popover trigger semantics and respects prevented opening", () => {
    const click = vi.fn();
    render(
      <Popover>
        <PopoverNumberedIconTrigger count={35} tooltip="35 artifacts" onClick={click}>
          <ArtifactIcon />
        </PopoverNumberedIconTrigger>
        <PopoverContent aria-label="Artifacts">Contents</PopoverContent>
      </Popover>,
    );
    const button = screen.getByRole("button", { name: "35 artifacts" });
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(click).toHaveBeenCalledOnce();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(button.getAttribute("aria-controls")!)?.textContent).toBe(
      "Contents",
    );
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    click.mockImplementation((event) => event.preventDefault());
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });
});
