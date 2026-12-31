import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { MessageBoxOptions } from "electron";
import { dirname, join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test, type Page } from "@playwright/test";
import {
  retainArtifactBrowser,
  seedArtifactScenario,
  widgetSpeechScenario,
} from "../../scripts/visual-capture/scenarios";
import {
  installCaptureMicrophone,
  seedCaptureDictation,
  speakToCapture,
} from "../fixtures/capture-dictation";
import { seedLocalSpeech } from "../fixtures/local-speech";
import { minutesWidget } from "../fixtures/minutes-widget";
import { fixtureTextReply, startFixtureModelServer } from "./fixtures/fixture-model";
import { openSession, openSettings } from "./fixtures/workspace-navigation";
import { openArtifactLink } from "./main-harness";

const repositoryRoot = resolve(import.meta.dirname, "../..");
/** Opt-in real audio: a staged native helper and a directory that holds an installed `model`.
 * Only the model is copied, not anyone's speech preferences. */
const speechHelper = process.env.CAKE_SPEECH_TEST_HELPER;
const phonon = process.env.CAKE_TEST_PHONON_DIR;

async function launch(seedSpeech?: string) {
  const root = await mkdtemp(join(tmpdir(), "cake-widget-speech-"));
  const paths = {
    cakeHome: join(root, "cake-home"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  await widgetSpeechScenario.seed(paths, "light");
  const native = join(root, "native");
  if (!seedSpeech)
    await seedLocalSpeech({ helperDirectory: native, userData: paths.userData, installed: false });
  else {
    const installation = join(paths.userData, "speech-output", "phonon");
    await mkdir(installation, { recursive: true });
    await cp(join(seedSpeech, "model"), join(installation, "model"), { recursive: true });
  }
  const app = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      // Cake looks for the speech helper beside the dictation helper.
      CAKE_SMOKE_DICTATION_HELPER: join(
        seedSpeech && speechHelper ? dirname(speechHelper) : native,
        "cake-dictation",
      ),
      CAKE_ELECTRON_USER_DATA: paths.userData,
      CAKE_HOME: paths.cakeHome,
      PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  // Keep test audio off the speakers; muting does not stop the Web Audio clock.
  await app.evaluate(({ webContents }) => {
    for (const contents of webContents.getAllWebContents()) contents.setAudioMuted(true);
  });
  const page = await app.firstWindow();
  await widgetSpeechScenario.prepare?.(page, "default", app);
  if (seedSpeech) {
    await openSettings(page);
    await page.getByRole("button", { name: /Voice & Dictation/ }).click();
    await expect(page.getByText("Installed. Runs on this Mac.")).toBeVisible();
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();
  }
  return {
    page,
    async [Symbol.asyncDispose]() {
      await app.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

async function readers(page: Page) {
  const frames = page.locator('[data-slot="artifact-disclosure"] iframe');
  await expect(frames).toHaveCount(1);
  const artifact = frames.contentFrame();
  const plugin = page.frameLocator('iframe[title="Step reader"]');
  // Click only after each widget's own script has wired its buttons.
  for (const frame of [artifact, plugin])
    await expect(frame.locator("html")).toHaveAttribute("data-cake-widget-ready", "true");
  return { artifact, plugin };
}

test("artifact widgets and attached widgets reach Cake speech and say which voice to download", async () => {
  await using cake = await launch();
  const { artifact, plugin } = await readers(cake.page);
  const download = "Download Phonon in Settings → Speech output first.";
  await artifact.getByRole("button", { name: "Play" }).click();
  await expect(artifact.locator("#status")).toHaveText(`error: ${download}`);
  await plugin.getByRole("button", { name: "Read step" }).click();
  await expect(plugin.locator("output")).toHaveText(`error: ${download}`);
});

test("reads aloud with pause, resume, stop and one speaker at a time", async () => {
  test.skip(
    !phonon || !speechHelper,
    "Set CAKE_TEST_PHONON_DIR and CAKE_SPEECH_TEST_HELPER to use real local speech",
  );
  test.setTimeout(120_000);
  await using cake = await launch(phonon);
  const { artifact, plugin } = await readers(cake.page);
  const status = artifact.locator("#status");

  await artifact.getByRole("button", { name: "Play" }).click();
  await expect(status).toHaveText(/^playing 1\/4$/, { timeout: 60_000 });
  await expect(artifact.locator("mark")).toHaveText("Cake can read widgets aloud.");
  await expect(status).toHaveText(/^playing 2\/4$/, { timeout: 30_000 });

  await artifact.getByRole("button", { name: "Pause" }).click();
  await expect(status).toHaveText(/^paused 2\/4$/);
  // A suspended audio clock never finishes the sentence, so progress must not advance.
  // test-time: measurement — Ensure playback stays paused for longer than the sentence would take to play.
  await cake.page.waitForTimeout(6_000);
  await expect(status).toHaveText(/^paused 2\/4$/);
  await expect(artifact.locator("mark")).toHaveText(
    "Press Play to hear this article in your configured voice.",
  );

  await artifact.getByRole("button", { name: "Resume" }).click();
  await expect(status).toHaveText(/^playing [34]\/4$/, { timeout: 30_000 });
  await expect(status).toHaveText("ended 4/4", { timeout: 60_000 });

  await artifact.getByRole("button", { name: "Play" }).click();
  await expect(status).toHaveText(/^playing 1\/4$/, { timeout: 60_000 });
  await artifact.getByRole("button", { name: "Stop" }).click();
  await expect(status).toHaveText("idle");

  await artifact.getByRole("button", { name: "Play" }).click();
  await expect(status).toHaveText(/^(loading|playing) 1\/4$/, { timeout: 60_000 });
  await plugin.getByRole("button", { name: "Read step" }).click();
  await expect(status).toHaveText("idle");
  await expect(plugin.locator("output")).toHaveText("widget playing", { timeout: 60_000 });
  await expect(plugin.locator("output")).toHaveText("widget ended", { timeout: 60_000 });
});

/** Cake with a chat that shows a widget for the minutes of a meeting, and a model that answers. */
async function launchMinutes() {
  const root = await mkdtemp(join(tmpdir(), "cake-widget-minutes-"));
  const paths = {
    cakeHome: join(root, "cake-home"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  await seedArtifactScenario(
    paths,
    "light",
    {
      protocol: "cake.artifact/v1",
      id: "minutes",
      // Pictures are stored only for real session IDs.
      sessionId: "7d1f0c52-5a35-4c1e-9b0e-3f2a6c8d9e10",
      revision: 1,
      kind: "widget",
      title: "Minutes",
      payload: {
        language: "html",
        source: minutesWidget,
        brief: "Minutes of a meeting",
        generationSessionId: "widget-minutes-generation",
        browser: await retainArtifactBrowser(paths, "html", minutesWidget),
      },
      fallback: { markdown: "Minutes" },
      interaction: { mode: "present" },
    },
    true,
  );
  await seedCaptureDictation(paths.userData);
  const model = await startFixtureModelServer({ assistant: () => fixtureTextReply("Noted.") });
  await writeFile(
    join(paths.cakeHome, "pi", "models.json"),
    JSON.stringify({
      providers: {
        anthropic: {
          baseUrl: model.baseUrl,
          apiKey: "fixture",
          api: "openai-completions",
          models: [
            {
              id: "visual-fixture",
              name: "Fixture",
              input: ["text", "image"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 128_000,
              maxTokens: 1_024,
            },
          ],
        },
      },
    }),
  );
  const app = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_SMOKE_DICTATION_HELPER: join(paths.userData, "capture-dictation"),
      CAKE_ELECTRON_USER_DATA: paths.userData,
      CAKE_HOME: paths.cakeHome,
      PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  // A native question would wait for ever, also when a failed test closes Cake.
  await app.evaluate(({ dialog }) => {
    const asked: string[] = [];
    Reflect.set(globalThis, "asked", asked);
    Reflect.set(globalThis, "answer", 1);
    Reflect.set(dialog, "showMessageBox", async (_window: unknown, question: MessageBoxOptions) => {
      asked.push(question.message);
      return { response: Reflect.get(globalThis, "answer") };
    });
  });
  return {
    app,
    page: await app.firstWindow(),
    requests: model.assistantRequests,
    async [Symbol.asyncDispose]() {
      await app.close();
      await model.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

// jsdom has no trusted clicks, no sandboxed frame and no way through the real backend to a model.
test("a widget records from Cake's toolbar and sends to its chat, from every place that shows it", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Cake records on Apple silicon",
  );
  test.setTimeout(180_000);
  await using cake = await launchMinutes();
  const { app, page, requests } = cake;
  const captures = join(repositoryRoot, ".visual-captures");
  await mkdir(captures, { recursive: true });
  const picture = async (shown: Page, name: string) => {
    await shown.evaluate(() =>
      Promise.allSettled(
        document
          .getAnimations()
          .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
          .map((animation) => animation.finished),
      ),
    );
    await shown.screenshot({ path: join(captures, `widget-toolbar-${name}.png`) });
  };
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 900);
  });
  await openSession(page, "Explain how Cake's desktop architecture works.");
  const composer = page.getByRole("combobox", { name: /^Message/ }).first();
  await expect(page.getByRole("button", { name: "Copy minutes" }).first()).toBeVisible();
  await composer.fill("Keep my unsent draft");

  await openArtifactLink(app, "minutes");
  const panel = page.getByRole("complementary", { name: "Minutes", exact: true });
  const widget = panel.locator("iframe").contentFrame();
  const take = panel.getByRole("button", { name: "Take minutes" });
  await expect(take).toBeVisible();
  await expect(widget.locator("#shown")).toContainText("artifacts");
  await picture(page, "artifacts");

  // Neither a real click inside the frame nor a made-up one on Cake's button starts the microphone.
  await installCaptureMicrophone(page);
  await widget.locator("#shown").click();
  const refused = await widget.locator("body").evaluate(() =>
    Reflect.get(globalThis, "widget")
      .dictation.start()
      .then(
        () => "started",
        (error: Error) => error.message,
      ),
  );
  expect(refused).toContain("only right after the user clicks");
  await take.evaluate((button) => button.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await expect(page.getByText(/did not work in Minutes/)).toBeVisible();
  await expect(take).toBeVisible();

  await take.click();
  await speakToCapture(page);
  await expect(panel.getByRole("button", { name: "Stop recording in Minutes" })).toBeVisible();
  await expect(widget.locator("#lines")).toContainText("these buttons", { timeout: 15_000 });
  // What doesn't fit beside Cake's Stop button is in the menu.
  await panel.getByRole("button", { name: "More actions of Minutes" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Mark this moment" }).click();
  await picture(page, "artifacts-recording");
  // Fullscreen moves this view, so it goes on listening.
  await panel.getByRole("button", { name: "View Minutes fullscreen" }).click();
  const fullscreen = page.getByRole("dialog", { name: "Minutes", exact: true });
  await expect(fullscreen.getByRole("button", { name: "Stop recording in Minutes" })).toBeVisible();
  await expect(fullscreen.locator("iframe").contentFrame().locator("#shown")).toContainText(
    "fullscreen",
  );
  await picture(page, "fullscreen-recording");
  await fullscreen.getByRole("button", { name: "Send minutes" }).click();
  await expect(page.getByText(/^Sent to “/)).toBeVisible();
  await expect(fullscreen.getByRole("button", { name: "Take minutes" })).toBeVisible();
  await picture(page, "fullscreen");
  await expect.poll(() => requests.length).toBe(1);
  const { messages } = JSON.parse(requests[0]!);
  const delivered = JSON.stringify(messages.at(-1));
  expect(delivered).toContain("From the widget “Minutes” (cake://artifact/minutes@r1)");
  expect(delivered).toMatch(/Okay, these buttons.* \| \d+:/);
  expect(delivered).toContain("data:image/png;base64,");
  await page.keyboard.press("Escape");
  await expect(page.locator(".transcript").first()).toContainText("Okay, these buttons");
  await expect(composer).toHaveText("Keep my unsent draft");

  await panel.getByRole("button", { name: "Close Minutes" }).click();

  const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
  await workspace.getByRole("button", { name: "Widgets", exact: true }).click();
  await workspace
    .getByRole("button", { name: /^Minutes/ })
    .first()
    .click();
  await expect(workspace.locator("iframe").contentFrame().locator("#shown")).toContainText(
    "widgets",
  );
  const tab = workspace.getByRole("button", { name: "Take minutes" });
  await expect(tab).toBeVisible();
  await picture(page, "widgets");
  await tab.click();
  await expect(workspace.getByRole("button", { name: "Stop recording in Minutes" })).toBeVisible();
  await picture(page, "widgets-recording");

  // Cake's sign stays in sight when something else covers the toolbar that has it.
  const floating = page.locator('[data-slot="widget-recordings"]');
  await expect(floating).toHaveCount(0);
  const transcript = page.locator(".transcript").first();
  await transcript.getByRole("button", { name: "View Minutes fullscreen" }).first().click();
  await expect(floating.getByRole("button", { name: "Stop recording in Minutes" })).toBeVisible();
  await picture(page, "covered-recording");
  await page.keyboard.press("Escape");
  await expect(floating).toHaveCount(0);
  // The undocked terminal lies over the whole top of the window.
  const toggleTerminal = () =>
    app.evaluate(({ Menu }) => {
      const menu = Menu.getApplicationMenu()!.items.find(({ label }) => label === "Window")!;
      menu.submenu!.items.find(({ label }) => label === "Toggle Terminal")!.click();
    });
  await toggleTerminal();
  await expect(page.getByRole("button", { name: "Hide terminal" })).toBeVisible();
  const undock = page.getByRole("button", { name: "Move terminal to top" });
  if (await undock.isVisible()) await undock.click();
  await expect(page.getByRole("button", { name: "Pin terminal to bottom" })).toBeVisible();
  await expect(floating.getByRole("button", { name: "Stop recording in Minutes" })).toBeVisible();
  await picture(page, "terminal-recording");
  await floating.getByRole("button", { name: "Stop recording in Minutes" }).click();
  await expect(floating).toHaveCount(0);
  await toggleTerminal();
  await workspace.getByRole("button", { name: "Discard the recording in Minutes" }).click();
  await expect(tab).toBeVisible();

  // A pinned widget records on behind another tab. Beside it, the native page of the Browser paints
  // over everything that Cake draws.
  await workspace.getByRole("button", { name: "Pin Minutes" }).click();
  await page.getByRole("button", { name: "Browser", exact: true }).click();
  const companion = page.getByRole("complementary", { name: "Current conversation companion" });
  await companion.getByRole("button", { name: "Widgets", exact: true }).click();
  await page.getByRole("button", { name: "Take minutes", exact: true }).click();
  await companion.getByRole("button", { name: "Chat", exact: true }).click();
  await expect(floating.getByRole("button", { name: "Stop recording in Minutes" })).toBeVisible();
  const nativeTop = () =>
    app.evaluate(({ BrowserWindow, WebContentsView }) => {
      const [window] = BrowserWindow.getAllWindows();
      const native = window!.contentView.children.find(
        (child) =>
          child instanceof WebContentsView &&
          child.webContents !== window!.webContents &&
          child.getVisible(),
      );
      return native?.getBounds().y;
    });
  await expect.poll(nativeTop).toBeDefined();
  const sign = (await floating.boundingBox())!;
  await expect.poll(nativeTop).toBeGreaterThanOrEqual(Math.floor(sign.y + sign.height));
  await picture(page, "browser-recording");
  await floating.getByRole("button", { name: "Stop recording in Minutes" }).click();
  await expect(floating).toHaveCount(0);
  await companion.getByRole("button", { name: "Widgets", exact: true }).click();
  await page.getByRole("button", { name: "Discard the recording in Minutes" }).click();
  await page.getByRole("button", { name: "Main", exact: true }).click();
  await expect(page.getByRole("button", { name: "Take minutes", exact: true })).toBeVisible();

  // Its own window has its own toolbar, and still sends to the chat it was opened from.
  const opening = app.waitForEvent("window");
  await page.getByRole("button", { name: "Open Minutes in its own window" }).click();
  const own = await opening;
  await expect(own.getByRole("button", { name: "Take minutes" })).toBeVisible();
  await picture(own, "window");
  await installCaptureMicrophone(own);
  await own.getByRole("button", { name: "Take minutes" }).click();
  await speakToCapture(own);
  await expect(own.locator("iframe").contentFrame().locator("#lines")).toContainText(
    "these buttons",
    {
      timeout: 15_000,
    },
  );
  await picture(own, "window-recording");
  // Quitting destroys the windows without asking their pages, so Cake asks.
  await app.evaluate(({ app: application }) => {
    Reflect.set(globalThis, "answer", 0);
    application.quit();
  });
  await expect(own.getByText("Minutes still has a recording")).toBeVisible();
  await expect
    .poll(() => app.evaluate(() => Reflect.get(globalThis, "asked")))
    .toEqual(["Quit and lose the recording in “Minutes”?"]);
  await expect(own.getByRole("button", { name: "Resume" })).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      if (window.webContents.getURL().includes("artifactWindow=")) window.setContentSize(420, 600);
  });
  await expect(own.getByRole("button", { name: "More actions of Minutes" })).toBeVisible();
  const stop = (await own
    .getByRole("button", { name: "Stop recording in Minutes" })
    .boundingBox())!;
  expect(stop.x + stop.width).toBeLessThanOrEqual(420);
  await picture(own, "window-narrow");
  await own.getByRole("button", { name: "More actions of Minutes" }).click();
  await own.getByRole("menuitem", { name: "Send minutes" }).click();
  await expect.poll(() => requests.length).toBe(2);
  await expect(composer).toHaveText("Keep my unsent draft");

  // Last, because the transcript follows no new message while it is scrolled up.
  await page
    .locator(".transcript")
    .first()
    .getByRole("button", { name: "Copy minutes" })
    .first()
    .scrollIntoViewIfNeeded();
  await picture(page, "chat");
});
