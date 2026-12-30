import { act, waitFor } from "@testing-library/react";

/** Legend List disables pointer events on its positioned rows until measurement finishes. */
export async function settleListLayout() {
  await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  await waitFor(() => {
    for (const wrapper of document.querySelectorAll<HTMLElement>(
      '[style*="pointer-events: none"]',
    )) {
      if (
        wrapper.style.position === "relative" &&
        wrapper.querySelector(':scope > [style*="position: absolute"]')
      )
        throw new Error("List rows are not interactive yet");
    }
  });
}
