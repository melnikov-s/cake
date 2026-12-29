/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { LegendListRef } from "@legendapp/list/react";
import { useTranscriptFollow } from "../../../src/renderer/lib/transcript-follow";

afterEach(cleanup);

function fakeList() {
  let following = false;
  const listeners = new Set<(following: boolean) => void>();
  // SAFETY: the follow hook only calls these.
  return {
    cancelScroll: vi.fn(),
    anchorVisibleContent: vi.fn(),
    scrollToEnd: vi.fn(async () => undefined),
    getState: () => ({
      isFollowingEnd: following,
      listen: (_event: string, listener: (following: boolean) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
    async setFollowing(value: boolean) {
      following = value;
      for (const listener of listeners) listener(value);
    },
  } as unknown as LegendListRef & { setFollowing(value: boolean): Promise<void> };
}

function Transcript({ list }: { list: LegendListRef }) {
  const ref = useRef<LegendListRef | null>(list);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const follow = useTranscriptFollow({
    list: ref,
    scroller,
    paused: false,
    initiallyFollowing: true,
  });
  return (
    <div ref={setScroller} data-testid="scroller">
      <output>{follow.maintainScrollAtEnd ? "following" : "released"}</output>
      <button type="button" aria-expanded="false">
        Long report
      </button>
      <button type="button" aria-expanded="true">
        Open report
      </button>
      <details>
        <summary>Long details</summary>
      </details>
      <details data-slot="activity-group">
        <summary>Work log</summary>
        <button type="button" aria-expanded="false">
          Thinking
        </button>
      </details>
    </div>
  );
}

it("stops following when the reader expands a disclosure, so its header stays in place", () => {
  const list = fakeList();
  render(<Transcript list={list} />);
  expect(screen.getByRole("status")).toHaveProperty("textContent", "following");
  act(() => fireEvent.click(screen.getByRole("button", { name: "Long report" })));
  expect(screen.getByRole("status")).toHaveProperty("textContent", "released");
  expect(list.cancelScroll).toHaveBeenCalledOnce();
  // Also when it is inside a long item that starts above the view, and when it closes again.
  expect(list.anchorVisibleContent).toHaveBeenCalledOnce();
  act(() => fireEvent.click(screen.getByRole("button", { name: "Open report" })));
  expect(list.anchorVisibleContent).toHaveBeenCalledTimes(2);
});

it("stops following when the reader opens a details summary", () => {
  render(<Transcript list={fakeList()} />);
  act(() => fireEvent.click(screen.getByText("Long details")));
  expect(screen.getByRole("status")).toHaveProperty("textContent", "released");
});

it("keeps following when the reader opens a bounded Work log or a disclosure inside it", () => {
  const list = fakeList();
  render(<Transcript list={list} />);
  act(() => fireEvent.click(screen.getByText("Work log")));
  act(() => fireEvent.click(screen.getByRole("button", { name: "Thinking" })));
  expect(screen.getByRole("status")).toHaveProperty("textContent", "following");
  expect(list.cancelScroll).not.toHaveBeenCalled();
});

it("keeps following when the reader collapses content", () => {
  render(<Transcript list={fakeList()} />);
  act(() => fireEvent.click(screen.getByRole("button", { name: "Open report" })));
  expect(screen.getByRole("status")).toHaveProperty("textContent", "following");
});

it("goes to the end when rows arrive before the list has followed, and stops when the list stops later", async () => {
  const list = fakeList();
  render(<Transcript list={list} />);
  await act(() => list.setFollowing(false));
  expect(screen.getByRole("status")).toHaveProperty("textContent", "following");
  expect(list.scrollToEnd).toHaveBeenCalledOnce();
  await act(() => list.setFollowing(true));
  await act(() => list.setFollowing(false));
  expect(screen.getByRole("status")).toHaveProperty("textContent", "released");
  expect(list.scrollToEnd).toHaveBeenCalledOnce();
});
