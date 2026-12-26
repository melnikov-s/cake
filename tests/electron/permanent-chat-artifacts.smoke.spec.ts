import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { windowState } from "../fixtures/window-state";
import { installFakeClaude } from "../helpers/fakeClaude";
import {
  fixtureCakeCall,
  fixtureDefaultPreset,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { capture } from "./fixtures/rich-activity";
import { leaveRail, openProjectChat, openSettings } from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");

/** What the local Pi model presents for each message. */
const calls: Record<string, { command: string; input: object }> = {
  "Show the headers": {
    command: "html.present",
    input: {
      id: "headers",
      title: "Two header styles",
      height: 160,
      html: "<style>header{padding:20px;margin:8px;border:1px solid #888;background:#fff}</style><header>Minimal Studio</header><header>Editorial</header>",
    },
  },
  "Copy the counter": {
    command: "widgets.instantiate",
    input: {
      id: "second-counter",
      title: "Second counter",
      reference: "cake://artifact/tap-counter@r1",
      initialState: { count: 8 },
      fallback: { markdown: "A second counter." },
    },
  },
};
const visible = (content: unknown): string =>
  Array.isArray(content)
    ? content.map((item: { text?: string }) => item.text ?? "").join("")
    : String(content);

test("a Project Chat shows what its agent presents, on Claude and on Pi, also after a restart", async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), "cake-permanent-chat-artifacts-"));
  const project = join(root, "project");
  const cakeHome = join(root, "cake");
  const userData = join(root, "user-data");
  const fake = installFakeClaude(root);
  const server = await startFixtureModelServer({
    assistant(body) {
      const { messages } = JSON.parse(body) as { messages: { role: string; content: unknown }[] };
      if (messages.at(-1)?.role !== "user") return fixtureTextReply("Here it is.");
      const text = visible(messages.at(-1)?.content);
      const [name, call] = Object.entries(calls).find(([message]) => text.endsWith(message)) ?? [];
      return name && call
        ? fixtureCakeCall(name.replaceAll(" ", "-"), call)
        : fixtureTextReply("Nothing was scripted for this.");
    },
  });
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  const launch = async () => {
    await app?.close();
    app = await electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        ...fake.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_HOME: cakeHome,
        CAKE_ELECTRON_USER_DATA: userData,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 1600 });
    return page;
  };
  try {
    await Promise.all([
      mkdir(project),
      mkdir(join(cakeHome, "state"), { recursive: true }),
      mkdir(userData),
      writeFixtureModels(cakeHome, { baseUrl: server.baseUrl }),
    ]);
    const timestamp = new Date(0).toISOString();
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          ...fixtureDefaultPreset(),
          projects: [
            { path: project, name: "Release", addedAt: timestamp, lastOpenedAt: timestamp },
          ],
        },
      }),
    );
    await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "dark" }));
    let page = await launch();
    await openSettings(page);
    await leaveRail(page);
    await page.getByRole("button", { name: /^Integrations\b/ }).click();
    const enabled = page.getByRole("switch", { name: "Claude", exact: true });
    await enabled.click();
    await expect(enabled).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await openProjectChat(page, "Release");

    const send = async (text: string) => {
      const composer = page.getByRole("combobox", { name: "Message Project Chat" });
      await composer.fill(text);
      await composer.press("Enter");
    };
    const choose = async (integration: string, model: RegExp) => {
      await page.getByRole("button", { name: "Model configuration", exact: true }).click();
      const picker = page.getByRole("dialog", { name: "Model configuration", exact: true });
      await picker.getByRole("combobox", { name: "Integration" }).click();
      await picker.getByRole("option", { name: integration, exact: true }).click();
      await picker.getByRole("button", { name: model }).click();
      const apply = picker.getByRole("button", { name: "Apply", exact: true });
      if (await apply.isVisible()) await apply.click();
      else await page.keyboard.press("Escape");
    };
    const shown = (view: Page, id: string) =>
      view.locator(`.transcript [data-artifact-id="${id}"] iframe`).contentFrame();

    await choose("Claude", /^Default \(recommended\)/);
    await send("Show the test results");
    await expect(shown(page, "test-results").getByText("Failed")).toBeVisible();
    await expect(page.getByText("Two tests failed.", { exact: true })).toBeVisible();
    await capture(page, "project-chat-html-on-claude-before-restart");
    await send("Build a counter");
    await expect(shown(page, "tap-counter").locator("#count")).toHaveText("Count 3", {
      timeout: 60_000,
    });
    await expect(page.getByRole("button", { name: /^Stop/ })).toHaveCount(0);

    await choose("Pi", /^Fixture model fixture-model/);
    await send("Show the headers");
    await expect(shown(page, "headers").getByText("Editorial")).toBeVisible();
    await send("Copy the counter");
    await expect(shown(page, "second-counter").locator("#count")).toHaveText("Count 8", {
      timeout: 60_000,
    });
    await expect(page.getByRole("button", { name: /^Stop/ })).toHaveCount(0);
    await capture(page, "project-chat-artifacts-before-restart");

    page = await launch();
    await openProjectChat(page, "Release");
    await expect(shown(page, "test-results").getByText("Failed")).toBeVisible();
    await expect(shown(page, "tap-counter").locator("#count")).toHaveText("Count 3");
    await expect(shown(page, "headers").getByText("Editorial")).toBeVisible();
    await expect(shown(page, "second-counter").locator("#count")).toHaveText("Count 8");
    await capture(page, "project-chat-artifacts-after-restart");
    await page.locator('.transcript [data-artifact-id="test-results"]').scrollIntoViewIfNeeded();
    await expect(shown(page, "test-results").getByText("Failed")).toBeInViewport();
    await capture(page, "project-chat-html-on-claude-after-restart");
  } catch (error) {
    const page = app?.windows()[0];
    if (page) await capture(page, "project-chat-artifacts-failure").catch(() => undefined);
    throw error;
  } finally {
    await app?.close();
    await server.close();
    // Projected artifact files are read-only.
    await promisify(execFile)("chmod", ["-R", "u+w", root]);
    await rm(root, { recursive: true, force: true });
  }
});
