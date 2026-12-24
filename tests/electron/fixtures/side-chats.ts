import type { Page } from "@playwright/test";

/** Opens the list of a conversation's side chats, which the header has under its options. */
export async function openSideChatList(page: Page, count: number) {
  const chats = count === 1 ? "side chat" : "side chats";
  await page
    .getByRole("button", { name: `Conversation options (${count} ${chats})`, exact: true })
    .click();
  return page.getByRole("dialog", { name: "Conversation options" });
}
