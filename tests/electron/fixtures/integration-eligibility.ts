import { expect, type Page } from "@playwright/test";
import { pi } from "../../fixtures/integration-acceptance";
import { leaveRail, openSettings } from "./workspace-navigation";
import { capture } from "./rich-activity";

export const rich = {
  ...pi,
  id: "00000000-0000-4000-8000-0000000000f3",
  name: "Report review",
  integration: "rich-fixture",
};
const piEligibility = "Pi · Sessions and permanent chats";
const richEligibility = "Rich fixture · Sessions only";

export async function settingsEligibility(page: Page) {
  await openSettings(page);
  await leaveRail(page);
  await page.getByRole("button", { name: /^Models\b/ }).click();
  const presets = page.getByRole("region", { name: "Model Presets" });
  const row = presets.locator(`[data-preset-id="${rich.id}"]`);
  await expect(presets.locator(`[data-preset-id="${pi.id}"]`)).toContainText(piEligibility);
  await expect(row).toContainText(richEligibility);
  await capture(page, "model-presets");
  const form = presets.locator("form");
  const owner = form.getByRole("combobox", { name: "Integration" });
  await row.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(owner).toHaveValue(rich.integration);
  await expect(form).toContainText(richEligibility);
  await expect(form.getByRole("button", { name: "Preset model" })).toContainText("Activity model");
  await capture(page, "edit-preset");
  await form.getByRole("button", { name: "Cancel" }).click();
  await presets.getByRole("button", { name: "New preset" }).click();
  await expect(form).toContainText(piEligibility);
  await form.getByRole("textbox", { name: "Name", exact: true }).fill("Release checks");
  await owner.selectOption(rich.integration);
  await expect(form).toContainText(richEligibility);
  await capture(page, "new-preset-form");
  await form.getByRole("button", { name: "Preset model" }).click();
  const picker = page.getByRole("dialog", { name: "Preset model" });
  await expect(picker.getByRole("button", { name: /Activity model/ })).toBeVisible();
  await expect(picker.getByRole("button", { name: /Fixture model/ })).toHaveCount(0);
  await capture(page, "new-preset");
  await page.keyboard.press("Escape");
  await form.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: /^Providers\b/ }).click();
  const provider = page.getByRole("article").filter({ hasText: "Report provider" });
  await expect(provider).toContainText(richEligibility);
  await expect(page.getByRole("article").filter({ hasText: piEligibility }).first()).toBeVisible();
  await page
    .getByRole("heading", { name: "Providers", exact: true })
    .first()
    .scrollIntoViewIfNeeded();
  await expect(provider).toBeInViewport();
  await capture(page, "providers");
  await page.getByRole("button", { name: "Back to chat", exact: true }).click();
}

export async function modelChoice(
  page: Page,
  kind: "permanent" | "pi-only" | "bound-pi" | "mixed-draft",
) {
  const trigger = page.getByRole("button", { name: "Model configuration", exact: true });
  if (kind === "permanent") await expect(trigger).toContainText("Local Pi Durable");
  await trigger.click();
  const picker = page.getByRole("dialog", { name: "Model configuration", exact: true });
  await expect(picker).toBeVisible();
  const choice = picker.getByRole("combobox", { name: "Integration" });
  if (kind === "mixed-draft") {
    await expect(choice.locator("option")).toHaveText(["Pi", "Rich fixture"]);
    await expect(choice).toHaveValue("pi");
    await capture(page, "new-session-pi");
    await choice.selectOption(rich.integration);
    const model = picker.getByRole("button", { name: /Activity model/ });
    await expect(model).toBeVisible();
    await expect(picker.getByRole("button", { name: /Fixture model|Local Pi/ })).toHaveCount(0);
    await capture(page, "new-session-picker");
    await model.click();
    await picker.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(trigger).toContainText("Rich fixture");
  } else {
    await expect(choice).toHaveCount(0);
    await expect(picker).toContainText(kind === "permanent" ? "Local Pi Durable" : "Pi");
    const change = picker.getByRole("button", { name: /Change model/ });
    await expect(change.or(picker.getByLabel("Search presets and models"))).toBeVisible();
    if (await change.isVisible()) await change.click();
    await expect(picker.getByRole("button", { name: /Fixture model/ })).toBeVisible();
    await expect(
      picker.getByRole("button", { name: /Activity model|Report review|Scripted fixture/ }),
    ).toHaveCount(0);
    await capture(page, `${kind}-picker`);
    await page.keyboard.press("Escape");
  }
  await expect(picker).toHaveCount(0);
}
