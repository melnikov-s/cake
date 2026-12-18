import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");

function model(id: string, name: string) {
  return {
    id,
    name,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32_000,
    maxTokens: 1024,
  };
}

const fixtureConnection = { baseUrl: "http://127.0.0.1:1", apiKey: "fixture-key" };

test("ranks typed model queries across providers and applies the top Codex hit", async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), "cake-model-picker-search-"));
  const userData = join(root, "user-data");
  const cakeHome = join(root, "cake-home");
  const piHome = join(cakeHome, "pi");
  try {
    await Promise.all([userData, piHome].map((path) => mkdir(path, { recursive: true })));
    await writeFile(
      join(piHome, "models.json"),
      JSON.stringify({
        providers: {
          "aardvark-fixture": {
            ...fixtureConnection,
            api: "openai-completions",
            models: [model("astraeus-6.3", "Astraeus 6.3")],
          },
          "openai-codex": {
            ...fixtureConnection,
            api: "openai-codex-responses",
            models: [
              model("gpt-6.2-astra", "GPT-6.2 Astra"),
              model("gpt-6.3-astra", "GPT-6.3 Astra"),
              model("gpt-6.30-astra", "GPT-6.30 Astra"),
              model("gpt-6.3-sol", "GPT-6.3 Sol"),
            ],
          },
        },
      }),
    );
    const application = await electron.launch({
      args: [repositoryRoot],
      cwd: repositoryRoot,
      env: {
        PATH: process.env.PATH,
        TMPDIR: process.env.TMPDIR,
        HOME: root,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: piHome,
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    try {
      const page = await application.firstWindow();
      const configuration = page.getByRole("button", { name: "Model configuration", exact: true });
      await configuration.click();
      const dialog = page.getByRole("dialog", { name: "Model configuration", exact: true });
      const search = dialog.getByRole("textbox", { name: "Search presets and models" });
      const change = dialog.getByRole("button", { name: "Change model" });
      await expect(search.or(change)).toBeVisible();
      if (await change.isVisible()) await change.click();
      const browseRows = dialog.getByRole("button", {
        name: /^(GPT-6\.[23] Astra gpt-6\.[23]-astra|Astraeus 6\.3 astraeus-6\.3)$/,
      });
      await expect(browseRows).toHaveCount(3);
      const browseOrder = await browseRows.allTextContents();
      const clear = async () => {
        await search.press("ControlOrMeta+A");
        await search.press("Backspace");
        await expect(search).toHaveValue("");
        await expect.poll(() => browseRows.allTextContents()).toEqual(browseOrder);
      };
      const models = dialog.getByRole("region", { name: "Models", exact: true });
      const results = models.getByRole("button");
      const astra = "GPT-6.3 Astra openai-codex/gpt-6.3-astra";

      await search.pressSequentially("6-3 ASRTA");
      await expect(results.first()).toHaveAccessibleName(astra);
      await clear();
      await search.pressSequentially("6.2 Astra");
      await expect(results.first()).toHaveAccessibleName(
        "GPT-6.2 Astra openai-codex/gpt-6.2-astra",
      );
      await expect(models.getByRole("button", { name: astra, exact: true })).toHaveCount(0);
      await clear();
      await search.pressSequentially("Astra 6.3");
      await expect(results.first()).toHaveAccessibleName(astra);
      await expect(
        models.getByRole("button", {
          name: "Astraeus 6.3 aardvark-fixture/astraeus-6.3",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        models.getByRole("button", { name: /gpt-6\.(2|30)-astra|gpt-6\.3-sol/ }),
      ).toHaveCount(0);
      await dialog.screenshot({ path: info.outputPath("ranked-model-picker.png") });
      await results.first().click();
      await expect(dialog.getByText("gpt-6.3-astra", { exact: true })).toBeVisible();
      await dialog.getByRole("button", { name: "Apply", exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(configuration).toContainText("GPT-6.3 Astra");
      await configuration.click();
      await expect(dialog.getByText("openai-codex/gpt-6.3-astra", { exact: true })).toBeVisible();
    } finally {
      await application.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
