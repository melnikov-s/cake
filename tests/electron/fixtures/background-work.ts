import { expect, type Locator, type Page } from "@playwright/test";

/** One of several chats on the page has its own rows. */
type Chat = Page | Locator;

// While chats switch, a copy of the previous one fades out over the next.
const row = ':not([data-slot="content-transition-outgoing"] *)[data-slot="background-work"]';
const button = (chat: Chat, expanded?: boolean) =>
  chat.locator(
    `${row} > button${expanded === undefined ? "" : `[aria-expanded="${String(expanded)}"]`}`,
  );

/** Clicks the mounted rows of this state, one at a time, because a click moves the others. */
async function toggle(chat: Chat, expanded: boolean) {
  // A chat that is still opening can take its rows away for a moment and mount them again.
  await expect(async () => {
    while ((await button(chat, expanded).count()) > 0) await button(chat, expanded).first().click();
    await expect(button(chat, !expanded).first()).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
}

/** Opens the minimized rows of background work and returns what is in them. */
export async function openBackgroundWork(chat: Chat) {
  await toggle(chat, false);
  const work = chat.locator(`${row} > [role="group"]`);
  await expect(work.first()).toBeVisible();
  return work;
}

export async function closeBackgroundWork(chat: Chat) {
  await toggle(chat, true);
  await expect(button(chat, false).first()).toBeVisible();
}
