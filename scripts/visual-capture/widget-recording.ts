import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import type { CakeArtifactV1 } from "../../src/contracts/artifacts/artifact-contract";
import type { WidgetBrowserOutput } from "../../src/contracts/widgets/widget-browser-output";
import {
  installCaptureMicrophone,
  seedCaptureDictation,
  speakToCapture,
} from "../../tests/fixtures/capture-dictation";
import { minutesWidget } from "../../tests/fixtures/minutes-widget";
import type { VisualCaptureScenario } from "./scenarios";

type Seed = VisualCaptureScenario["seed"];
const title = "Minutes";

/** A widget in a chat whose toolbar button opens it full screen and records. */
export function createWidgetRecordingScenario(dependencies: {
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
    name: "widget-recording",
    description: "A widget in a chat that records, and full screen after one click on its button",
    states: ["default", "recording"],
    environment: (paths) => ({
      CAKE_SMOKE_DICTATION_HELPER: join(paths.userData, "capture-dictation"),
    }),
    async seed(paths, theme) {
      await dependencies.seedArtifact(
        paths,
        theme,
        {
          protocol: "cake.artifact/v1",
          id: "minutes",
          sessionId: "widget-recording",
          revision: 1,
          kind: "widget",
          title,
          payload: {
            language: "html",
            source: minutesWidget,
            brief: "Minutes of a meeting",
            generationSessionId: "visual-generation",
            browser: await dependencies.retainBrowser(paths, "html", minutesWidget),
          },
          fallback: { markdown: title },
          interaction: { mode: "present" },
        },
        true,
      );
      await seedCaptureDictation(paths.userData);
    },
    async prepare(page, state) {
      await dependencies.openSession(page, "Cake architecture", "Explain how Cake");
      const start = page.getByRole("button", { name: "Take minutes full screen" }).last();
      await start.scrollIntoViewIfNeeded();
      await expect(start).toBeInViewport({ ratio: 1 });
      if (state === "default") return;
      await installCaptureMicrophone(page);
      await start.click();
      const fullscreen = page.getByRole("dialog", { name: title });
      const stop = fullscreen.getByRole("button", { name: `Stop recording in ${title}` });
      await speakToCapture(page);
      await expect(stop).toBeVisible();
      await expect(fullscreen.locator("iframe").contentFrame().locator("#lines")).toContainText(
        "these buttons",
        { timeout: 15_000 },
      );
      // Cake doesn't quit while a widget has a recording.
      return async () => {
        await stop.click();
        await fullscreen.getByRole("button", { name: `Discard the recording in ${title}` }).click();
      };
    },
    region: (page) => page.locator("body"),
  };
}
