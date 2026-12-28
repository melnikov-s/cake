import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

/** Opens the pill that holds routine reports and returns its sheet. */
export async function openAgentActivity(user: UserEvent) {
  await user.click(screen.getByRole("button", { name: /^Agent activity/ }));
  return within(screen.getByRole("region", { name: "Agent activity" }));
}
