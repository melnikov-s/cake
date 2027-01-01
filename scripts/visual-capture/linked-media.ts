import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { dialogue, seedPermanentChat } from "../../tests/helpers/permanentChat";
import type { VisualCaptureScenario } from "./scenarios";

const RATE = 48_000;
const SECONDS = 120;

/** Two minutes of a quiet tone, 11 MB, so that a seek has to ask for another part. */
function tone() {
  const samples = RATE * SECONDS;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++)
    wav.writeInt16LE(Math.round(Math.sin(index / 20) * 2_000), 44 + index * 2);
  return wav;
}

export const createLinkedMediaScenario = (base: VisualCaptureScenario): VisualCaptureScenario => ({
  name: "linked-media",
  description:
    "The player that a link to a sound file opens, and to a video in CAKE_VISUAL_VIDEO, after a seek",
  states: ["default", "video"],
  async seed(paths, theme) {
    await base.seed(paths, theme);
    await writeFile(join(paths.project, "before.wav"), tone());
    if (process.env.CAKE_VISUAL_VIDEO)
      await copyFile(process.env.CAKE_VISUAL_VIDEO, join(paths.project, "walkthrough.mp4"));
    await seedPermanentChat(
      paths.cakeHome,
      dialogue([
        "Can I hear the pauses?",
        "Listen to [the recording](before.wav) or watch [the video](walkthrough.mp4).",
      ]),
      { project: paths.project },
    );
  },
  async prepare(page, state) {
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click();
    await page.mouse.move(900, 400);
    await page
      .getByRole("link", { name: state === "video" ? "the video" : "the recording" })
      .click();
    const player = page.locator(state === "video" ? "video" : "audio");
    await expect(player).toBeVisible();
    await expect
      .poll(() => player.evaluate((media: HTMLMediaElement) => media.readyState))
      .toBeGreaterThanOrEqual(1);
    const end = await player.evaluate(async (media: HTMLMediaElement) => {
      await new Promise((resolve) => {
        media.addEventListener("seeked", resolve, { once: true });
        media.currentTime = media.duration * 0.75;
      });
      return { at: media.currentTime / media.duration, readyState: media.readyState };
    });
    expect(end.at).toBeCloseTo(0.75, 1);
    expect(end.readyState).toBeGreaterThanOrEqual(2);
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
});
