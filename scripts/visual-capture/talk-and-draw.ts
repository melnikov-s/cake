import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { expect, type Page } from "@playwright/test";
import { Effect, Layer } from "effect";
import type { CakeArtifactV1 } from "../../src/contracts/artifacts/artifact-contract";
import { decodeArtifactLineageId } from "../../src/contracts/artifacts/artifact-lineage";
import type { WidgetBrowserOutput } from "../../src/contracts/widgets/widget-browser-output";
import { ArtifactStorage } from "../../src/services/storage/ArtifactStorage";
import { makeArtifactStorageLive } from "../../src/services/storage/ArtifactStorageLive";
import {
  installCaptureMicrophone,
  seedCaptureDictation,
  speakToCapture,
} from "../../tests/fixtures/capture-dictation";
import { drawingState } from "../../tests/fixtures/drawing-state";
import type { VisualCaptureScenario } from "./scenarios";

type Seed = VisualCaptureScenario["seed"];
const id = "service-map";
const title = "Service map";

/** The real Excalidraw template of the skill, in a chat. */
export function createTalkAndDrawScenario(dependencies: {
  seedArtifact(
    paths: Parameters<Seed>[0],
    theme: Parameters<Seed>[1],
    artifact: CakeArtifactV1,
    inline: boolean,
  ): ReturnType<Seed>;
  retainBrowser(
    paths: Parameters<Seed>[0],
    language: "react",
    source: string,
    packageDirectory: string,
  ): Promise<WidgetBrowserOutput>;
  openSession(page: Page, project: string, title: string): Promise<void>;
}): VisualCaptureScenario {
  return {
    name: "talk-and-draw",
    description:
      "Talk & Draw on an Excalidraw drawing in a chat, and full screen after one click (requires CAKE_TEST_WIDGET_PACKAGES)",
    states: ["default", "recording"],
    environment: (paths) => ({
      CAKE_SMOKE_DICTATION_HELPER: join(paths.userData, "capture-dictation"),
    }),
    async seed(paths, theme) {
      const packages = process.env.CAKE_TEST_WIDGET_PACKAGES;
      if (!packages)
        throw new Error(
          "Set CAKE_TEST_WIDGET_PACKAGES to a directory with @excalidraw/excalidraw@0.18.1 installed, such as ~/.cake/widget-packages",
        );
      const source = await readFile(
        resolve(import.meta.dirname, "../../.agents/skills/excalidraw-artifacts/assets/editor.tsx"),
        "utf8",
      );
      await dependencies.seedArtifact(
        paths,
        theme,
        {
          protocol: "cake.artifact/v1",
          id,
          sessionId: "talk-and-draw",
          revision: 1,
          kind: "widget",
          title,
          payload: {
            language: "react",
            source,
            brief: "A drawing",
            generationSessionId: "visual-generation",
            browser: await dependencies.retainBrowser(paths, "react", source, packages),
          },
          fallback: { markdown: title },
          interaction: { mode: "present" },
        },
        true,
      );
      await seedCaptureDictation(paths.userData);
      await Effect.runPromise(
        Effect.flatMap(ArtifactStorage, (storage) =>
          storage.replaceState({
            lineageId: decodeArtifactLineageId(id),
            expectedVersion: 0,
            value: drawingState,
          }),
        ).pipe(
          Effect.provide(
            makeArtifactStorageLive(join(paths.cakeHome, "state", "artifacts")).pipe(
              Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
            ),
          ),
        ),
      );
    },
    async prepare(page, state) {
      await dependencies.openSession(page, "Cake architecture", "Explain how Cake");
      const frame = page.locator(`iframe[title="${title}"]`).last();
      await expect(frame.contentFrame().locator("canvas").first()).toBeVisible({ timeout: 30_000 });
      const talk = page.getByRole("button", { name: "Talk & Draw", exact: true }).last();
      await talk.scrollIntoViewIfNeeded();
      await expect(talk).toBeInViewport({ ratio: 1 });
      if (state === "default") return;
      await installCaptureMicrophone(page);
      await talk.click();
      const fullscreen = page.getByRole("dialog", { name: title });
      await speakToCapture(page);
      await expect(
        fullscreen.getByRole("button", { name: `Stop recording in ${title}` }),
      ).toBeVisible();
      await expect(frame.contentFrame().getByRole("toolbar", { name: "Mark tools" })).toBeVisible();
      // Cake doesn't quit while a widget has a recording.
      return () => fullscreen.getByRole("button", { name: "Cancel", exact: true }).click();
    },
    region: (page) => page.locator("body"),
  };
}
