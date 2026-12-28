import { expect, type Locator, type Page } from "@playwright/test";

/** One of several chats on the page has its own pill. */
type Chat = Page | Locator;

const pill = (chat: Chat) => chat.locator('[data-section="incoming-messages"]');

/** Opens the pill that holds routine reports, unless it is open, and returns its sheet. */
export async function openAgentActivity(chat: Chat) {
  await expect(pill(chat)).toBeVisible({ timeout: 30_000 });
  if ((await pill(chat).getAttribute("aria-expanded")) !== "true") await pill(chat).click();
  const sheet = chat.getByRole("region", {
    name: /^(Agent activity|Messages from other sessions)$/,
  });
  await expect(sheet).toBeVisible();
  return sheet;
}

/** Closes the sheet, which otherwise covers the end of the conversation. */
export async function closeAgentActivity(chat: Chat) {
  if ((await pill(chat).getAttribute("aria-expanded")) === "true") await pill(chat).click();
  await expect(pill(chat)).toHaveAttribute("aria-expanded", "false");
}
