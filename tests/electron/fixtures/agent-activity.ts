import { expect, type Page } from "@playwright/test";

const pill = (page: Page) => page.locator('[data-section="incoming-messages"]');

/** Opens the pill that holds routine reports, unless it is open, and returns its sheet. */
export async function openAgentActivity(page: Page) {
  await expect(pill(page)).toBeVisible({ timeout: 30_000 });
  if ((await pill(page).getAttribute("aria-expanded")) !== "true") await pill(page).click();
  const sheet = page.getByRole("region", {
    name: /^(Agent activity|Messages from other sessions)$/,
  });
  await expect(sheet).toBeVisible();
  return sheet;
}

/** Closes the sheet, which otherwise covers the end of the conversation. */
export async function closeAgentActivity(page: Page) {
  if ((await pill(page).getAttribute("aria-expanded")) === "true") await pill(page).click();
  await expect(pill(page)).toHaveAttribute("aria-expanded", "false");
}
