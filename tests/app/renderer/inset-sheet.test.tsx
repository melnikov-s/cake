/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { InsetSheet } from "../../../src/renderer/components/ui/inset-sheet";
import { Button } from "../../../src/renderer/components/ui/button";
import { DialogBackdrop } from "../../../src/renderer/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../../src/renderer/components/ui/popover";

afterEach(cleanup);

const sheet = (count = 2, content: ReactNode = <Button>Open item</Button>) => (
  <InsetSheet name={`${count} waiting`} label="Waiting" trigger={count}>
    {() => content}
  </InsetSheet>
);
const page = (count = 2) => (
  <>
    {sheet(count)}
    <textarea aria-label="Composer" />
    <p>Transcript</p>
  </>
);
const trigger = () => screen.getByRole("button", { name: /waiting$/ });
const region = () => screen.queryByRole("region", { name: "Waiting" });
const composer = () => screen.getByRole<HTMLTextAreaElement>("textbox");

it("opens with a click, Enter or Space, and Escape inside it returns to its button", async () => {
  const user = userEvent.setup();
  render(page());
  expect(trigger().ariaExpanded).toBe("false");
  await user.click(trigger());
  expect(region()?.id).toBe(trigger().getAttribute("aria-controls"));
  await user.click(trigger());
  expect(region()).toBeNull();
  await user.keyboard("{Enter}");
  expect(region()).toBeTruthy();
  await user.keyboard(" ");
  expect(region()).toBeNull();
  await user.keyboard("{Enter}");
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open item" }));
  await user.keyboard("{Escape}");
  expect(region()).toBeNull();
  expect(document.activeElement).toBe(trigger());
  // Escape in the message box belongs to the message box.
  await user.keyboard("{Enter}");
  composer().focus();
  await user.keyboard("Unsent draft{Escape}");
  expect(region()).toBeTruthy();
  expect(composer().value).toBe("Unsent draft");
});

it("keeps its state and the focus while its number changes, and comes back closed", async () => {
  const user = userEvent.setup();
  const view = render(page());
  composer().focus();
  view.rerender(page(7));
  expect(region()).toBeNull();
  expect(document.activeElement).toBe(composer());
  await user.click(trigger());
  view.rerender(page(3));
  expect(region()).toBeTruthy();
  view.rerender(<p>Nothing waits</p>);
  view.rerender(page(1));
  expect(region()).toBeNull();
});

/** jsdom has no PointerEvent. */
const pointer = (target: Element, type: string, pointerType: "touch" | "mouse") =>
  fireEvent(target, Object.assign(new MouseEvent(type, { bubbles: true }), { pointerType }));

it("closes on a finished click or tap outside, which still does its own work", async () => {
  const user = userEvent.setup();
  const follow = vi.fn();
  render(
    <>
      {page()}
      <button onClick={follow}>Link</button>
      <InsetSheet name="Other" label="Other list" trigger="Other">
        {() => "Other items"}
      </InsetSheet>
    </>,
  );
  await user.click(trigger());
  await user.click(composer());
  expect(region()).toBeNull();
  expect(document.activeElement).toBe(composer());
  await user.click(trigger());
  await user.click(screen.getByRole("button", { name: "Link" }));
  expect(follow).toHaveBeenCalledOnce();
  expect(region()).toBeNull();
  expect(document.activeElement).not.toBe(trigger());
  // Another list takes its place.
  await user.click(trigger());
  await user.click(screen.getByRole("button", { name: "Other" }));
  expect(region()).toBeNull();
  expect(screen.getByRole("region", { name: "Other list" })).toBeTruthy();

  // iOS sends no click for a tap on plain text.
  const transcript = screen.getByText("Transcript");
  await user.click(trigger());
  pointer(transcript, "pointerdown", "touch");
  pointer(transcript, "pointerup", "touch");
  expect(region()).toBeNull();
});

it("stays open for scrolling, keys and the window losing focus", async () => {
  const user = userEvent.setup();
  const send = vi.fn();
  render(
    <>
      {page()}
      <button onClick={send}>Send</button>
    </>,
  );
  // A click outside comes first, so that later keys cannot be taken for one.
  await user.click(composer());
  await user.click(trigger());
  const transcript = screen.getByText("Transcript");
  // A finger that scrolls ends in pointercancel; a dragged scrollbar sends no click.
  pointer(transcript, "pointerdown", "touch");
  pointer(transcript, "pointercancel", "touch");
  pointer(transcript, "pointerdown", "mouse");
  pointer(transcript, "pointerup", "mouse");
  fireEvent.wheel(transcript);
  fireEvent.scroll(transcript);
  fireEvent.blur(window);
  composer().focus();
  await user.keyboard("Hello");
  // Enter on a button is a click without a pointer.
  screen.getByRole("button", { name: "Send" }).focus();
  await user.keyboard("{Enter}");
  expect(send).toHaveBeenCalledOnce();
  expect(region()).toBeTruthy();
});

it("counts popovers and dialogs opened from the list as part of it", async () => {
  const user = userEvent.setup();
  const content = (
    <Popover>
      <PopoverTrigger>Read</PopoverTrigger>
      <PopoverContent aria-label="Message">
        <Button>Copy</Button>
      </PopoverContent>
    </Popover>
  );
  const withDialog = (dialog: boolean) => (
    <>
      {sheet(2, content)}
      {/* Some dialogs are opened from a list and mounted by the app. */}
      {dialog && (
        <DialogBackdrop aria-label="History">
          <Button>Older</Button>
        </DialogBackdrop>
      )}
    </>
  );
  const view = render(withDialog(false));
  await user.click(trigger());
  await user.click(screen.getByRole("button", { name: "Read" }));
  await user.click(screen.getByRole("button", { name: "Copy" }));
  expect(region()).toBeTruthy();
  // The first Escape closes only what is on top.
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Message" })).toBeNull();
  expect(region()).toBeTruthy();
  view.rerender(withDialog(true));
  await user.click(screen.getByRole("button", { name: "Older" }));
  await user.click(screen.getByRole("dialog", { name: "History" }));
  expect(region()).toBeTruthy();
});
