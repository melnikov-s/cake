import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

/** Opens every minimized row of background work and returns the newest. */
export async function openBackgroundWork(user: UserEvent) {
  const name = /^Background work/;
  for (const row of screen.queryAllByRole("button", { name, expanded: false }))
    await user.click(row);
  const rows = screen.getAllByRole("group", { name: "Background work" });
  return within(rows.at(-1)!);
}
