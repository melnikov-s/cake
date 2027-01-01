import { expect, type Page } from "@playwright/test";
import type { CakeArtifactV1 } from "../../src/contracts/artifacts/artifact-contract";
import type { WidgetBrowserOutput } from "../../src/contracts/widgets/widget-browser-output";
import type { VisualCaptureScenario } from "./scenarios";

type Seed = VisualCaptureScenario["seed"];
const title = "Budget";
const source = `<!doctype html><html><body><h1>Budget</h1><script>
const total = null;
total.toFixed(2);
</script></body></html>`;

/** A widget in a chat that stopped, and the same card after a click on Repair. */
export function createWidgetRepairScenario(dependencies: {
  seedArtifact(
    paths: Parameters<Seed>[0],
    theme: Parameters<Seed>[1],
    artifact: CakeArtifactV1,
    inline: boolean,
  ): ReturnType<Seed>;
  retainBrowser(
    paths: Parameters<Seed>[0],
    language: "html",
    source: string,
  ): Promise<WidgetBrowserOutput>;
  openSession(page: Page, project: string, title: string): Promise<void>;
}): VisualCaptureScenario {
  return {
    name: "widget-repair",
    description: "A widget in a chat that stopped, and where its repair request went",
    states: ["default", "requested"],
    async seed(paths, theme) {
      await dependencies.seedArtifact(
        paths,
        theme,
        {
          protocol: "cake.artifact/v1",
          id: "budget",
          sessionId: "widget-repair",
          revision: 1,
          kind: "widget",
          title,
          payload: {
            language: "html",
            source,
            brief: "Budget",
            generationSessionId: "visual-generation",
            browser: await dependencies.retainBrowser(paths, "html", source),
          },
          fallback: { markdown: title },
          interaction: { mode: "present" },
        },
        true,
      );
    },
    async prepare(page, state) {
      await dependencies.openSession(page, "Cake architecture", "Explain how Cake");
      const failure = page.getByRole("alert").filter({ hasText: "Widget stopped" }).last();
      await expect(failure).toBeVisible({ timeout: 15_000 });
      if (state === "requested") {
        await failure.getByRole("button", { name: "Repair" }).click();
        await expect(failure.getByRole("status")).toContainText("Repair request sent to");
      }
      // The composer would cover it at the bottom edge.
      await failure.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await expect(failure.getByRole("button", { name: "Retry" })).toBeInViewport({ ratio: 1 });
    },
    region: (page) => page.locator("body"),
  };
}
