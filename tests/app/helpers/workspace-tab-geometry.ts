import { act } from "@testing-library/react";
import { vi } from "vitest";

import type { MeasuredWorkspaceTabStage } from "../../../src/renderer/lib/workspace-tab-stage";

/**
 * jsdom has no layout: report a pane width for the tab strip and fixed natural
 * widths for its hidden per-stage measurement rows, then drive ResizeObserver.
 */
export function stubWorkspaceTabGeometry(
  // A stage without a width is as wide as the full one, so it is never chosen.
  required: Partial<Record<MeasuredWorkspaceTabStage, number>> & { full: number },
) {
  const callbacks = new Set<() => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly notify: () => void;
      constructor(callback: ResizeObserverCallback) {
        this.notify = () => callback([], this as unknown as ResizeObserver);
      }
      observe() {
        callbacks.add(this.notify);
      }
      unobserve() {}
      disconnect() {
        callbacks.delete(this.notify);
      }
    },
  );
  let available = 1000;
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      const stage = this.dataset.measureStage as MeasuredWorkspaceTabStage | undefined;
      const width =
        this.dataset.slot === "workspace-tab-strip"
          ? available
          : stage
            ? (required[stage] ?? required.full)
            : 0;
      return DOMRect.fromRect({ width, height: 28 });
    });
  return {
    resize(width: number) {
      available = width;
      act(() => {
        for (const notify of callbacks) notify();
      });
    },
    [Symbol.dispose]() {
      rect.mockRestore();
    },
  };
}
