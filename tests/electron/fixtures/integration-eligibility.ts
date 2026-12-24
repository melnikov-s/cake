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
const piEligibility = "Pi";
const richEligibility = "Rich fixture";

// Original Models and Providers copy and actions from 351d15cd0. The preset's
// user-defined name ("Local Pi") is not an integration label.
export async function plainSettings(page: Page, phase: "before" | "removed") {
  await openSettings(page);
  await leaveRail(page);
  await page.getByRole("button", { name: /^Models\b/ }).click();
  await expect(
    page.getByText(
      "Your default preset sets the model and reasoning for new Cake chats and sessions.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Settings pages" })).not.toContainText(
    "Integrations",
  );
  const presets = page.getByRole("region", { name: "Model Presets" });
  const row = presets.locator(`[data-preset-id="${pi.id}"]`);
  await expect(row.getByText(pi.name, { exact: true })).toBeVisible();
  await expect(row.getByText("fixture/fixture-model · Off", { exact: true })).toBeVisible();
  const active = row.getByRole("button", { name: "Default", exact: true });
  await expect(active).toHaveAttribute("title", "Use for new conversations");
  await expect(active).toHaveAttribute("aria-pressed", "true");
  await expect(presets).not.toContainText(/permanent chat|sessions only|Durable|integration/i);
  await capture(page, `${phase}-models`);
  await row.getByRole("button", { name: "Edit", exact: true }).click();
  const form = presets.locator("form");
  await expect(form.getByText("Model & thinking", { exact: true })).toBeVisible();
  await expect(form.getByRole("combobox", { name: "Integration" })).toHaveCount(0);
  await expect(form).not.toContainText(/permanent chat|sessions only|Durable|integration/i);
  await form.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: /^Providers\b/ }).click();
  await expect(
    page.getByText(
      "Configure the same Pi runtime used by the CLI. Pi preferences follow you across projects.",
      { exact: true },
    ),
  ).toBeVisible();
  const providers = page.getByRole("region", { name: "Providers", exact: true });
  const fixture = providers
    .getByRole("article")
    .filter({ has: page.getByText("fixture", { exact: true }) });
  await expect(fixture.getByText("1 model", { exact: true })).toBeVisible();
  await expect(providers).not.toContainText(
    /permanent chat|sessions only|Rich fixture|Report provider|Pi ·/i,
  );
  await capture(page, `${phase}-providers`);
  await page.getByRole("button", { name: "Back to chat", exact: true }).click();
}

export async function settingsEligibility(page: Page) {
  await openSettings(page);
  await leaveRail(page);
  await page.getByRole("button", { name: /^Models\b/ }).click();
  const presets = page.getByRole("region", { name: "Model Presets" });
  const row = presets.locator(`[data-preset-id="${rich.id}"]`);
  await expect(presets.locator(`[data-preset-id="${pi.id}"]`)).toContainText(piEligibility);
  await expect(row).toContainText(richEligibility);
  await expect(presets).not.toContainText(/Durable/);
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

/** Moves the open chat from the default preset to another one. */
export async function choosePreset(page: Page, from: { name: string }, to: { name: string }) {
  const trigger = page.getByRole("button", { name: "Model configuration", exact: true });
  await expect(trigger).toContainText(from.name.split(" ")[0]!);
  await trigger.click();
  const picker = page.getByRole("dialog", { name: "Model configuration", exact: true });
  await picker.getByRole("button", { name: /Change model/ }).click();
  await picker.getByRole("button", { name: new RegExp(`^${to.name}(?!: Use as default)`) }).click();
  const apply = picker.getByRole("button", { name: "Apply", exact: true });
  if (await apply.isVisible()) await apply.click();
  await expect(trigger).toHaveText(to.name);
}

export async function modelChoice(
  page: Page,
  kind:
    | "permanent"
    | "project-chat"
    | "pi-only"
    | "bound-pi"
    | "mixed-draft"
    | "removed"
    | "missing-default",
) {
  const trigger = page.getByRole("button", { name: "Model configuration", exact: true });
  const permanent = kind === "permanent" || kind === "project-chat";
  const plain = kind !== "mixed-draft" && kind !== "bound-pi";
  if (plain) {
    await expect(trigger).toHaveText(kind === "missing-default" ? "Choose model" : pi.name);
    await expect(trigger).not.toHaveAttribute("aria-description", /.+/);
    await expect(page.getByText(/^(Pi|Session integration|Permanent chat)$/i)).toHaveCount(0);
    const dock = page.locator('[data-slot="composer-dock"]:visible');
    if (kind === "missing-default") {
      await expect(dock.getByRole("status")).toContainText(
        "needs the scripted integration, which is not installed",
      );
      await capture(page, "missing-default");
    } else await expect(dock).not.toContainText(/Durable|integration|permanent chat/i);
  }
  await trigger.click();
  const picker = page.getByRole("dialog", { name: "Model configuration", exact: true });
  await expect(picker).toBeVisible();
  const choice = picker.getByRole("combobox", { name: "Integration" });
  if (kind === "mixed-draft") {
    await expect(choice).toHaveText("All");
    await capture(page, "new-session-pi");
    await picker.getByRole("button", { name: /Change model/ }).click();
    const model = picker.getByRole("button", { name: /^Activity model/ });
    await expect(model).toBeAttached();
    await expect(picker.getByRole("button", { name: /^Fixture model/ })).toBeAttached();
    await capture(page, "new-session-all");
    await choice.click();
    await expect(picker.getByRole("option")).toHaveText(["All", "Pi", "Rich fixture"]);
    await picker.getByRole("option", { name: "Rich fixture", exact: true }).click();
    await expect(model).toBeVisible();
    await expect(picker.getByRole("button", { name: /Fixture model|Local Pi/ })).toHaveCount(0);
    await capture(page, "new-session-picker");
    await model.click();
    await picker.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(trigger).toContainText("Rich fixture");
  } else if (permanent) {
    // A permanent chat can change its model and integration at any time.
    await expect(choice).toHaveText("All");
    await picker.getByRole("button", { name: /Change model/ }).click();
    await expect(picker.getByRole("button", { name: /^Fixture model/ })).toBeAttached();
    await expect(picker.getByRole("button", { name: /^Activity model/ })).toBeAttached();
    await capture(page, `${kind}-picker`);
    await page.keyboard.press("Escape");
  } else {
    await expect(choice).toHaveCount(0);
    if (plain) {
      await expect(picker.getByText("Pi", { exact: true })).toHaveCount(0);
      await expect(picker).not.toContainText(/permanent chat|Durable|integration/i);
    } else {
      await expect(picker.getByText("Pi", { exact: true })).toBeVisible();
    }
    const change = picker.getByRole("button", { name: /Change model/ });
    await expect(change.or(picker.getByLabel("Search presets and models"))).toBeVisible();
    if (await change.isVisible()) await change.click();
    await expect(picker.getByRole("button", { name: /Fixture model/ })).toBeVisible();
    await expect(picker.getByText("Choose model", { exact: true })).toBeVisible();
    await expect(picker.getByText(pi.name, { exact: true })).toBeVisible();
    if (plain) {
      await expect(picker.getByText("Pi", { exact: true })).toHaveCount(0);
      await expect(picker).not.toContainText(/permanent chat|Durable|integration/i);
    }
    await expect(
      picker.getByRole("button", { name: /Activity model|Report review|Scripted fixture/ }),
    ).toHaveCount(0);
    await capture(page, `${kind}-picker`);
    await page.keyboard.press("Escape");
  }
  await expect(picker).toHaveCount(0);
}
