import { expect, type Locator } from "@playwright/test";

/** The pill stands on its own above the message box. */
export async function expectActivityAboveMessageBox(activity: Locator) {
  const form = activity.locator('xpath=ancestor::*[@data-slot="composer-stack"]').locator("form");
  const [pill, box] = [(await activity.boundingBox())!, (await form.boundingBox())!];
  expect(pill.y + pill.height).toBeLessThanOrEqual(box.y);
}

/** Exercises the list of background activity in real conversations, not a synthetic mount. */
export async function verifyInlineActivity(
  activity: Locator,
  composer: Locator,
  scope: "project" | "global",
) {
  const dock = activity.locator('xpath=ancestor::*[@data-slot="composer-dock"]');
  const details = dock.getByRole("region", { name: "Background activity" });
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
  const expanded = (await details.boundingBox())!;
  const expandedInput = (await form.boundingBox())!;
  // The list opens above the message box, over the transcript, and moves nothing.
  expect(expanded.y + expanded.height).toBeLessThanOrEqual(collapsedInput.y);
  expect(Math.abs(expandedInput.y - collapsedInput.y)).toBeLessThan(2);
  expect(expanded.height).toBeLessThanOrEqual(384);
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
  if (scope === "project") {
    await expect(autoMerge).toBeFocused();
    await autoMerge.press("Shift+Tab");
  }
  await expect(history).toBeFocused();
  // The list precedes its button, so Shift+Tab from the button enters it.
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
