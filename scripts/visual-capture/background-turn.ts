import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import {
  fixtureCakeCall,
  fixtureDefaultPreset,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "../../tests/electron/fixtures/fixture-model";
import type { VisualCaptureScenario } from "./scenarios";

const task = "Find what startup waits for";
const finding = "Startup waits for the font.";
const started = "I started an investigation.";

/** A subagent's report started the turn that runs. What the user sends meanwhile waits behind it. */
export const backgroundTurnScenario: VisualCaptureScenario = {
  name: "background-turn",
  description: "The agent works on a report, and the user's message waits",
  states: ["default"],
  async seed(paths, theme) {
    const server = await startFixtureModelServer({
      assistant(body) {
        if (body.includes('"message_parent"')) return fixtureTextReply(finding);
        // The turn that the report starts never ends.
        if (body.includes(finding)) return undefined;
        return body.includes('"role":"tool"')
          ? fixtureTextReply(started)
          : fixtureCakeCall("start-1", { command: "subagents.start", input: { task } });
      },
    });
    const model = await writeFixtureModels(paths.cakeHome, { baseUrl: server.baseUrl });
    await mkdir(join(paths.cakeHome, "state"), { recursive: true });
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          ...fixtureDefaultPreset(model),
          theme,
        },
      }),
    );
    return () => server.close();
  },
  async prepare(page) {
    await page.getByRole("button", { name: /^Cake Chat$/ }).click();
    const composer = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
    const send = async (text: string) => {
      await composer.fill(text);
      await page.getByRole("button", { name: "Send", exact: true }).click();
    };
    await send("Find out why startup is slow.");
    const transcript = page.locator(".transcript");
    await expect(transcript.getByText(started, { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible({
      timeout: 30_000,
    });
    const work = transcript.getByRole("button", { name: `Background work, running: ${task}` });
    await expect(work).toBeVisible();
    await composer.fill("Does it also happen offline?");
    await composer.press("Enter");
    await expect(page.getByText("Does it also happen offline?")).toBeVisible();
    // The row is the only sign of work.
    await expect(work.locator('[data-slot="loading-state"]')).toBeVisible();
    await expect(transcript.locator('[data-slot="loading-state"]')).toHaveCount(1);
    await expect(transcript.getByText(finding)).toHaveCount(0);
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
};
