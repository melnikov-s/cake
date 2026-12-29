import type { Page } from "@playwright/test";

/** Opens the list of a conversation's side chats, from the button in its header. */
export async function openSideChatList(page: Page, count: number) {
  await page.getByRole("button", { name: `Side chats, ${count} open`, exact: true }).click();
  return page.getByRole("dialog", { name: "Open side chats" });
}
