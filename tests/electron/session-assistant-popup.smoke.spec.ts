import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { openCakeChat, openProjectChat, openSettings } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

async function launchCompanion(theme: "dark" | "light") {
  const root = await mkdtemp(join(tmpdir(), "cake-companion-popup-"));
  const paths = {
    cakeHome: join(root, "cake-home"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  const scenario = findVisualCaptureScenario("dictation-input")!;
  await scenario.seed(paths, theme);
  const application = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      ...scenario.environment?.(paths),
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: paths.userData,
      CAKE_HOME: paths.cakeHome,
      PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });

  return {
    application,
    scenario,
    async [Symbol.asyncDispose]() {
      await application.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("chat composers keep Voice and the companion shortcut without an avatar slot", async () => {
  test.setTimeout(60_000);
  await using fixture = await launchCompanion("light");
  const page = await fixture.application.firstWindow();
  await page.setViewportSize({ width: 1400, height: 900 });
  await openSettings(page);
  await page.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(page.getByRole("switch", { name: "Session avatars", exact: true })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.getByRole("button", { name: "Back to chat" }).click();

  const verifyComposer = async (name: string, label: string) => {
    const field = page.getByRole("combobox", { name: label, exact: true });
    const composer = page.locator(".workbench-composer").filter({ has: field });
    await expect(field).toBeVisible();
    await expect(composer.getByRole("button", { name: "Enter conversation mode" })).toBeVisible();
    await expect(composer.getByRole("button", { name: "Ask session assistant" })).toHaveCount(0);
    await expect(
      composer.locator('[data-slot="composer-leading-accessory"], [data-slot="avatar"]'),
    ).toHaveCount(0);
    await field.click();
    await expect(field).toBeFocused();
    await composer.screenshot({ path: test.info().outputPath(`${name}-composer.png`) });
    await page.keyboard.press("ControlOrMeta+Shift+J");
    const quick = page.getByRole("dialog", { name: "Quick session assistant" });
    const input = quick.getByLabel("Ask session assistant");
    await expect(input).toBeFocused();
    await input.fill("");
    await input.pressSequentially(name);
    await expect(input).toHaveValue(name);
    await expect(quick.getByRole("button", { name: "Send" })).toBeEnabled();
    await input.press("Escape");
    await expect(quick).toHaveCount(0);
    await expect(field).toBeFocused();
  };

  await verifyComposer("global", "Message Cake Chat");
  await openProjectChat(page, "Project");
  await verifyComposer("project", "Message Project Chat");
  for (const mode of ["VS Code", "Browser"]) {
    await page.getByRole("button", { name: mode, exact: true }).click();
    await expect(page.getByRole("region", { name: `${mode} workspace` })).toBeVisible();
    const name = mode === "Browser" ? "project-browser" : "project-vscode";
    await verifyComposer(`${name}-narrow`, "Message Project Chat");
    const splitter = page.getByRole("separator", { name: "Resize current session sidebar" });
    for (let step = 0; step < 6; step++) await splitter.press("Shift+ArrowLeft");
    await verifyComposer(name, "Message Project Chat");
    await page.getByRole("button", { name: "Main", exact: true }).click();
  }
  await openCakeChat(page);
  await page.getByRole("button", { name: "Browser", exact: true }).click();
  await expect(page.getByRole("region", { name: "Browser workspace" })).toBeVisible();
  await verifyComposer("global-browser", "Message Cake Chat");
});

for (const dictation of [false, true]) {
  test(`companion openings and shortcut focus the input without losing drafts (dictation ${dictation})`, async () => {
    test.setTimeout(60_000);
    await using fixture = await launchCompanion(dictation ? "dark" : "light");
    const { application, scenario } = fixture;
    const page = await application.firstWindow();
    const parent = page.getByRole("combobox", { name: "Message Project Chat", exact: true });
    if (dictation) {
      // Prepare opens the seeded Session and enables dictation through the real UI.
      await scenario.prepare(page, "default", application);
      await page.evaluate(() => {
        navigator.mediaDevices.getUserMedia = async () =>
          new AudioContext().createMediaStreamDestination().stream;
      });
    }
    await openProjectChat(page, "Project");
    await expect(parent).toBeVisible();
    await expect(page.locator('[data-slot="composer-leading-accessory"]')).toHaveCount(0);
    const quick = page.getByRole("dialog", { name: "Quick session assistant", exact: true });
    const input = quick.getByRole("combobox", { name: "Ask session assistant", exact: true });
    const shortcut = `${process.platform === "darwin" ? "Meta" : "Control"}+Shift+J`;
    await page.keyboard.press(shortcut);
    await expect(input).toBeFocused();
    await input.pressSequentially("A draft to keep");
    await expect(input).toHaveValue("A draft to keep");
    await expect(quick.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    if (dictation) {
      await expect(
        quick.getByRole("button", { name: "Mute dictation", exact: true }),
      ).toBeVisible();
    } else {
      await expect(quick.locator('[data-slot="dictation-indicator"]')).toHaveCount(0);
    }
    // Neither clicking the input nor explicitly focusing another popup control closes it
    // or causes convenience autofocus to reclaim the input.
    await input.click();
    const send = quick.getByRole("button", { name: "Send", exact: true });
    await send.focus();
    await expect(send).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(input).toBeFocused();
    await input.press("Tab");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("A draft to keep");
    await page.keyboard.press(shortcut);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("A draft to keep");
    await input.press("Escape");
    await expect(quick).toHaveCount(0);
    await page.keyboard.press(shortcut);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("A draft to keep");
    await input.press("Escape");
    await expect(quick).toHaveCount(0);
    if (dictation) {
      // Restoring focus should not restart the microphone without explicit intent.
      await expect(page.getByRole("group", { name: "Press Tab to write" })).toBeFocused();
      await page.keyboard.press("Tab");
    }
    await expect(parent).toBeFocused();
    await page.keyboard.press(shortcut);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("A draft to keep");
    await parent.click();
    await expect(quick).toHaveCount(0);
    await page.keyboard.press(shortcut);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("A draft to keep");
    const expand = quick.getByRole("button", { name: "Open companion chat" });
    await expand.click();
    await expect(quick).toHaveCount(0);
    const full = page.getByRole("dialog", { name: "Session assistant chat", exact: true });
    const fullInput = full.getByRole("combobox", {
      name: "Message session assistant",
      exact: true,
    });
    await expect(fullInput).toBeFocused();
    await fullInput.pressSequentially("Full chat draft");
    await expect(fullInput).toHaveValue("Full chat draft");
    await expect(full.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await full.getByRole("button", { name: "Close companion", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(fullInput).toBeFocused();
    await page.keyboard.press(shortcut);
    await expect(fullInput).toBeFocused();
    await expect(fullInput).toHaveValue("Full chat draft");
    await full.getByRole("button", { name: "Close companion", exact: true }).click();
    await expect(full).toHaveCount(0);
    await page.keyboard.press(shortcut);
    await expand.click();
    await expect(fullInput).toBeFocused();
    await expect(fullInput).toHaveValue("Full chat draft");
    await fullInput.press("Escape");
    await expect(full).toHaveCount(0);
    await openSettings(page);
    await page.getByRole("button", { name: /^Hotkeys\b/ }).click();
    const binding = page.getByRole("button", { name: "Open companion shortcut", exact: true });
    await expect(binding).toHaveText(process.platform === "darwin" ? "⌘⇧J" : "Ctrl+Shift+J");
    await binding.click();
    const remapped = `${process.platform === "darwin" ? "Meta" : "Control"}+Shift+K`;
    await page.keyboard.press(remapped);
    await expect(binding).toHaveText(process.platform === "darwin" ? "⌘⇧K" : "Ctrl+Shift+K");
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await page.keyboard.press(shortcut);
    await expect(quick).toHaveCount(0);
    await page.keyboard.press(remapped);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("A draft to keep");
  });
}
