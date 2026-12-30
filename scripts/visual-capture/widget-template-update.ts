import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import type { CakeArtifactV1 } from "../../src/contracts/artifacts/artifact-contract";
import type { WidgetBrowserOutput } from "../../src/contracts/widgets/widget-browser-output";
import type { VisualCaptureScenario } from "./scenarios";

type Seed = VisualCaptureScenario["seed"];
const title = "Kitchen plan";
const template = "sketch-board";

/** Shows its saved shapes. The newer version also counts them. */
const program = (footer: string) => `<style>
  body { margin: 0; padding: 12px; font: 13px system-ui; color: var(--foreground) }
  svg { width: 100%; height: 260px; border: 1px solid var(--border); border-radius: 8px }
  rect { fill: none; stroke: currentColor; stroke-width: 2 }
</style>
<svg viewBox="0 0 600 260" role="img" aria-label="Plan"></svg><p>${footer}</p>
<script>
  cakeArtifact.subscribe(() => {
    const { hydrated, value } = cakeArtifact.getSnapshot();
    if (!hydrated) return;
    const shapes = value?.shapes ?? [[40, 40, 220, 180], [300, 40, 260, 70], [300, 150, 120, 70]];
    document.querySelector("svg").innerHTML = shapes
      .map(([x, y, width, height]) => '<rect x="' + x + '" y="' + y + '" width="' + width + '" height="' + height + '" rx="6"/>')
      .join("");
  });
</script>`;
const old = program("Sketch board");
const newer = program("Sketch board, now with Talk &amp; Draw");

export function createWidgetTemplateUpdateScenario(dependencies: {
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
    name: "widget-template-update",
    description:
      "A widget whose template has a newer version: the Update button in the chat and in full screen, and after the update",
    states: ["inline", "fullscreen", "updated"],
    async seed(paths, theme) {
      const folder = join(paths.cakeHome, "widget-templates", template);
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "SKILL.md"),
        `---\nname: ${template}\ndescription: A board for sketches\n---\n\nData: {shapes: number[][]}.\n`,
      );
      await writeFile(
        join(folder, "widget.json"),
        JSON.stringify({ language: "html", source: "widget.html" }),
      );
      await writeFile(join(folder, "widget.html"), newer);
      await dependencies.seedArtifact(
        paths,
        theme,
        {
          protocol: "cake.artifact/v1",
          id: "kitchen-plan",
          sessionId: "widget-template-update",
          revision: 1,
          kind: "widget",
          title,
          payload: {
            language: "html",
            source: old,
            brief: "A sketch board",
            browser: await dependencies.retainBrowser(paths, "html", old),
            template: {
              skill: template,
              sourceDigest: createHash("sha256").update(old).digest("hex"),
            },
          },
          fallback: { markdown: title },
          interaction: { mode: "present" },
        },
        true,
      );
    },
    async prepare(page, state) {
      await dependencies.openSession(page, "Cake architecture", "Explain how Cake");
      const update = page.getByRole("button", { name: `Update ${title}` });
      await expect(update.first()).toBeVisible({ timeout: 20_000 });
      await page
        .getByRole("button", { name: `View ${title} fullscreen` })
        .last()
        .scrollIntoViewIfNeeded();
      if (state === "inline") return;
      if (state === "fullscreen") {
        await page
          .getByRole("button", { name: `View ${title} fullscreen` })
          .last()
          .click();
        await expect(page.getByRole("dialog").getByText("Update", { exact: true })).toBeVisible();
        return;
      }
      await update.last().click();
      await expect(page.getByText(`${title} updated`)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
      await expect(update).toHaveCount(0);
      // The card in the chat named the old revision. It runs the new program too.
      await expect(page.getByText("Old version")).toHaveCount(0);
      await expect(
        page
          .frameLocator("iframe")
          .last()
          .getByText(/now with Talk/),
      ).toBeVisible({ timeout: 20_000 });
    },
    region: (page) => page.locator("body"),
  };
}
