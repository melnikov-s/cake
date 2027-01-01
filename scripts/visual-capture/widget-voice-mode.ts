import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import type { CakeArtifactV1 } from "../../src/contracts/artifacts/artifact-contract";
import type { WidgetBrowserOutput } from "../../src/contracts/widgets/widget-browser-output";
import { boardWidget } from "../../tests/fixtures/board-widget";
import {
  installCaptureMicrophone,
  seedCaptureDictation,
  speakToCapture,
} from "../../tests/fixtures/capture-dictation";
import { seedLocalSpeech } from "../../tests/fixtures/local-speech";
import type { VisualCaptureScenario } from "./scenarios";

type Seed = VisualCaptureScenario["seed"];
const title = "Board";
/** Cake stores what a widget sends only for a real session ID. */
export const boardSessionId = "00000000-0000-4000-8000-0000000000b0";
export const boardSource = `<style>
  #board { position: absolute; inset: 0; width: 100% !important; height: 100% !important }
  #shown { display: none }
  svg { display: block; margin: 40px auto; width: min(560px, 90%) }
  svg * { fill: none; stroke: currentColor; stroke-width: 2 }
  svg text { fill: currentColor; stroke: none; font: 18px sans-serif; text-anchor: middle }
</style>
<svg viewBox="0 0 560 160"><rect x="20" y="40" width="180" height="80" rx="8" /><rect x="360" y="40" width="180" height="80" rx="8" />
<path d="M200 80h156m-10-7 10 7-10 7" /><text x="110" y="86">Client</text><text x="450" y="86">API</text></svg>${boardWidget}`;

/** A drawing that has joined voice mode, with Cake's own controls. */
export function createWidgetVoiceModeScenario(dependencies: {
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
    name: "widget-voice-mode",
    description: "A board full screen in voice mode: listening, and muted",
    states: ["default", "muted"],
    environment: (paths) => ({
      CAKE_SMOKE_DICTATION_HELPER: join(paths.userData, "capture-dictation"),
    }),
    async seed(paths, theme) {
      await dependencies.seedArtifact(
        paths,
        theme,
        {
          protocol: "cake.artifact/v1",
          id: "board",
          sessionId: boardSessionId,
          revision: 1,
          kind: "widget",
          title,
          payload: {
            language: "html",
            source: boardSource,
            brief: "A drawing to talk about",
            generationSessionId: "visual-generation",
            browser: await dependencies.retainBrowser(paths, "html", boardSource),
          },
          fallback: { markdown: title },
          interaction: { mode: "present" },
        },
        true,
      );
      await seedCaptureDictation(paths.userData);
      await seedLocalSpeech({ helperDirectory: paths.userData, userData: paths.userData });
    },
    async prepare(page, state) {
      await dependencies.openSession(page, "Cake architecture", "Explain how Cake");
      await installCaptureMicrophone(page);
      await page.getByRole("button", { name: "Fullscreen" }).last().click();
      const fullscreen = page.getByRole("dialog", { name: title });
      await fullscreen.getByRole("button", { name: "Voice mode", exact: true }).click();
      const status = fullscreen.getByRole("status");
      await expect(status).toHaveText("Listening", { timeout: 20_000 });
      await speakToCapture(page);
      await expect(fullscreen.getByRole("button", { name: "Mute" })).toBeEnabled();
      if (state === "muted") {
        await fullscreen.getByRole("button", { name: "Mute" }).click();
        await expect(status).toHaveText("Muted");
      }
      await page.mouse.move(1, 1);
    },
    region: (page) => page.locator("body"),
  };
}
