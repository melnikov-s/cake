import { expect, type Locator } from "@playwright/test";

/** Exercise the inset disclosure in real conversation workflows, not a synthetic mount. */
/** The strip is a card as wide as the composer that floats just above it, inside the measured dock. */
export async function expectActivityStripAboveComposer(activity: Locator) {
  await expect
    .poll(() =>
      activity.evaluate((element) => {
        const strip = element
          .closest('[data-slot="inset-disclosures"]')!
          .parentElement!.getBoundingClientRect();
        const dock = element.closest('[data-slot="composer-dock"]')!;
        const input = dock.querySelector("form")!.getBoundingClientRect();
        const chat = element.closest<HTMLElement>('[data-slot="chat"]')!;
        const dockHeight = parseFloat(chat.style.getPropertyValue("--composer-dock-height"));
        const gap = input.top - strip.bottom;
        return {
          floats: gap > 0 && gap <= 10,
          left: Math.abs(strip.left - input.left) < 2,
          right: Math.abs(input.right - strip.right) < 2,
          insideDock: dockHeight >= chat.getBoundingClientRect().bottom - strip.top - 2,
        };
      }),
    )
    .toEqual({ floats: true, left: true, right: true, insideDock: true });
}

export async function verifyInlineActivity(
  activity: Locator,
  composer: Locator,
  scope: "project" | "global",
) {
  const dock = activity.locator('xpath=ancestor::*[@data-slot="composer-dock"]');
  const details = dock.getByRole("region", { name: "Conversation activity" });
  const form = dock.locator("form");
  const collapsedInput = (await form.boundingBox())!;
  await expect(activity).toHaveAttribute("aria-expanded", "false");
  const autoMerge = dock.getByRole("switch", { name: /^Auto-merge:/ });
  const history = details.getByRole("button", { name: "History", exact: true });
  await expect(autoMerge).toHaveCount(0);
  await expect(history).toHaveCount(0);
  await activity.click();
  await expect(activity).toHaveAttribute("aria-expanded", "true");
  await expect(details).toHaveAttribute("id", (await activity.getAttribute("aria-controls"))!);
  const strip = (await activity.boundingBox())!;
  const expanded = (await details.boundingBox())!;
  const expandedInput = (await form.boundingBox())!;
  // The list opens above the strip, over the transcript, and moves nothing.
  expect(expanded.y + expanded.height).toBeLessThanOrEqual(strip.y);
  expect(Math.abs(expandedInput.y - collapsedInput.y)).toBeLessThan(2);
  expect(expanded.height).toBeLessThanOrEqual(224);
  expect(expanded.y).toBeGreaterThan(0);

  await expect(autoMerge).toHaveCount(scope === "project" ? 1 : 0);
  await expect(details.getByRole("switch")).toHaveCount(scope === "project" ? 1 : 0);
  await history.click();
  const historyDialog = activity.page().getByRole("dialog", { name: "Activity history" });
  await expect(historyDialog).toBeVisible();
  await historyDialog.getByRole("button", { name: "Close Activity history" }).click();
  await expect(historyDialog).toBeHidden();
  await expect(history).toBeFocused();
  const firstItem = details
    .getByRole("button", { name: /^(Open session|Inspect subagent):/ })
    .first();
  await firstItem.focus();
  await firstItem.press("Shift+Tab");
  const collapse = details.getByRole("button", { name: "Collapse Activity", exact: true });
  await expect(collapse).toBeFocused();
  await collapse.press("Shift+Tab");
  if (scope === "project") {
    await expect(autoMerge).toBeFocused();
    await autoMerge.press("Shift+Tab");
  }
  await expect(history).toBeFocused();
  // The list precedes its strip, so Shift+Tab from the strip enters it.
  await activity.focus();
  await activity.press("Shift+Tab");
  await expect(details.locator(":focus")).toHaveCount(1);
  // A click outside the list closes it.
  await composer.click();
  await expect(composer).toBeFocused();
  await expect(details).toHaveCount(0);
  await composer.pressSequentially("Keep activity draft");
  await expect(composer).toHaveValue("Keep activity draft");
  await expect(dock.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await composer.press("Escape");
  await expect(composer).toBeFocused();
  await activity.click();
  await expect(details).toBeVisible();
  await activity.click();
  await expect(activity).toHaveAttribute("aria-expanded", "false");
  await expect(details).toHaveCount(0);
  expect(Math.abs((await form.boundingBox())!.y - collapsedInput.y)).toBeLessThan(2);
  await activity.press("Enter");
  await expect(details).toBeVisible();
  await activity.press("Space");
  await expect(details).toHaveCount(0);
  await expect(composer).toHaveValue("Keep activity draft");
  await activity.press("Enter");
  await expect(details).toBeVisible();
  await firstItem.focus();
  return details;
}
