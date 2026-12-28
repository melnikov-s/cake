import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import { installFakeClaude } from "../../tests/helpers/fakeClaude";
import { browserRail } from "../../tests/integration/fixtures/browser-navigation";
import type { VisualCaptureScenario } from "./scenarios";

const fakeClaude = resolve(import.meta.dirname, "../../tests/fixtures/fake-claude.ts");

/** An offline integration with one option of every type. */
const harborSource = `export default {
  id: "harbor",
  name: "Harbor",
  icon: "waves",
  capabilities: {},
  models: {
    async catalog() {
      return {
        providers: [{ id: "harbor", name: "Harbor", authenticated: true }],
        models: [{
          provider: "harbor",
          id: "harbor-deep",
          name: "Harbor Deep",
          options: [
            { id: "region", label: "Region", type: "select", choices: ["north", "south"], default: "north" },
            { id: "reasoning_effort", label: "Reasoning effort", type: "select", choices: ["low", "medium", "high"], default: "medium" },
            { id: "webSearch", label: "Web search", type: "boolean" },
            { id: "maxTurns", label: "Maximum turns", type: "number", default: 40 },
            { id: "environment", label: "Environment", type: "string" },
            { id: "gatewayPhrase", label: "Gateway phrase", type: "string", secret: true },
          ],
        }],
      };
    },
  },
  history: { async inspect() { return { messages: [], streaming: false }; } },
  async open() { throw new Error("Offline visual fixture"); },
};
`;

const models = {
  pi: { row: /^GPT-6\.3 Astra .*openai-codex\//, name: "GPT-6.3 Astra" },
  claude: { row: /^Opus 5\.6/, name: "Opus 5.6" },
  harbor: { row: /^Harbor Deep/, name: "Harbor Deep" },
} as const;

export const browserModelPickerSettingsScenario = {
  name: "browser-model-picker-settings",
  description: "The model button of a draft in the browser app and on phones",
  states: ["pi-button", "claude-button", "harbor-button"],
} as const;

/** The same model dialog for a Pi model, a Claude Code model and a custom integration's model. */
export function createModelPickerSettingsScenario(
  base: VisualCaptureScenario,
): VisualCaptureScenario {
  return {
    name: "model-picker-settings",
    description: "A draft's model dialog for Pi, Claude Code and custom integration models",
    states: [
      ...Object.keys(models).flatMap((owner) => [
        `${owner}-selected`,
        `${owner}-configure`,
        `${owner}-untouched`,
        `${owner}-button`,
      ]),
      "claude-exhausted",
    ],
    environment: (paths) =>
      installFakeClaude(
        join(paths.cakeHome, "fake-claude"),
        {
          planLimit: {},
          offers: [
            {
              value: "claude-opus-5-6",
              displayName: "Opus 5.6",
              supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
            },
          ],
        },
        fakeClaude,
      ).env,
    async seed(paths, theme) {
      const cleanup = await base.seed(paths, theme);
      const state = join(paths.cakeHome, "state");
      await Promise.all(
        ["integrations", "integration-approvals"].map((directory) =>
          mkdir(join(state, directory), { recursive: true }),
        ),
      );
      await Promise.all([
        // Only the fake Claude receives a submission. Pi's loopback endpoint cannot invoke a billed provider.
        writeFile(
          join(paths.cakeHome, "pi", "models.json"),
          JSON.stringify({
            providers: {
              "openai-codex": {
                baseUrl: "http://127.0.0.1:9/v1",
                apiKey: "fixture-only",
                api: "openai-codex-responses",
                models: [
                  {
                    id: "gpt-6.3-astra",
                    name: "GPT-6.3 Astra",
                    reasoning: true,
                    thinkingLevelMap: { xhigh: "xhigh", max: "max" },
                    input: ["text"],
                    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                    contextWindow: 128_000,
                    maxTokens: 8192,
                  },
                ],
              },
            },
          }),
        ),
        writeFile(
          join(state, "builtin-integrations.json"),
          JSON.stringify({ version: 1, enabled: ["cake.claude"] }),
        ),
        writeFile(join(state, "integrations", "harbor.ts"), harborSource),
        writeFile(
          join(state, "integration-approvals", "harbor.json"),
          JSON.stringify({
            version: 1,
            path: "/Users/you/agents/harbor.ts",
            fingerprint: createHash("sha256").update(harborSource).digest("hex"),
          }),
        ),
      ]);
      return cleanup;
    },
    async prepare(page: Page, state) {
      const [owner, view] = state.split("-") as [keyof typeof models, string];
      const model = models[owner];
      await page
        .getByRole("combobox", { name: "Message Cake Chat", exact: true })
        .waitFor({ state: "visible", timeout: 20_000 });
      if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches))
        await (
          await browserRail(page)
        )
          .getByRole("button", { name: "New session", exact: true })
          .click();
      else await page.keyboard.press(process.platform === "darwin" ? "Meta+N" : "Control+N");
      await page
        .getByRole("dialog", { name: "New session", exact: true })
        .getByRole("option", { name: /^Project\b/ })
        .click();
      const trigger = page.getByRole("button", { name: /^Model configuration/ });
      const dialog = page.getByRole("dialog", { name: "Model configuration", exact: true });
      const openModel = async () => {
        await trigger.click();
        const search = dialog.getByLabel("Search presets and models");
        const change = dialog.getByRole("button", { name: "Change model" });
        await expect(search.or(change)).toBeVisible();
        if (await change.isVisible()) await change.click();
        await search.fill(model.name);
        await dialog.getByRole("button", { name: model.row }).click({ timeout: 20_000 });
      };
      await openModel();
      if (view !== "untouched")
        await dialog.getByLabel("Effort", { exact: true }).selectOption("high");
      if (view === "exhausted") {
        await dialog.getByRole("button", { name: "Apply", exact: true }).click();
        await expect(trigger).toContainText(model.name);
        const composer = page.getByRole("combobox", { name: "Message", exact: true });
        await composer.fill("Check the release notes for missing migration steps.");
        await composer.press("Enter");
        await expect(page.getByText("You’ve hit your limit")).toBeVisible({ timeout: 20_000 });
        await expect(
          page.getByRole("button", { name: "Hand off to another integration…" }),
        ).toBeVisible();
      }
      if (view === "button") {
        await dialog.getByRole("button", { name: "Apply", exact: true }).click();
        await expect(trigger).toContainText(model.name);
        await expect(dialog).toHaveCount(0);
      }
      if (view === "selected") {
        await dialog.getByRole("button", { name: "Apply", exact: true }).click();
        await expect(trigger).toContainText(model.name);
        await trigger.click();
        await expect(dialog.getByRole("button", { name: "Change model" })).toBeVisible();
      }
      await page.mouse.move(1, 1);
      await page.waitForFunction(() => document.fonts.status === "loaded");
    },
    region: (page, state) =>
      state === "claude-exhausted"
        ? page.locator('[data-slot="session-pane"]')
        : state.endsWith("-button")
          ? page.locator('[data-slot="composer-dock"]:visible')
          : page.getByRole("dialog", { name: "Model configuration", exact: true }),
  };
}
