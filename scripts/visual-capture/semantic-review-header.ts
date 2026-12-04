import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { longReviewBranch, seedSessionChanges } from "../../tests/fixtures/session-changes";
import { openSession } from "../../tests/electron/fixtures/workspace-navigation";
import {
  fixtureDefaultPreset,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "../../tests/electron/fixtures/fixture-model";
import type { VisualCaptureScenario } from "./scenarios";

export const semanticReviewHeaderScenario: VisualCaptureScenario = {
  name: "semantic-review-header",
  description:
    "Semantic Review with a long Git branch; use native capture to include traffic lights",
  states: ["default"],
  async seed(paths, theme) {
    await seedSessionChanges(paths, theme, { branch: longReviewBranch });
    const server = await startFixtureModelServer({
      assistant: () => fixtureTextReply("Check that the pane fits before and after resizing."),
    });
    try {
      const model = { provider: "anthropic", modelId: "fixture" };
      await writeFixtureModels(paths.cakeHome, { ...model, baseUrl: server.baseUrl });
      const application = join(paths.cakeHome, "state/application.json");
      const state = JSON.parse(await readFile(application, "utf8"));
      Object.assign(state.data, fixtureDefaultPreset(model));
      await writeFile(application, JSON.stringify(state));
    } catch (error) {
      await server.close();
      throw error;
    }
    return () => server.close();
  },
  async prepare(page) {
    await openSession(page, "Review changes");
    await page.getByRole("button", { name: "Review changes · 3 commits", exact: true }).click();
    await page.getByRole("button", { name: "Review branch", exact: true }).click();
    const review = page.getByRole("dialog", { name: "Semantic review" });
    await expect(review.getByText(`${longReviewBranch} → main`, { exact: true })).toBeVisible();
    await expect(
      review.getByText("Check that the pane fits before and after resizing."),
    ).toBeVisible();
    await page.mouse.move(400, 180);
  },
  region: (page) => page.getByRole("dialog", { name: "Semantic review" }).locator("header").first(),
};
