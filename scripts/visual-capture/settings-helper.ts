import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import {
  fixtureDefaultPreset,
  fixtureTextReply,
  fixtureToolCall,
  startFixtureModelServer,
  writeFixtureModels,
} from "../../tests/electron/fixtures/fixture-model";
import { windowState } from "../../tests/fixtures/window-state.ts";
import { browserRail } from "../../tests/integration/fixtures/browser-navigation";
import type { VisualCaptureScenario } from "./scenarios";

const states = ["default", "asking", "follow-up", "word", "prompt", "refusal"] as const;

/** The same visit in the browser app, which alone has the phone layout. */
export const browserSettingsHelperScenario = {
  name: "browser-settings-helper",
  description: "The little guy in Settings, at phone size",
  states,
} as const;

const promptKey = "prompts.worktreeSquashMessage";
const squashMessage = `Propose one squash message for all changes into {{target}}.

Inspect the complete diff/history. Call worktrees.proposeSquashMessage with concise subject and optional body.
Start the subject with the ticket number, such as CAKE-123.

Do not modify Git state; Cake will create the commit.`;

/** What the scripted model does for each message, one entry per round. */
const script = new Map<string, readonly (readonly [tool: string, input: object])[]>([
  [
    "keep more room before it compacts",
    [
      [
        "change_setting",
        {
          key: "pi.compactionReserveTokens",
          value: 24_000,
          say: "It compacts earlier now: Compaction reserve went from 16,384 to 24,000 tokens.",
        },
      ],
    ],
  ],
  [
    "hm a bit less",
    [
      [
        "change_setting",
        { key: "pi.compactionReserveTokens", value: 20_000, say: "20,000 tokens then." },
      ],
    ],
  ],
  [
    "when I say agents that I'm D, I mean AGENTS.md",
    [
      [
        "change_word",
        {
          word: "AGENTS.md",
          heardAs: ["agents that I'm D"],
          say: "Dictation writes AGENTS.md for that now.",
        },
      ],
    ],
  ],
  [
    "start the squash commit message with the ticket number",
    [
      ["read_setting", { key: promptKey }],
      [
        "change_setting",
        {
          key: promptKey,
          value: squashMessage,
          say: "Squash commit messages start with the ticket number now.",
        },
      ],
    ],
  ],
  [
    "let my brother sign in",
    [
      [
        "show_setting",
        {
          key: "remoteAccess",
          say: "Only you can let people in. Turn on browser sharing here, then add his sign-in.",
        },
      ],
    ],
  ],
]);

/** When a tool left him something to say himself. */
const closing = new Map([
  [
    "when I say agents that I'm D, I mean AGENTS.md",
    "AGENTS.md is saved. Saved words start to work after the download at Custom vocabulary.",
  ],
  [
    "let my brother sign in",
    "Only you can let people in, and only at the Mac that runs Cake. You find it there under Network & privacy.",
  ],
]);

const answer = (body: string) => {
  const { messages } = JSON.parse(body) as { messages: { role: string; content: unknown }[] };
  const asked = JSON.stringify(messages.findLast(({ role }) => role === "user")?.content);
  const now = asked.slice(asked.indexOf("The user says now:"));
  const message = [...script.keys()].find((candidate) => now.includes(candidate)) ?? "";
  const steps = script.get(message) ?? [];
  const round = messages.filter(({ role }) => role === "tool").length;
  const step = steps[round];
  return step
    ? fixtureToolCall(`call-${round}`, ...step)
    : fixtureTextReply(closing.get(message) ?? "Done.");
};

async function openSettings(page: Page) {
  // The composer and the desktop's rail both show once Cake is ready.
  await page.getByRole("combobox", { name: "Message Cake Chat" }).waitFor({ timeout: 20_000 });
  const phone = await page.evaluate(() => innerWidth <= 620);
  const rail = phone ? await browserRail(page) : page;
  await rail.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.locator("#settings-content-scroll")).toBeVisible();
}

export const settingsHelperScenario: VisualCaptureScenario = {
  name: "settings-helper",
  description: "The little guy in Settings: at rest, a conversation, his changes and a refusal",
  states,
  async seed(paths, theme) {
    const model = await startFixtureModelServer({ assistant: answer });
    await writeFixtureModels(paths.cakeHome, { baseUrl: model.baseUrl });
    await Promise.all(
      [paths.project, paths.userData, join(paths.cakeHome, "state")].map((path) =>
        mkdir(path, { recursive: true }),
      ),
    );
    await writeFile(
      join(paths.userData, "window-state.json"),
      windowState({ project: paths.project, theme }),
    );
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          ...fixtureDefaultPreset(),
          utilityModel: { provider: "fixture", modelId: "fixture-model", thinkingLevel: "off" },
        },
      }),
    );
    return () => model.close();
  },
  async prepare(page, state) {
    await openSettings(page);
    const guy = page.locator("[data-settings-helper]");
    await expect(guy).toBeVisible();
    if (state !== "default") {
      await guy.click();
      const field = page.getByRole("textbox", { name: "Ask about settings" });
      await expect(field).toBeVisible();
      const say = async (message: string) => {
        const answers = page.locator('[data-turn="helper"]');
        const count = await answers.count();
        await field.fill(message);
        await field.press("Enter");
        await expect(answers).toHaveCount(count + 1, { timeout: 20_000 });
      };
      const [compact, less, word, prompt, refusal] = script.keys();
      if (state === "follow-up") {
        await say(compact!);
        await say(less!);
      }
      if (state === "word") await say(word!);
      if (state === "prompt") await say(prompt!);
      if (state === "refusal") await say(refusal!);
      // Home again, and done bouncing.
      await expect(page.locator("[data-settings-helper-bubble]")).toHaveCSS("opacity", "1");
      await expect(guy.locator("[data-physics]")).toHaveCount(0);
      await page.waitForTimeout(300);
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
  },
  region: (page) => page.locator("body"),
};
