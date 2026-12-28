import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";

/** Opens every minimized row of background work and returns the newest. */
export async function openBackgroundWork(user: UserEvent) {
  const minimized = () =>
    screen.queryAllByRole("button", { name: /^Background work/, expanded: false });
  // A new transcript list keeps its rows invisible and blocks clicks until its first layout frame.
  await waitFor(() => {
    for (const row of minimized()) expect(getComputedStyle(row).pointerEvents).not.toBe("none");
  });
  for (const row of minimized()) await user.click(row);
  const rows = screen.getAllByRole("group", { name: "Background work" });
  return within(rows.at(-1)!);
}
