import { expect, type Locator, type Page } from "@playwright/test";

/** One of several chats on the page has its own rows. */
type Chat = Page | Locator;

const rows = (chat: Chat) => chat.locator('[data-slot="background-work"] > button');

/** Clicks the mounted rows of this state, one at a time, because a click moves the others. */
async function toggle(chat: Chat, expanded: boolean) {
  const left = chat.locator(
    `[data-slot="background-work"] > button[aria-expanded="${String(expanded)}"]`,
  );
  while ((await left.count()) > 0) await left.first().click();
}

/** Opens the minimized rows of background work and returns what is in them. */
export async function openBackgroundWork(chat: Chat) {
  await expect(rows(chat).first()).toBeVisible({ timeout: 30_000 });
  await toggle(chat, false);
  const work = chat.getByRole("group", { name: "Background work", exact: true });
  await expect(work.first()).toBeVisible();
  return work;
}

export async function closeBackgroundWork(chat: Chat) {
  await toggle(chat, true);
  await expect(rows(chat).first()).toHaveAttribute("aria-expanded", "false");
}
